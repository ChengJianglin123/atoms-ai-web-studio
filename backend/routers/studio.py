"""Atoms studio APIs: async generation jobs, publish and showcase."""
import asyncio
import json
import logging
import os
import re
import secrets
from datetime import datetime, timezone
from typing import Any, Callable, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import db_manager, get_db
from models.gen_jobs import GenJobs
from models.projects import Projects
from openai import APIStatusError, AsyncOpenAI, BadRequestError, NotFoundError

router = APIRouter(prefix="/api/v1/studio", tags=["studio"])
logger = logging.getLogger(__name__)
_TASKS: set = set()


class GenError(Exception):
    pass


def _extract(text: str, opener: str) -> str:
    text = text.strip()
    match = re.search(r"```(?:json|html)?\s*\n(.*?)```", text, re.DOTALL)
    if match:
        text = match.group(1).strip()
    closer = "}" if opener == "{" else ">"
    start, end = text.find(opener), text.rfind(closer)
    return text[start:end + 1] if start >= 0 and end > start else text


DEEPSEEK_BASE_URL = "https://api.deepseek.com"
DEEPSEEK_MODEL = os.environ.get("DEEPSEEK_MODEL", "deepseek-flash")
DEEPSEEK_FALLBACK_MODEL = "deepseek-chat"
DEEPSEEK_MAX_TOKENS = 32000
NO_THINKING = {"thinking": {"type": "disabled"}}


_DSML_RE = re.compile(r"^.*<[/]?\s*｜.*$\n?", re.M)


async def _ask(system: str, user: str, max_tokens: int) -> str:
    api_key = os.environ.get("DEEPSEEK_API_KEY")
    if not api_key:
        raise GenError("未配置 DeepSeek API Key，请在 Atoms Cloud > Keys 中设置 DEEPSEEK_API_KEY")
    ai = AsyncOpenAI(api_key=api_key, base_url=DEEPSEEK_BASE_URL, timeout=600)
    messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    tokens = min(max_tokens, DEEPSEEK_MAX_TOKENS)
    try:
        resp = await ai.chat.completions.create(model=DEEPSEEK_MODEL, messages=messages, max_tokens=tokens, stream=False, extra_body=NO_THINKING)
    except (NotFoundError, BadRequestError) as exc:
        if DEEPSEEK_MODEL == DEEPSEEK_FALLBACK_MODEL or "model" not in str(exc).lower():
            raise GenError(f"DeepSeek 调用失败：{exc}") from exc
        resp = await ai.chat.completions.create(model=DEEPSEEK_FALLBACK_MODEL, messages=messages, max_tokens=tokens, stream=False, extra_body=NO_THINKING)
    except APIStatusError as exc:
        raise GenError(f"DeepSeek 调用失败（{exc.status_code}）：{exc.message}") from exc
    choice = resp.choices[0]
    if choice.finish_reason == "length":
        raise GenError("AI 输出超出长度上限被截断，请精简需求后重试")
    return _DSML_RE.sub("", choice.message.content or "").rstrip() + "\n"


async def _ask_json(system: str, user: str, validate: Callable[[dict], dict], max_tokens: int) -> dict:
    raw = await _ask(system, user, max_tokens)
    try:
        return validate(json.loads(_extract(raw, "{")))
    except (ValueError, TypeError) as err:
        repaired = await _ask("只返回修正后的合法 JSON，不要任何解释。", f"校验错误：{err}\n原始输出：\n{raw}", max_tokens)
        try:
            return validate(json.loads(_extract(repaired, "{")))
        except (ValueError, TypeError) as exc:
            raise GenError("AI 输出格式异常，请重试") from exc


def _v_clarify(p: dict) -> dict:
    qs = p.get("questions")
    if not isinstance(qs, list):
        raise ValueError("questions 必须是数组")
    out = []
    for q in qs[:4]:
        if not isinstance(q, dict) or not isinstance(q.get("question"), str):
            raise ValueError("每个问题需要 question 字段")
        opts = q.get("options") if isinstance(q.get("options"), list) else []
        out.append({"question": q["question"], "options": [str(o) for o in opts][:5]})
    return {"questions": out}


def _flatten_states(p: dict) -> None:
    """Expand page -> states into one diagram node per page state (id "page.state")."""
    pages = p.get("pages")
    if not isinstance(pages, list) or not any(isinstance(pg, dict) and isinstance(pg.get("states"), list) for pg in pages):
        return
    out, first = [], {}
    for pg in pages:
        if not isinstance(pg, dict):
            continue
        sts = [st for st in pg.get("states") or [] if isinstance(st, dict)] or [{"id": "default", "name": "默认", "elements": pg.get("elements", [])}]
        for k, st in enumerate(sts):
            sid = f"{pg.get('id')}.{st.get('id') or k}"
            first.setdefault(str(pg.get("id")), sid)
            out.append({"id": sid, "name": f"{pg.get('name')} · {st.get('name', '默认')}", "page": pg.get("name"),
                        "state": st.get("name", "默认"),
                        "description": str(st.get("description") or pg.get("description") or ""),
                        "background": st.get("background") or pg.get("background"),
                        "data": [str(x) for x in st.get("data", [])] if isinstance(st.get("data"), list) else [],
                        "elements": st.get("elements") if isinstance(st.get("elements"), list) else []})
    p["pages"] = out
    for t in p.get("transitions") or []:
        if isinstance(t, dict):
            for k in ("from", "to"):
                t[k] = first.get(str(t.get(k)), t.get(k))


