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
    return choice.message.content or ""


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


def _v_design(p: dict) -> dict:
    pages = p.get("pages")
    if not isinstance(p.get("title"), str) or not isinstance(pages, list) or not 1 <= len(pages) <= 10:
        raise ValueError("需要 title 和 1-10 个 pages")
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
                 '"pages":[{"id":"login","name":"登录页","background":"可选，该页单独背景，省略则用 theme.background",'
                 '"description":"页面作用","elements":[{"label":"登录按钮","type":"button|input|link|list|card|modal|text",'
                 '"action":"点击后的详细行为说明","states":["默认","加载中","禁用"]}]}],'
                 '"transitions":[{"from":"login","to":"home","trigger":"登录成功"}]}')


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
    system = ("你是资深 UX 设计师，把 Web 应用需求转化为“页面设计图”结构化数据：列出每个页面、页面内可操作元素、"
              "每个元素的可操作状态及操作的详细说明，以及页面间的状态流转（含失败/异常分支）；并根据产品调性给出整体视觉主题配色（背景可用渐变）。中文输出。"
              f"只返回 JSON，结构：{DESIGN_SCHEMA}")
    user = f"需求：{p.requirement}\n补充回答：{a.get('answers') or '无'}"
    if p.design:
        user += f"\n当前设计图：{p.design}\n修改要求：{a.get('instruction') or ''}\n请在当前设计图基础上修改，返回完整的新设计图。"
    return await _ask_json(system, user, _v_design, 8000)


def _v_plan(p: dict) -> dict:
    files = p.get("files")
    if not isinstance(files, list) or not files:
        raise ValueError("files 必须是非空数组")
    out = []
    for f in files[:24]:
        if not isinstance(f, dict) or not isinstance(f.get("path"), str):
            raise ValueError("每个文件需要 path 字符串")
        out.append({"path": f["path"].strip().lstrip("/"), "purpose": str(f.get("purpose", ""))})
    return {"files": out}


def _strip_fence(text: str) -> str:
    text = text.strip()
    m = re.match(r"^```[\w+-]*\s*\n(.*?)\n?```\s*$", text, re.DOTALL)
    return m.group(1) if m else text


async def gen_source(p: Projects, a: dict) -> dict:
    stack = f"前端：{p.frontend_stack}；后端：{p.backend_stack}"
    instruction = a.get("instruction") or ""
    current = {f["path"]: f["content"] for f in json.loads(p.code_files or "[]")} if instruction else {}
    plan_sys = (f"你是全栈架构师。根据页面设计图规划可运行项目的文件清单（{stack}）。前端放 frontend/，后端放 backend/，"
                "根目录含 README.md。文件数量 6~20 个，保持精简。"
                '只返回 JSON：{"files":[{"path":"frontend/src/App.tsx","purpose":"该文件职责的一句话说明"}]}')
    plan_user = _design_spec(p)
    if current:
        plan_user += f"\n现有文件：{list(current)}\n修改要求：{instruction}\n返回修改后的完整文件清单（保留未改动的文件）。"
    plan = (await _ask_json(plan_sys, plan_user, _v_plan, 2000))["files"]
    paths = [f["path"] for f in plan]
    spec = _design_spec(p)
    sem = asyncio.Semaphore(6)

    async def write(f: dict) -> dict:
        system = (f"你是全栈工程师，正在编写项目（{stack}）中的一个文件。代码完整可运行、精简，不写占位 TODO。"
                  "只输出该文件的原始内容，不要 markdown 代码块，不要任何解释。")
        user = f"{spec}\n项目全部文件：{paths}\n当前要编写：{f['path']}（{f['purpose']}）"
        if f["path"] in current:
            user += f"\n该文件现有内容：\n{current[f['path']]}\n修改要求：{instruction}\n输出修改后的完整文件。"
        async with sem:
            content = _strip_fence(await _ask(system, user, 8000))
        if not content:
            raise GenError(f"文件 {f['path']} 生成为空，请重试")
        return {"path": f["path"], "content": content}

    return {"files": await asyncio.gather(*(write(f) for f in plan))}


async def gen_demo(p: Projects, a: dict) -> dict:
    system = ("你是前端工程师。根据设计图生成一个可直接在浏览器运行的单文件 HTML 应用（内联 CSS 与 JS，可通过 CDN 引入库），"
              "完整实现所有页面、可操作元素和页面流转；需要后端的数据用 localStorage 模拟持久化。界面美观、中文。"
              "只返回完整 HTML，以 <!DOCTYPE html> 开头。")
    user = _design_spec(p)
    if a.get("instruction") and p.demo_html:
        user += f"\n当前 HTML：\n{p.demo_html}\n修改要求：{a['instruction']}\n返回修改后的完整 HTML。"
    html = _extract(await _ask(system, user, 30000), "<")
    if "<html" not in html.lower():
        raise GenError("测试应用生成失败，请重试")
    return {"html": html}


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
        p.stage = "testing"
        files = len(json.loads(p.code_files or "[]"))
        _append_msg(p, f"已按要求修改代码（v{p.code_version}），可在右侧测试。" if a.get("instruction")
                    else f"代码 v{p.code_version} 已生成：{files} 个源码文件，测试应用已启动。")


GENERATORS = {"clarify": gen_clarify, "design": gen_design, "source": gen_source, "demo": gen_demo}


async def _run_job(job_id: int) -> None:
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
    if not await db.get(Projects, data.project_id):
        raise HTTPException(status_code=404, detail="项目不存在")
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


STALE_SECONDS = 15 * 60


async def _expire_if_stale(db: AsyncSession, job: GenJobs) -> None:
    """Mark a job failed when it stopped progressing (e.g. the server restarted)."""
    if job.status not in ("queued", "running") or not job.updated_at:
        return
    updated = job.updated_at if job.updated_at.tzinfo else job.updated_at.replace(tzinfo=timezone.utc)
    if (datetime.now(timezone.utc) - updated).total_seconds() > STALE_SECONDS:
        job.status, job.error = "failed", "生成任务已中断（服务重启或超时），请点击重试"
        await db.commit()


@router.get("/projects/{project_id}/latest_job")
async def latest_job(project_id: int, db: AsyncSession = Depends(get_db)):
    job = await db.scalar(select(GenJobs).where(GenJobs.project_id == project_id).order_by(GenJobs.id.desc()).limit(1))
    if job:
        await _expire_if_stale(db, job)
    return _job_out(job) if job else None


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
