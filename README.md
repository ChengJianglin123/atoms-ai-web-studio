# Atoms AI Web Studio · Born for the Ultimate

一个用 AI 从一句需求一路生成可运行 Web 应用的平台：先反问澄清需求，再生成带状态流转的页面设计图，然后生成 React + TypeScript 源码，在浏览器里编译并做运行验证，最后发布成公开地址。

## 使用流程

1. **首页**：输入应用需求，下方是“我的项目”和“推荐案例”（已发布的应用）。
2. **需求澄清**：AI 判断需求里有没有关键歧义，最多反问 3 个问题；需求清楚时直接跳过。
3. **设计图**：按“页面 → 状态 → 数据与可操作项”三层结构生成：
   - 同一页面的不同状态（默认、加载中、空数据、错误、弹窗等）各画一张高保真设计稿；
   - 用箭头画出状态之间、页面之间的切换；
   - 可以在电脑和手机尺寸之间切换；
   - 左侧对话框可以反复提修改意见。
4. **代码生成**：固定使用 React 18 + TypeScript + Vite 的纯前端工程（数据存在浏览器本地）：
   - 配置文件由平台固定提供；
   - 业务文件按依赖顺序逐个生成，后写的文件引用前面已写好的真实代码；
   - 会结合历史失败原因，避免同类问题重复出现。
5. **编译与运行验证**：在浏览器里用 esbuild-wasm 把源码编译成一个页面，再放进隐藏的沙箱运行，并自动点击、按键、输入，检查以下几点：
   - 没有报错；
   - 界面有实际内容；
   - 操作后界面有反应。

   失败时会带着报错自动修复，最多 2 次。
6. **测试**：左侧对话修改代码，右侧运行应用；可以查看源码、下载 ZIP。
7. **发布**：生成公开地址 `/p/{slug}`，应用会出现在首页的推荐案例中。

预览和发布用的都是这份源码编译出来的同一个页面，所见即所得。

## 技术栈

| 部分 | 技术 |
|---|---|
| 平台前端 | React、TypeScript、Vite、Tailwind CSS、shadcn/ui、esbuild-wasm、JSZip |
| 平台后端 | FastAPI（Python）、SQLAlchemy；数据库用 Atoms Cloud（FuncSea） |
| AI 模型 | DeepSeek（`deepseek-flash`，通过兼容 OpenAI 的接口调用） |

## 目录结构

```
backend/
  routers/studio.py   生成任务（反问 / 设计图 / 源码）、运行验证、发布与推荐案例接口
  models/             projects、gen_jobs 数据表
frontend/
  src/pages/          首页、项目工作台（Studio）、公开应用页
  src/components/     设计图流程图、星空背景、Logo
  src/lib/            接口封装、浏览器端编译（bundleApp）、沙箱运行验证（verifyApp）
  public/esbuild.wasm 浏览器端编译器
```

## 主要接口（前缀 `/api/v1/studio`）

| 接口 | 说明 |
|---|---|
| `POST /jobs`、`GET /jobs/{id}` | 创建和查询生成任务（clarify / design / source），任务在后台运行，并定时上报状态 |
| `GET /projects/{id}/latest_job` | 查询项目最近一次任务；超过 90 秒没有上报状态的任务判为中断 |
| `POST /projects/{id}/verify` | 提交运行验证结果，后台会再检查一遍，通过后才进入测试阶段 |
| `POST /publish`、`GET /showcase`、`GET /public/{slug}` | 发布、推荐案例、公开访问 |

## 运行配置

后端需要以下环境变量：

- `DEEPSEEK_API_KEY`：必填
- `DEEPSEEK_MODEL`：可选，默认 `deepseek-flash`

## 已知限制

- 平台没有登录系统，任何访问者都能看到和删除所有项目。
- 生成的应用只有前端，只能使用 react 和 react-dom；预览页面要从 esm.sh 加载 React，网络不通时无法运行。
- 运行验证只检查能不能正常运行和操作，不验证业务逻辑是否正确。