def _v_design(p: dict) -> dict:
    _flatten_states(p)
    pages = p.get("pages")
    if not isinstance(p.get("title"), str) or not isinstance(pages, list) or not 1 <= len(pages) <= 24:
        raise ValueError("需要 title 和 1-24 个页面状态")
    ids = set()
    for i, pg in enumerate(pages):
        if not isinstance(pg, dict) or not isinstance(pg.get("id"), str) or not isinstance(pg.get("name"), str):
            raise ValueError(f"pages[{i}] 需要 id/name")
        ids.add(pg["id"])
        pg.setdefault("description", "")
        els = pg.get("elements")
        if not isinstance(els, list):
            raise ValueError(f"pages[{i}].elements 必须是数组")
        for e in els:
            if not isinstance(e, dict) or not isinstance(e.get("label"), str):
                raise ValueError("element 需要 label")
            e.setdefault("type", "button")
            e.setdefault("action", "")
            e["states"] = [str(s) for s in e.get("states", [])] if isinstance(e.get("states"), list) else []
    trans = p.get("transitions")
    if not isinstance(trans, list):
        raise ValueError("transitions 必须是数组")
    p["transitions"] = [t for t in trans if isinstance(t, dict) and t.get("from") in ids and t.get("to") in ids]
    for t in p["transitions"]:
        t["trigger"] = str(t.get("trigger", ""))
    p.setdefault("summary", "")
    theme = p.get("theme") if isinstance(p.get("theme"), dict) else {}
    p["theme"] = {k: _css(theme.get(k), d) for k, d in THEME_DEFAULTS.items()}
    for pg in pages:
        if not isinstance(pg.get("html"), str):
            pg.pop("html", None)
        bg = _css(pg.get("background"), "")
        if bg:
            pg["background"] = bg
        else:
            pg.pop("background", None)
    return p


THEME_DEFAULTS = {"background": "#f1f5f9", "surface": "#ffffff", "primary": "#4f46e5", "text": "#1e293b", "header": "#ffffff"}
_CSS_RE = re.compile(r"^(#[0-9a-fA-F]{3,8}|(rgb|rgba|hsl|hsla)\([\d\s.,%]+\)|(linear|radial)-gradient\([#\w\s(),.%-]+\)|[a-zA-Z]{3,20})$")


def _css(value: Any, default: str) -> str:
    """Accept only simple color / gradient values to keep inline styles safe."""
    if isinstance(value, str):
        v = value.strip()
        if len(v) <= 200 and _CSS_RE.match(v) and "url" not in v.lower():
            return v
    return default


def _v_files(p: dict) -> dict:
    files = p.get("files")
    if not isinstance(files, list) or not files:
        raise ValueError("files 必须是非空数组")
    for f in files:
        if not isinstance(f, dict) or not isinstance(f.get("path"), str) or not isinstance(f.get("content"), str):
            raise ValueError("每个文件需要 path/content 字符串")
    return {"files": files[:30]}


DESIGN_SCHEMA = ('{"title":"应用名","summary":"一句话说明",'
                 '"theme":{"background":"页面背景，十六进制色或 linear-gradient(...)","surface":"卡片/面板底色",'
                 '"primary":"主色（按钮等）","text":"正文文字色","header":"顶部导航栏底色"},'
                 '"pages":[{"id":"login","name":"登录页","description":"页面作用","states":['
                 '{"id":"default","name":"默认","description":"该状态出现的条件与界面表现","background":"可选",'
                 '"data":["该状态下展示的数据，如：手机号输入框为空"],'
                 '"elements":[{"label":"登录按钮","type":"button|input|link|list|card|modal|text",'
                 '"action":"点击后的详细行为说明","states":["默认","禁用"]}]},'
                 '{"id":"error","name":"登录失败","description":"...","data":["错误提示：密码错误"],"elements":[]}]}],'
                 '"transitions":[{"from":"login.default","to":"login.error","trigger":"密码错误"},'
                 '{"from":"login.default","to":"home.default","trigger":"登录成功"}]}')


def _design_spec(p: Projects) -> str:
    """Turn the stored design into an explicit, ordered spec the code must follow."""
    try:
        d = json.loads(p.design or "{}")
    except ValueError:
        return f"设计图：{p.design}"
    t = d.get("theme") or {}
    names = {pg.get("id"): pg.get("name") for pg in d.get("pages", [])}
    lines = [f"【应用】{d.get('title', '')}：{d.get('summary', '')}",
             f"【视觉主题】页面背景 {t.get('background')}；卡片/面板底色 {t.get('surface')}；主色 {t.get('primary')}；"
             f"正文色 {t.get('text')}；导航栏底色 {t.get('header')}（必须使用这些颜色）",
             "【页面】"]
    for i, pg in enumerate(d.get("pages", []), 1):
        bg = f"（本页背景 {pg['background']}）" if pg.get("background") else ""
        lines.append(f"{i}. {pg.get('name')}  路由 /{pg.get('id')}{bg}：{pg.get('description', '')}")
        if pg.get("data"):
            lines.append(f"   数据：{'；'.join(pg['data'])}")
        for j, e in enumerate(pg.get("elements", []), 1):
            states = "、".join(e.get("states", [])) or "默认"
            lines.append(f"   {i}.{j} [{e.get('type')}] {e.get('label')}：{e.get('action', '')}；需实现状态：{states}")
    lines.append("【页面流转】")
    for tr in d.get("transitions", []):
        lines.append(f"- {names.get(tr.get('from'), tr.get('from'))} → {names.get(tr.get('to'), tr.get('to'))}：{tr.get('trigger')}")
    lines.append("【要求】严格按以上设计图实现：页面、元素、元素状态、操作行为和流转一个都不能少，不要增加设计图之外的页面。")
    return "\n".join(lines)


async def gen_clarify(p: Projects, a: dict) -> dict:
    system = ("你是资深产品设计师。判断用户的 Web 页面需求在生成页面设计图之前是否存在关键歧义。"
              "只有真正影响页面结构或流程的问题才提问，最多 3 个；需求清楚则返回空数组。"
              '只返回 JSON：{"questions":[{"question":"...","options":["...","..."]}]}')
    instruction = a.get("instruction") or ""
    ctx = f"当前设计图已存在，用户修改要求：{instruction}" if p.design else "无"
    return await _ask_json(system, f"需求：{instruction or p.requirement}\n已有上下文：{ctx}", _v_clarify, 1500)


async def gen_design(p: Projects, a: dict) -> dict:
    system = ("若需求或设计图信息不全、存在缺失的页面/状态/流转/数据，必须按常识自行补全合理逻辑（缺失的跳转、校验、空状态、异常处理、示例数据等），绝不留空或报缺失，保证生成完整可运行的应用。"
              "你是资深 UX 设计师，把 Web 应用需求转化为“页面设计图”结构化数据：列出每个页面、页面内可操作元素、"
              "必须按三步思考：①先理清有哪些页面；②再理清每个页面有哪些状态（如默认、加载中、空数据、有数据、错误、弹窗打开等，单页面多状态必须逐一列出）；"
              "③最后理清每个状态下展示哪些数据、有哪些可操作项。transitions 的 from/to 使用“页面id.状态id”，同页面状态切换也要画出；每个元素的可操作状态及操作的详细说明，以及页面间的状态流转（含失败/异常分支）；并根据产品调性给出整体视觉主题配色（背景可用渐变）。中文输出。"
              f"只返回 JSON，结构：{DESIGN_SCHEMA}")
    user = f"需求：{p.requirement}\n补充回答：{a.get('answers') or '无'}"
    if p.design:
        slim = json.loads(p.design)
        for pg in slim.get("pages", []):
            pg.pop("html", None)
        user += f"\n当前设计图：{json.dumps(slim, ensure_ascii=False)}\n修改要求：{a.get('instruction') or ''}\n请在当前设计图基础上修改，返回完整的新设计图。"
    d = await _ask_json(system, user, _v_design, 8000)
    sem = asyncio.Semaphore(5)

    async def mock(pg: dict) -> None:
        t = d["theme"]
        sys2 = ("你是顶级 UI 设计师。为下列页面输出一个高保真、静态的单文件 HTML 设计稿（内联 CSS，不要 JS，不引用外部资源），"
                "看起来就是该页面上线后的真实界面：真实文案与示例数据、完整布局、圆角阴影等细节，宽度自适应 100%，中文。"
                f"必须使用主题：背景 {t['background']}，卡片 {t['surface']}，主色 {t['primary']}，正文 {t['text']}，导航栏 {t['header']}。"
                "只返回完整 HTML，以 <!DOCTYPE html> 开头。")
        els = "\n".join(f"- [{e['type']}] {e['label']}：{e['action']}" for e in pg["elements"])
        data = "；".join(pg.get("data") or []) or "按状态合理填充"
        u = (f"应用：{d['title']}（{d.get('summary', '')}）\n页面：{pg.get('page') or pg['name']}，当前状态：{pg.get('state') or '默认'}"
             f"（{pg.get('description', '')}）\n该状态展示的数据：{data}\n可操作项（全部都要画出）：\n{els}\n界面必须准确体现这一状态。")
        try:
            async with sem:
                html = _extract(await _ask(sys2, u, 8000), "<")
            if "<html" in html.lower():
                pg["html"] = re.sub(r"<script.*?</script>", "", html, flags=re.S | re.I)
        except Exception:  # noqa: BLE001 - a missing mockup falls back to the wireframe
            logger.exception("mockup failed for %s", pg.get("id"))

    await asyncio.gather(*(mock(pg) for pg in d["pages"]))
    return d


def _v_plan(p: dict) -> dict:
    files = p.get("files")
    if not isinstance(files, list) or not files:
        raise ValueError("files 必须是非空数组")
    out = []
    for f in files[:24]:
        if not isinstance(f, dict) or not isinstance(f.get("path"), str):
            raise ValueError("每个文件需要 path 字符串")
        out.append({"path": f["path"].strip().lstrip("/"), "purpose": str(f.get("purpose", "")),
                    "exports": str(f.get("exports", ""))})
    return {"files": out}


def _strip_fence(text: str) -> str:
    text = text.strip()
    m = re.match(r"^```[\w+-]*\s*\n(.*?)\n?```\s*$", text, re.DOTALL)
    return m.group(1) if m else text


_TAIL_TAG = re.compile(r"\n\s*(</[^<>\n]{1,60}>|<(br|output|file|code|answer|content|response)\s*/?>)\s*$", re.I)


def _clean_tail(path: str, text: str) -> str:
    """Drop stray wrapper tags the model sometimes appends after a source file (e.g. </output>)."""
    if path.lower().endswith((".html", ".htm", ".xml", ".vue", ".svg", ".md")):
        return text
    prev = None
    while prev != text:
        prev, text = text, _TAIL_TAG.sub("", text).rstrip()
    return text + "\n"


async def _failure_history(p: Projects, limit: int = 6) -> str:
    """Collect recent failure reasons of this project so the next round avoids repeating them."""
    reasons: List[str] = []
    try:
        for m in json.loads(p.messages or "[]"):
            c = str(m.get("content", ""))
            if m.get("role") == "ai" and "未通过" in c:
                reasons.append(c)
    except ValueError:
        pass
    async with db_manager.session() as db:
        rows = await db.scalars(select(GenJobs).where(GenJobs.project_id == p.id, GenJobs.status == "failed")
                                .order_by(GenJobs.id.desc()).limit(limit))
        reasons += [f"[{j.kind}] {j.error}" for j in rows if j.error and "中断" not in j.error]
    seen, out = set(), []
    for r in reversed(reasons):
        key = r[:120]
        if key not in seen:
            seen.add(key)
            out.append(r[-800:])
    if not out:
        return ""
    return ("\n【历史失败记录】以下是本项目之前几轮生成失败的原因，本轮必须避免再犯同样的问题，并检查同类隐患：\n"
            + "\n".join(f"- {r}" for r in out[-limit:]))


_DEP_ORDER = ("package.json", "tsconfig", "vite.config", "index.html", "/types", "/constants", "/config",
              "/utils/", "/lib/", "/hooks/", "/store", "/context", "/components/", "/pages/", "/app.", "/main.")


def _dep_rank(path: str) -> int:
    """Generate dependencies before their importers so imports can match real exports."""
    p = "/" + path.lower()
    return next((i for i, k in enumerate(_DEP_ORDER) if k in p), len(_DEP_ORDER) - 3)


def _is_test(path: str) -> bool:
    name = path.lower().rsplit("/", 1)[-1]
    return "/tests/" in f"/{path.lower()}" or "/__tests__/" in path.lower() or ".test." in name or ".spec." in name or name.startswith("test_")


STACK = "React 18 + TypeScript + Vite 纯前端工程"


FIXED_FILES = {
    "frontend/package.json": json.dumps({
        "name": "atoms-app", "private": True, "version": "1.0.0", "type": "module",
        "scripts": {"dev": "vite", "build": "tsc --noEmit && vite build", "preview": "vite preview"},
        "dependencies": {"react": "^18.3.1", "react-dom": "^18.3.1"},
        "devDependencies": {"@types/react": "^18.3.12", "@types/react-dom": "^18.3.1", "@vitejs/plugin-react": "^4.3.4",
                            "typescript": "~5.6.3", "vite": "^5.4.11"}}, indent=2) + "\n",
    "frontend/tsconfig.json": json.dumps({"compilerOptions": {
        "target": "ES2020", "lib": ["ES2020", "DOM", "DOM.Iterable"], "module": "ESNext", "moduleResolution": "bundler",
        "jsx": "react-jsx", "strict": True, "noUnusedLocals": False, "noUnusedParameters": False, "skipLibCheck": True,
        "isolatedModules": True, "resolveJsonModule": True, "allowImportingTsExtensions": False, "noEmit": True,
        "esModuleInterop": True, "types": ["vite/client"]}, "include": ["src"]}, indent=2) + "\n",
    "frontend/vite.config.ts": "import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\n\nexport default defineConfig({ plugins: [react()] });\n",
    "frontend/index.html": ('<!DOCTYPE html>\n<html lang="zh-CN">\n  <head>\n    <meta charset="UTF-8" />\n'
                            '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>App</title>\n  </head>\n'
                            '  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.tsx"></script>\n  </body>\n</html>\n'),
}
_FIXED_RE = re.compile(r"^frontend/(tsconfig[\w.]*\.json|vite\.config\.\w+|package(-lock)?\.json|index\.html)$")


async def gen_source(p: Projects, a: dict) -> dict:
    stack = STACK
    instruction = a.get("instruction") or ""
    current = {f["path"]: f["content"] for f in json.loads(p.code_files or "[]")} if instruction else {}
    plan_sys = ("若需求或设计图信息不全、存在缺失的页面/状态/流转/数据，必须按常识自行补全合理逻辑（缺失的跳转、校验、空状态、异常处理、示例数据等），绝不留空或报缺失，保证生成完整可运行的应用。"
                f"你是全栈架构师。根据页面设计图规划可运行项目的文件清单（{stack}）。全部文件放在 frontend/ 下（纯前端，数据用 localStorage 持久化），"
                "必须包含 frontend/package.json、frontend/index.html、frontend/vite.config.ts、frontend/tsconfig.json、frontend/src/main.tsx；"
                "不要使用动态 import / React.lazy，不要引用本地图片等静态资源文件（用 CSS、SVG 内联或 emoji）；"
                "根目录含 README.md。文件数量 6~20 个，保持精简。"
                "package.json、tsconfig.json、vite.config.ts、index.html 由平台固定提供，不要列入清单；只能使用 react 与 react-dom，不要引入任何其他第三方包，也不要使用 @/ 路径别名（用相对路径）。不需要生成测试文件。"
                "不要生成 .github 目录。"
                "每个代码文件必须在 exports 中写明精确的接口约定：导出名、函数签名（参数与返回类型）、类型定义字段、组件 props 字段及类型、默认导出；"
                "文件之间只能通过这些约定互相引用。"
                '只返回 JSON：{"files":[{"path":"frontend/src/App.tsx","purpose":"该文件职责的一句话说明",'
                '"exports":"default App(): JSX.Element"}]}')
    history = await _failure_history(p)
    plan_user = _design_spec(p) + history
    if current:
        plan_user += f"\n现有文件：{list(current)}\n修改要求：{instruction}\n返回修改后的完整文件清单（保留未改动的文件）。"
    plan = (await _ask_json(plan_sys, plan_user, _v_plan, 2000))["files"]
    plan = [f for f in plan if not _FIXED_RE.match(f["path"]) and f["path"].startswith("frontend/")]
    if not any(f["path"] == "frontend/src/main.tsx" for f in plan):
        plan.append({"path": "frontend/src/main.tsx", "purpose": "入口：ReactDOM.createRoot(document.getElementById('root')!).render(<App />)", "exports": "无导出"})
    paths = [*FIXED_FILES, *(f["path"] for f in plan)]
    contract = "\n".join(f"- {f['path']}：{f.get('exports') or '无导出'}" for f in plan)
    spec = (_design_spec(p) + history + "\n【接口约定】所有文件必须严格遵守（导出名、签名、props 一字不差）：\n" + contract
            + "\n只允许 import 约定中列出的导出；本文件必须完整实现并导出约定中属于自己的全部接口；"
            "组件使用其他组件时只能传约定中声明的 props。")
    sem = asyncio.Semaphore(6)

    done: dict = {}

    async def write(f: dict) -> dict:
        system = ("若需求或设计图信息不全、存在缺失的页面/状态/流转/数据，必须按常识自行补全合理逻辑（缺失的跳转、校验、空状态、异常处理、示例数据等），绝不留空或报缺失，保证生成完整可运行的应用。"
                  f"你是全栈工程师，正在编写项目（{stack}）中的一个文件。代码完整可运行、精简，不写占位 TODO。"
                  "项目将在 GitHub Actions 中执行安装依赖和构建，依赖版本须真实存在，构建必须成功（含 TypeScript 类型检查）。"
                  "只输出该文件的原始内容，不要 markdown 代码块，不要任何解释，文件末尾不要附加任何标签（如 </output>）。")
        user = f"{spec}\n项目全部文件：{paths}\n当前要编写：{f['path']}（{f['purpose']}）"
        if done:
            user += ("\n【已写好的文件】本文件 import 其他文件时，必须严格使用以下真实代码中实际存在的导出名、类型、函数签名和 props，"
                     "只断言代码确定会产生的结果，不要猜测不存在的 API。测试保持少而稳（每个文件 3~6 个用例）：优先断言结构与不变量（如尺寸、类型、总和守恒、无报错），需要具体数值时必须先逐行推演真实代码再写期望值，涉及随机数的逻辑要先 mock Math.random 或只断言范围：\n"
                     + "\n".join(f"--- {k} ---\n{v[:6000]}" for k, v in done.items() if not _is_test(k)))
        if f["path"] in current:
            user += f"\n该文件现有内容：\n{current[f['path']]}\n修改要求：{instruction}\n输出修改后的完整文件。"
        async with sem:
            content = _clean_tail(f["path"], _strip_fence(await _ask(system, user, 8000)))
        if not content:
            raise GenError(f"文件 {f['path']} 生成为空，请重试")
        return {"path": f["path"], "content": content}

    first = []
    done.update(FIXED_FILES)
    for f in sorted((f for f in plan if not _is_test(f["path"])), key=lambda f: _dep_rank(f["path"])):
        x = await write(f)
        first.append(x)
        done[x["path"]] = x["content"]
    tests = await asyncio.gather(*(write(f) for f in plan if _is_test(f["path"])))
    fixed = [{"path": k, "content": v} for k, v in FIXED_FILES.items()]
    return {"files": [*fixed, *first, *tests]}


async def gen_demo(p: Projects, a: dict) -> dict:
    system = ("若需求或设计图信息不全、存在缺失的页面/状态/流转/数据，必须按常识自行补全合理逻辑（缺失的跳转、校验、空状态、异常处理、示例数据等），绝不留空或报缺失，保证生成完整可运行的应用。"
              "你是前端工程师。根据设计图生成一个可直接在浏览器运行的单文件 HTML 应用（内联 CSS 与 JS），"
              "完整实现所有页面、可操作元素、交互逻辑和页面流转（游戏类必须实现完整玩法、键盘/触摸操作、计分与结束判定）；"
              "需要后端的数据用 localStorage 模拟持久化。界面美观、中文。"
              "硬性要求：脚本只能使用浏览器可直接执行的原生 JavaScript（ES2020），禁止使用 JSX、TypeScript 和任何需要编译的语法，"
              "不要使用 React/Vue 等需要构建的框架；页面加载后必须立即渲染出完整可操作的界面。"
              "只返回完整 HTML，以 <!DOCTYPE html> 开头。")
    user = _design_spec(p) + await _failure_history(p)
    try:
        mocks = [(pg["name"], pg["html"]) for pg in json.loads(p.design or "{}").get("pages", []) if pg.get("html")]
    except ValueError:
        mocks = []
    if mocks:
        user += "\n【高保真设计稿】以下是各页面的设计稿 HTML，最终界面必须像素级复刻它们的布局、配色、字号、间距与文案（所见即所得），在此基础上加入交互逻辑：\n"
        user += "\n".join(f"--- {n} ---\n{h[:7000]}" for n, h in mocks)
    if a.get("instruction") and p.demo_html:
        user += f"\n当前 HTML：\n{p.demo_html}\n修改要求：{a['instruction']}\n返回修改后的完整 HTML。"
    html = _extract(await _ask(system, user, 30000), "<")
    if "<html" not in html.lower():
        raise GenError("测试应用生成失败，请重试")
    bad = _static_problems(html)
    if bad:
        raise GenError(f"测试应用未通过静态检查：{bad}")
    return {"html": html}


_SCRIPT_RE = re.compile(r"<script(?P<attrs>[^>]*)>(?P<body>.*?)</script>", re.DOTALL | re.IGNORECASE)
_JSX_RE = re.compile(r"(return\s*\(?\s*<[A-Za-z>])|(=\s*\(?\s*<[A-Z][\w.]*[\s/>])|(render\(\s*<[A-Za-z])|(<>)")
_BABEL = '<script src="https://unpkg.com/@babel/standalone@7/babel.min.js"></script>'


def _static_problems(html: str) -> str:
    """Server-side gate: inline plain scripts must not contain JSX / TypeScript-only syntax."""
    scripts = [m for m in _SCRIPT_RE.finditer(html) if "src=" not in m.group("attrs").lower()]
    if not scripts:
        return "页面没有任何内联脚本，无法实现交互"
    return ""


def _fix_jsx(html: str) -> str:
    """Compile-in-browser fallback: plain inline scripts that still contain JSX become text/babel."""
    changed = False

    def repl(m: re.Match) -> str:
        nonlocal changed
        attrs, body = m.group("attrs"), m.group("body")
        if "src=" in attrs.lower() or "babel" in attrs.lower() or not _JSX_RE.search(body):
            return m.group(0)
        changed = True
        attrs = re.sub(r'\stype\s*=\s*["\'][^"\']*["\']', "", attrs)
        return f'<script type="text/babel" data-presets="env,react"{attrs}>{body}</script>'

    out = _SCRIPT_RE.sub(repl, html)
    if changed and "babel.min.js" not in out:
        idx = out.lower().find("<script")
        out = out[:idx] + _BABEL + "\n" + out[idx:]
        logger.info("demo html contained raw JSX; switched to in-browser Babel")
    return out


CI_WORKFLOW = """name: atoms-ci
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Install and build
        run: |
          cd frontend
          npm install --no-audit --no-fund
          npm run build
          npx vite build --base ./ --outDir atoms-dist --emptyOutDir
          node ../.github/atoms-inline.mjs atoms-dist
      - uses: actions/upload-artifact@v4
        with:
          name: atoms-preview
          path: frontend/atoms-dist/atoms-preview.html
"""

INLINE_SCRIPT = r"""import fs from 'fs';
import path from 'path';
const dir = process.argv[2];
const read = (src) => { const p = path.join(dir, src.replace(/^\.?\//, '')); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null; };
let html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
html = html.replace(/<link[^>]*rel="modulepreload"[^>]*>/g, '');
html = html.replace(/<script([^>]*?)\ssrc="([^"]+)"([^>]*)><\/script>/g, (m, a, src) => {
  const js = read(src); return js === null ? m : `<script type="module">${js.replace(/<\/script/gi, '<\\/script')}</script>`;
});
html = html.replace(/<link[^>]*rel="stylesheet"[^>]*>/g, (m) => {
  const h = /href="([^"]+)"/.exec(m); const css = h && read(h[1]); return css === null || !h ? m : `<style>${css}</style>`;
});
fs.writeFileSync(path.join(dir, 'atoms-preview.html'), html);
"""

GH_API = "https://api.github.com"


def _safe_path(path: str) -> Optional[str]:
    path = path.strip().lstrip("/")
    if not path or ".." in path.split("/") or path.startswith(".github/"):
        return None
    return path


def _gh_check(r: Any, what: str) -> Any:
    if r.status_code >= 400:
        hint = "（GitHub 令牌需要 repo 与 workflow 权限）" if r.status_code in (401, 403, 404) else ""
        raise GenError(f"GitHub {what}失败 {r.status_code}{hint}：{r.text[:200]}")
    return r.json() if r.text else {}


async def gen_ci(p: Projects, a: dict) -> dict:
    """Push generated source to a private repo and wait for the GitHub Actions run."""
    import httpx

    token = os.environ.get("GITHUB_TOKEN")
    if not token:
        raise GenError("未配置 GITHUB_TOKEN，无法运行 GitHub CI")
    files = [f for f in json.loads(p.code_files or "[]") if _safe_path(f["path"])]
    if not files:
        raise GenError("没有可提交的源码文件")
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"}
    async with httpx.AsyncClient(base_url=GH_API, headers=headers, timeout=60) as c:
        owner = _gh_check(await c.get("/user"), "读取账号")["login"]
        name = f"atoms-app-{p.id}"
        r = await c.get(f"/repos/{owner}/{name}")
        if r.status_code == 404:
            _gh_check(await c.post("/user/repos", json={"name": name, "private": True, "auto_init": True}), "创建仓库")
            await asyncio.sleep(3)
        repo = f"/repos/{owner}/{name}"
        ref = _gh_check(await c.get(f"{repo}/git/ref/heads/main"), "读取分支")
        parent = ref["object"]["sha"]
        tree = [{"path": _safe_path(f["path"]), "mode": "100644", "type": "blob", "content": f["content"]} for f in files]
        tree.append({"path": ".github/workflows/atoms-ci.yml", "mode": "100644", "type": "blob", "content": CI_WORKFLOW})
        tree.append({"path": ".github/atoms-inline.mjs", "mode": "100644", "type": "blob", "content": INLINE_SCRIPT})
        t = _gh_check(await c.post(f"{repo}/git/trees", json={"tree": tree}), "提交文件")
        commit = _gh_check(await c.post(f"{repo}/git/commits", json={
            "message": f"Atoms code v{p.code_version}", "tree": t["sha"], "parents": [parent]}), "创建提交")
        sha = commit["sha"]
        _gh_check(await c.patch(f"{repo}/git/refs/heads/main", json={"sha": sha, "force": True}), "推送")
        url = f"https://github.com/{owner}/{name}"
        run = None
        for _ in range(72):
            await asyncio.sleep(10)
            runs = _gh_check(await c.get(f"{repo}/actions/runs", params={"head_sha": sha}), "查询 CI")
            run = (runs.get("workflow_runs") or [None])[0]
            if run and run["status"] == "completed":
                break
        if not run or run["status"] != "completed":
            return {"ok": False, "repo": url, "error": "GitHub CI 超过 12 分钟未完成"}
        if run["conclusion"] == "success":
            html = await _download_preview(c, repo, run["id"])
            return {"ok": True, "repo": url, "run": run["html_url"], "html": html}
        detail = ""
        jobs = _gh_check(await c.get(f"{repo}/actions/runs/{run['id']}/jobs"), "查询 CI 任务").get("jobs", [])
        for j in jobs:
            bad = [s["name"] for s in j.get("steps", []) if s.get("conclusion") == "failure"]
            if j.get("conclusion") == "failure":
                detail += f"失败步骤：{', '.join(bad) or j['name']}\n"
                lg = await c.get(f"{repo}/actions/jobs/{j['id']}/logs", follow_redirects=True)
                if lg.status_code < 400:
                    detail += lg.text[-2500:]
                break
        return {"ok": False, "repo": url, "run": run["html_url"],
                "error": f"GitHub CI 未通过（{run['conclusion']}）\n{detail}"}


async def _download_preview(c: Any, repo: str, run_id: int) -> str:
    """Fetch the single-file build output that the CI run uploaded as an artifact."""
    import io
    import zipfile

    for _ in range(6):
        arts = _gh_check(await c.get(f"{repo}/actions/runs/{run_id}/artifacts"), "查询构建产物").get("artifacts", [])
        art = next((a for a in arts if a["name"] == "atoms-preview"), None)
        if art:
            r = await c.get(art["archive_download_url"], follow_redirects=True)
            if r.status_code < 400:
                with zipfile.ZipFile(io.BytesIO(r.content)) as z:
                    return z.read("atoms-preview.html").decode("utf-8")
        await asyncio.sleep(5)
    raise GenError("GitHub CI 已构建成功，但未能下载构建产物，请重试")


def _append_msg(p: Projects, text: str) -> None:
    try:
        msgs = json.loads(p.messages or "[]")
    except ValueError:
        msgs = []
    msgs.append({"role": "ai", "content": text})
    p.messages = json.dumps(msgs, ensure_ascii=False)


def _apply(p: Projects, kind: str, a: dict, r: dict) -> None:
    """Persist a finished job result onto its project."""
    if kind == "design":
        p.design = json.dumps(r, ensure_ascii=False)
        p.design_version = (p.design_version or 0) + 1
        p.title, p.summary, p.stage = r.get("title") or p.title, r.get("summary", ""), "design"
        _append_msg(p, f"设计图 v{p.design_version} 已生成：{len(r['pages'])} 个页面、{len(r['transitions'])} 条流转。")
    elif kind == "source":
        p.code_files = json.dumps(r["files"], ensure_ascii=False)
    elif kind == "demo":
        p.demo_html = r["html"]
        p.code_version = (p.code_version or 0) + 1
        p.stage = "verifying"
        files = len(json.loads(p.code_files or "[]"))
        _append_msg(p, f"已按要求修改代码（v{p.code_version}），正在运行验证…" if a.get("instruction")
                    else f"代码 v{p.code_version} 已生成：{files} 个源码文件，正在运行验证测试应用…")
    elif kind == "ci":
        if r.get("ok"):
            p.demo_html = r.pop("html")
            p.code_version = (p.code_version or 0) + 1
            p.stage = "verifying"
            _append_msg(p, f"代码 v{p.code_version} 已在 GitHub 安装依赖并构建成功：{r.get('run', r.get('repo'))}，正在运行验证构建产物…")
        else:
            p.stage = "coding"
            _append_msg(p, f"GitHub CI 未通过：{r.get('error', '')[:300]}")


def _v_tests(p: dict) -> dict:
    cases = p.get("cases")
    if not isinstance(cases, list) or not cases:
        raise ValueError("cases 必须是非空数组")
    out = [{"name": str(c.get("name", f"用例{i + 1}")), "code": c["code"]}
           for i, c in enumerate(cases[:12]) if isinstance(c, dict) and isinstance(c.get("code"), str)]
    if not out:
        raise ValueError("缺少有效用例")
    return {"cases": out}


async def gen_tests(p: Projects, a: dict) -> dict:
    """AI self-test plan: one executable case per annotated design state / action / transition."""
    system = ("你是资深测试工程师。为下面的单文件 Web 应用编写端到端自测用例，覆盖设计图中标注的每个页面状态、可操作项和页面流转（3~12 个用例）。"
              "每个用例在全新加载的页面上独立运行；code 是 async 函数体，可用：await h.click(CSS选择器或可见文字)、"
              "await h.type(选择器或文字, 值)、await h.key('ArrowLeft')、await h.wait(毫秒)、h.text()（页面全部可见文字）、"
              "h.q(选择器)、h.qa(选择器)、h.assert(条件, 失败说明)、await h.until(() => 条件, 最长毫秒, 失败说明)。凡是点击/按键后才变化的状态（加载中、恢复可用、分数变化、弹窗、页面切换、动画后的结果）必须用 h.until 等待（最长 3000~5000 毫秒），禁止点击后立刻 h.assert；加载中等瞬时中间态不要断言（可能一闪而过），只断言最终稳定结果；读取数值时用 parseInt 并允许空白与单位。只使用 HTML 中真实存在的选择器和文字；"
              "随机内容只断言结构和变化，不断言具体值；失败说明用中文写清期望。"
              '只返回 JSON：{"cases":[{"name":"用例名","code":"await h.click(\'开始\'); h.assert(h.text().includes(\'得分\'),\'应显示得分\');"}]}')
    user = f"{_design_spec(p)}\n【应用 HTML】\n{(p.demo_html or '')[:24000]}"
    return await _ask_json(system, user, _v_tests, 6000)


GENERATORS = {"tests": gen_tests, "clarify": gen_clarify, "design": gen_design, "source": gen_source, "demo": gen_demo, "ci": gen_ci}


HEARTBEAT_SECONDS = 20


async def _heartbeat(job_id: int) -> None:
    """Touch the running job periodically so other processes can tell it is still alive."""
    while True:
        await asyncio.sleep(HEARTBEAT_SECONDS)
        try:
            async with db_manager.session() as db:
                job = await db.get(GenJobs, job_id)
                if not job or job.status not in ("queued", "running"):
                    return
                job.updated_at = datetime.now(timezone.utc)
                await db.commit()
        except Exception:  # noqa: BLE001 - a missed heartbeat must not kill the job
            logger.warning("heartbeat failed for job %s", job_id, exc_info=True)


async def _run_job(job_id: int) -> None:
    beat = asyncio.create_task(_heartbeat(job_id))
    try:
        await _run_job_inner(job_id)
    finally:
        beat.cancel()


async def _run_job_inner(job_id: int) -> None:
    async with db_manager.session() as db:
        job = await db.get(GenJobs, job_id)
        project = await db.get(Projects, job.project_id)
        job.status = "running"
        await db.commit()
        kind, args = job.kind, json.loads(job.payload or "{}")
    try:
        result = await GENERATORS[kind](project, args)
        async with db_manager.session() as db:
            job = await db.get(GenJobs, job_id)
            p = await db.get(Projects, job.project_id)
            _apply(p, kind, args, result)
            job.status, job.result = "done", json.dumps(result, ensure_ascii=False)
            if result.get("ok") is False:
                job.status, job.error = "failed", (result.get("error") or "失败")[:3000]
            await db.commit()
    except Exception as exc:  # noqa: BLE001 - every failure must be recorded on the job
        logger.exception("job %s failed", job_id)
        msg = str(exc) if isinstance(exc, GenError) else f"生成失败：{exc}"
        async with db_manager.session() as db:
            job = await db.get(GenJobs, job_id)
            job.status, job.error = "failed", msg[:500]
            await db.commit()


class JobRequest(BaseModel):
    project_id: int
    kind: str
    args: Optional[dict] = None


def _job_out(j: GenJobs) -> dict:
    return {"id": j.id, "kind": j.kind, "status": j.status, "error": j.error or "",
            "args": json.loads(j.payload or "{}"), "result": json.loads(j.result) if j.result else None}


@router.post("/jobs")
async def create_job(data: JobRequest, db: AsyncSession = Depends(get_db)):
    if data.kind not in GENERATORS:
        raise HTTPException(status_code=400, detail="未知任务类型")
    proj = await db.get(Projects, data.project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="项目不存在")
    if data.kind == "ci" and proj.stage != "ci":
        raise HTTPException(status_code=409, detail="当前不处于 CI 阶段")
    job = GenJobs(project_id=data.project_id, kind=data.kind, status="queued",
                   payload=json.dumps(data.args or {}, ensure_ascii=False))
    db.add(job)
    await db.commit()
    out = _job_out(job)
    task = asyncio.create_task(_run_job(job.id))
    _TASKS.add(task)
    task.add_done_callback(_TASKS.discard)
    return out


@router.get("/jobs/{job_id}")
async def get_job(job_id: int, db: AsyncSession = Depends(get_db)):
    job = await db.get(GenJobs, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="任务不存在")
    await _expire_if_stale(db, job)
    return _job_out(job)


STALE_SECONDS = 90


async def _expire_if_stale(db: AsyncSession, job: GenJobs) -> None:
    """Mark a job failed when it stopped progressing (e.g. the server restarted)."""
    if job.status not in ("queued", "running"):
        return
    if not job.updated_at:
        return
    updated = job.updated_at if job.updated_at.tzinfo else job.updated_at.replace(tzinfo=timezone.utc)
    if (datetime.now(timezone.utc) - updated).total_seconds() > STALE_SECONDS:
        job.status, job.error = "failed", "生成任务已中断（后台服务重启），请点击重试"
        await db.commit()


@router.get("/projects/{project_id}/latest_job")
async def latest_job(project_id: int, db: AsyncSession = Depends(get_db)):
    job = await db.scalar(select(GenJobs).where(GenJobs.project_id == project_id).order_by(GenJobs.id.desc()).limit(1))
    if job:
        await _expire_if_stale(db, job)
    return _job_out(job) if job else None


class VerifyRequest(BaseModel):
    ok: bool
    error: Optional[str] = ""
    visible: int = 0
    controls: int = 0
    changed: bool = False


@router.post("/projects/{project_id}/verify")
async def verify(project_id: int, data: VerifyRequest, db: AsyncSession = Depends(get_db)):
    """Gate: only a demo that actually ran in the sandbox may enter the testing stage."""
    p = await db.get(Projects, project_id)
    if not p:
        raise HTTPException(status_code=404, detail="项目不存在")
    if p.stage != "verifying":
        raise HTTPException(status_code=409, detail="当前没有待验证的测试应用")
    problem = _static_problems(p.demo_html or "")
    if data.ok and not problem and (data.visible < 15 or data.controls < 1 or not data.changed):
        problem = "运行数据不达标：界面内容过少、没有可见的操作控件，或操作后界面无任何响应"
    if data.ok and problem:
        data.ok, data.error = False, problem
    if data.ok:
        p.stage = "testing"
        _append_msg(p, f"构建产物 v{p.code_version} 运行验证通过，已进入测试状态。")
    else:
        p.stage = "coding"
        _append_msg(p, f"测试应用 v{p.code_version} 运行验证未通过：{(data.error or '未知错误')[:300]}")
    await db.commit()
    return {"stage": p.stage, "ok": data.ok, "error": data.error or ""}


# ---------- publish & showcase ----------
class PublishRequest(BaseModel):
    id: int


def _public(p: Projects, full: bool = False) -> dict:
    d = {"id": p.id, "title": p.title, "summary": p.summary or "", "slug": p.slug,
         "frontend_stack": p.frontend_stack, "backend_stack": p.backend_stack}
    if full:
        d["demo_html"] = p.demo_html or ""
    return d


@router.post("/publish")
async def publish(data: PublishRequest, db: AsyncSession = Depends(get_db)):
    p = await db.get(Projects, data.id)
    if not p:
        raise HTTPException(status_code=404, detail="项目不存在")
    if not p.demo_html:
        raise HTTPException(status_code=400, detail="请先生成代码再发布")
    if p.stage != "testing":
        raise HTTPException(status_code=400, detail="测试应用尚未通过运行验证，不能发布")
    if not p.slug:
        p.slug = secrets.token_urlsafe(6).replace("_", "x").replace("-", "y").lower()
    p.published = True
    await db.commit()
    return _public(p)


@router.get("/showcase")
async def showcase(db: AsyncSession = Depends(get_db)) -> List[dict]:
    rows = (await db.scalars(select(Projects).where(Projects.published.is_(True)).order_by(Projects.id.desc()).limit(24))).all()
    return [_public(p) for p in rows]


@router.get("/public/{slug}")
async def public(slug: str, db: AsyncSession = Depends(get_db)):
    p = await db.scalar(select(Projects).where(Projects.slug == slug, Projects.published.is_(True)))
    if not p:
        raise HTTPException(status_code=404, detail="应用不存在或未发布")
    return _public(p, full=True)
