# Aiko

> 本地单用户拟人化聊天 Agent —— 稳定人格、分层记忆、可感知的情绪状态。

Aiko 是一个运行在本地的对话角色。她不是"带聊天框的工具"，而是一个连续存在的角色：有稳定的人格锚点，有随对话缓慢变化、可解释可追溯的情绪，有跨会话的长期记忆。所有数据保存在本机，对用户完全透明、可修正、可删除。

项目状态：**规划功能已全部完成**（对话 / 情绪 / 记忆 / 人格 / 唤醒度驱动主动行为 / 书架共读 / 梦境 / 立绘表情），484 个测试全绿（server 432 + web 52），可日常使用。

## 功能特性

### 对话

- **真实流式对话**：OpenAI 兼容端点（默认 DeepSeek），UIMessage Stream 协议；
- **分层上下文**：最近 30 条消息进入窗口（`max_context_messages` 可调，直接影响 Prompt 组装），滑出窗口的内容由会话摘要自动回顾注入 system prompt，长对话不丢语境；
- **会话恢复**：刷新后自动恢复最近会话与消息，顺序严格按插入序（同毫秒 `rowid` 兜底）；
- **幂等提交**：`clientMessageId` 唯一约束，重复提交返回 409 并自动刷新会话；
- **对话管理**：侧边栏一键新建会话、多会话切换、删除单个会话与一键清空全部（两步确认）；
- **重新生成 / 重试**：最后一条回复支持一键重新生成（LLM 失败的占位消息同样走该入口重试），不重复计入情绪与记忆；删除会话会移除消息、状态事件、摘要与 Prompt 快照，长期记忆保留（来源链接自动解除）。

### 工具调用

- **内置工具**：`set_alarm`（设闹钟）、`get_current_time`（当前时间）、`calculator`（计算器）、`get_weather`（天气，wttr.in）——她在聊天中按需自行调用，你不需要手动触发；
- **可选联网搜索**：配置 Tavily Key（设置面板「搜索 API Key」或 `SEARCH_API_KEY` 环境变量）后开放 `web_search`，免费额度 1000 次/月；未配置时该工具不注册，模型也不会尝试调用；
- **多轮工具循环**：AI SDK `streamText` + `stopWhen: isStepCount(5)`——她可以先查天气/算数再基于结果继续说，而不是调完工具就停；
- **前端可见**：工具调用过程在消息流里展示（调用中 spinner → 结果卡片），全程中文标签，不打断对话流。

### 情绪状态

- **PAD 三维情绪模型**（愉悦度 / 唤醒度 / 支配度）：每轮聊天前由小 LLM 独立抽取情绪（max_tokens≈500，推理模型需足够 token 输出，失败降级为无事件，不阻断聊天），服务端换算为 PAD 增量（±0.3 截断）；**判定与状态解耦**——LLM 标签直接作为离散标签（判定层权威），PAD 三维只做累积 + 衰减（状态层），不再经数学往返分区；抽取 prompt 注入当前累积状态让模型感知情绪积累程度（渐进性由模型感知实现），并补全标签定义（被骂/质问一律判 tense，禁止判 curious）；
- **OU 时间衰减**：情绪随时间向角色气质基线回归（角色级半衰期参数，全局默认 6 小时）；状态面板支持**手动重置回基线**（写入 manual 事件，可追溯）；
- **多元关系（成长体验）**：关系不是线性阶段，而是 7 个独立维度——信任/熟悉/亲密/乐趣/依赖 + 负面维度 紧张/心结。**LLM 只判事件（深入分享/冲突/道歉/有趣互动等），数值由确定性规则表应用**（防模型自刷分），单日变化上限防刷；冲突后会真的有隔阂，需要道歉修复。事件识别支持"质重于量"——聊 10 轮交心胜过 100 轮闲聊。状态面板展示各维度与她的自省理由；
- **日记**：惰性生成——bootstrap 时自动补写**最近 7 天内所有缺失日**的日记（基于当日对话与情绪记录的第一人称回顾，LLM 失败静默重试，一天一篇幂等；出差几天回来打开应用，聊过的日子都会补上）；日记同样注入人格内核（`composePersonaSystem` 与聊天同源）——她的日记声音和聊天语气一致；独立面板展示（日期 + 情绪 emoji + 展开全文 + 两步删除）；日记开关可在设置中关闭（已写的保留）；
- **阅读 ↔ 情绪闭环**：读完一章（recap ready）后按章节内容抽取她的情绪，走与聊天完全相同的状态事件管线（OU 回归 → delta → 事件落库，source=`chapter_finished` 可审计），强度系数 0.6 克制；抽取同样注入当前累积 PAD 状态（渐进判定，与聊天抽取同规则）；她的当前情绪同时注入批注 / 故事线 / 划线评论——读得开心批注就轻快，读到虐心章她下章批注同步变沉，也会带进后续聊天；
- **可解释可追溯**：每次状态变化落库为带版本号的事件，原因、证据、置信度全部可见；状态面板与时间线实时展示因果链；
- **Prompt 注入**：当前情绪注入 system prompt 影响语气；环境变量 `EMOTION_ENGINE=off` 可整体关闭。

### 长期记忆

- **事实抽取**：用户消息经 LLM 结构化抽取为原子事实（置信度 < 0.7 进入待确认），写入时记录当次 PAD 坐标与唤醒度；
- **情感化检索**：按 `语义 + 情感一致性 + 时间邻近` 加权排序（0.6 / 0.3 / 0.1），Top-5 注入 system prompt；
- **记忆生命周期**：幂律遗忘只降权不删除（半衰期 = 基础值 × (1 + 唤醒度)），被检索的记忆获得再巩固强化；
- **会话摘要**：每 30 条消息异步生成（幂等可重试），并自动注入后续对话（见"分层上下文"）；
- **记忆透明**：🧠 记忆查看器支持状态/类型筛选、关键词搜索、来源消息定位、置信度与保留强度展示，以及确认 / 拒绝 / 编辑 / 删除 / 清空全部；删除后不再进入 Prompt 与检索；「会话摘要」分区让阶段性回顾可见可删（删除后不再注入对话）。

### 书架与共读（插件）

- **上传与解析**：TXT/EPUB 上传到她书架后自动解析、按章节切块入 FTS（可选向量），插件化实现（`plugins/aiko-bookshelf`）；
- **整章共读**：阅读区按整章滚动，上一章/下一章翻页，进度按章统计；**目录自由跳章**——阅读中随时跳到任意章，向前跳会把跳过章节补进故事线，向后跳保留已有故事线；
- **章节选择器**：开始共读 / 重新读一遍时可选从哪一章开始（默认第一章），从中间开始会自动异步预填 recap，Aiko 中途也能聊前文；
- **滚动故事线（recap）**：每翻到下一章异步生成一段"到目前为止的故事"（prompt 约束 200 字以内，硬顶 400 字），增量滚动更新（`recap_N = recap_{N-1} + 本章`）存于会话，批注生成与聊天上下文一起注入，保证跨章连贯且严格不剧透；
- **划线批注（微信读书式）**：进入章节时异步预生成批注——**数量按章节篇幅自适应**（约 3000 字一条，硬顶 3 条），quote 逐字校验 + 剧透过滤，失败可重试；**目录/封面等前置内容不批注**；批注按她当前生效的人格（内核 + 风格段，与聊天完全同源）与关系维度（与聊天逐字同源，紧张/心结等负面维度同样可见）生成，是她自己的语气和想法，不是书评；
- **自动 / 手动批注开关**：会话级开关——关闭后新章节不自动生成，「重新生成本章批注」始终可用；
- **你的划线与她的回应**：选中正文即可划线或写想法，保存后她异步生成评论（同样注入当前情绪）；批注/评论生成中前端自动轮询就绪；
- **严格知识边界**：她的"阅读记忆"只来自书架且只到当前读到的章节——没读到的地方她会坦白说不知道，聊天上下文注入同样以当前章节为界。

### 人格

- **锚点版本化**：人格锚点（PERSONA_CORE）不可被聊天内容或 Prompt 注入篡改；用户可在人格面板手动编辑锚点正文，新版本生效、可回滚，启动时校验正文与 hash 自洽；
- **人格内核**：十六岁少女气质、古灵精怪、**有点小脾气**（被怼会回嘴、嘴硬、别扭地赌气再自己先软下来）、**禁止万能共情套话**（"那种感觉我懂""抱抱你"）、**回复天然偏短**（两三句为主）；全链路同源（聊天 / 主动消息 / 书架批注 / 梦境 / 日记共用 `composePersonaSystem`）；
- **受控演化**：表达风格调整经过"提案 → diff → 用户确认"流程，版本化生效；
- **完全自定义**：初始人格只是种子（[docs/persona-core.md](docs/persona-core.md)），运行后在面板中改成任何你喜欢的角色；
- **全链路同源**：人格装配统一走 `composePersonaSystem`（内核读 prompts.json + 激活版本风格段），聊天、主动消息、书架批注、梦境、日记共用同一入口——改 prompts.json 或人格面板，所有场景同时生效；关系状态提示同样单一来源（`composeRelationshipStageLine`，聊天与书架共读逐字同源）；

### 梦境（她的内心生活）

- **梦从真实记忆里长出来**：bootstrap 时扫描**最近 7 天内所有缺失日**，每天掷骰（基础 0.5，负面情绪日 +0.2）决定是否做梦；素材从真实记忆按 `strength × (1+唤醒度)` 加权抽取 2~4 条——梦永远有真实出处，可以荒诞重组，但不引入素材之外的事件；
- **梦归本人**：记录永久保留（生成时 PAD 快照 + 溯源记忆 id），日记面板「🌙 梦境」分区可见可删；
- **梦痕浮出**：关系够熟（trust ≥ 0.5 或 closeness ≥ 0.6）时她可能主动讲一次昨晚的梦（掷骰 0.7）；你问到梦，她讲述原文并附溯源（"梦里那个厨房，是因为你说过在学做饭"）；没做梦记录时坦白说没做，绝不编造；
- **梦境开关**：设置中可关闭（不再生成、也不讲梦；已有记录保留）。

### 立绘表情（@aora-bot/engine）

- **万圣节猫猫**：ascii/ansi 画风（每帧光栅化为字符网格，ANSI 24-bit 色），煤球 Coal（nightcat 形状，樱粉眼睛），身体色 `rgb(62,56,116)`；
- **流式驱动**：服务端在聊天流中发 `data-agent-portrait-state` 事件——生成中 `thinking`，工具调用 `searching`，回复写完落最终态，失败落 `idle`；web 端从消息 parts 提取最新态驱动引擎切换；
- **状态丰富化**：情绪派生态 + 上下文覆盖——深夜（22:00-08:00）→ `drowsy`/`sleeping`、被夸 → `shy`、读书中 → `reading`、久别重逢（>24h）→ `celebrate`；情绪标签映射 6 态（idle/happy/humming/curious/sad/alerting）+ 兜底三维映射（bouncing/angry 等）；
- **bored**：非生成中且 5 分钟无任何流活动 → bored（等用户回话）；
- **生命感**：引擎自带眨眼、视线漂移、入场特效（旋转/弹跳/彩纸）、无人时偶发小跳/自转（antics）；
- **主动消息驱动**：主动消息到达时附带情绪标签，驱动立绘从 bored 切到对应态。

### 主动行为（唤醒度驱动，默认关闭）

- **唤醒度漂移**：长时间无消息时 arousal 向上漂移（OU 式渐近），漂移速率由当前情绪决定——tense（烦躁）半衰期 15min（越等越躁）、calm（平静）半衰期 60min（安静等），arousal 越过阈值（默认 0.5，0~1 可调）触发主动对话；
- **主动消息发出后 arousal -0.3**（说了话就满足一些，不立刻再发）；
- **策略选题**：情绪关怀（上次负面情绪 ≥24h 未跟进）→ 记忆回想（≥7 天未访问的旧记忆）→ 好奇提问；生成时注入当前情绪行（与聊天同源）——她烦躁时主动消息也带着那份烦躁；
- **治理**：滚动 24h 上限、最小间隔、免打扰时段，全部可调；设置面板「唤醒度触发阈值」可调；
- **实时进度条**：状态面板展示 arousal 向 0.5 漂移的进度（每 10 秒刷新，条满 = 触发）；
- 仅页面打开期间触发，被抑制不补发。

### 设置与数据

- **LLM 设置面板**：页面右上角 ⚙ 打开，Base URL / 模型 / API Key 页面内填写、保存热生效；Key 只写不读，任何响应仅回显掩码后四位；一键真实连通性测试（含延迟）；
- **提示词系统**：全部系统提示词集中在 `apps/server/src/prompts/prompts.json`（单一可编辑入口，JSON 覆盖优先、内置兜底，每次调用重新读取——改完保存立即生效，无需重启）；书架插件共享同一份 JSON，插件内置兜底提示词与 JSON 逐字同步（漂移测试锁定，改 JSON 必须同步改兜底）；
- **她的内心生活**：设置面板「内心生活」分区——日记、梦境两个独立开关（默认开启），关闭后不再生成新内容，已写的保留；
- **调试模式**：`app_settings.debug_mode` 开启后记录每次聊天的 Prompt 快照（system、命中记忆、窗口条数）；
- **数据控制**：`GET /api/export` 全量导出（已删除记忆仅保留审计不含内容）、`DELETE /api/data` 单事务清空用户数据并重置情绪状态（人格锚点与设置保留）。

## 技术栈

```text
前端：React 18 + TypeScript + Vite + Tailwind CSS v4
后端：Node.js 20+ + TypeScript + Hono
数据库：SQLite（better-sqlite3）+ Drizzle ORM
聊天协议：Vercel AI SDK v7（UIMessage Stream，已锁定 ai@7.0.166 / @ai-sdk/react@4.0.170）
状态管理：自研轻量 store（createStore + useSyncExternalStore，无外部状态库）
工程：pnpm workspace monorepo
测试：Vitest（workspace 统一版本，484 个用例全绿：server 432 + web 52）
```

## 快速启动

环境要求：Node.js 20+（开发验证于 v24）、pnpm 11（`corepack enable` 即可自动获取）。

```bash
pnpm install

# 同时启动前后端（后端 127.0.0.1:8787 / 前端 5173）
pnpm dev

# 或分开启动
pnpm dev:server
pnpm dev:web

pnpm test          # 全部测试（484 个：server 432 + web 52）
pnpm lint          # ESLint
pnpm gen:persona   # 从 docs/persona-core.md 重新生成新库初始锚点（已有数据库请在面板中编辑）
```

启动后打开 http://127.0.0.1:5173，**点右上角 ⚙ 设置**填入 API Key（默认已指向 DeepSeek：`https://api.deepseek.com` + `deepseek-chat`），点「测试连接」确认后即可对话。**不需要改任何配置文件。**

如偏好环境变量：复制 `apps/server/.env.example` 为 `apps/server/.env` 填入 `LLM_API_KEY`。配置优先级为：设置面板（`app_settings` 表）> 环境变量 > DeepSeek 默认值；切换第三方中转站只需在设置面板修改 Base URL 与模型。

## 可选：语义检索增强（Python）

默认的记忆"语义项"由 SQLite FTS5 实现，开箱即用。安装可选的 Python 服务后升级为 bge-base-zh 向量语义召回；未安装时聊天完全不受影响（自动降级）。**当前检索模式在设置面板「记忆检索」区块实时可见**——语义可用、降级原因（含错误信息）、未验证状态都会明确展示，不再静默降级。

| 文件 | 职责 |
|---|---|
| `services/embedding/embedder.py` | bge-base-zh-v1.5 封装（惰性加载，归一化 768 维输出；全链路唯一出现模型名的地方） |
| `services/retrieval/store.py` | SQLite 向量持久化 + 全量余弦检索 |
| `services/retrieval/chunker.py` | 对话按轮切片，超长句子二次切分 |
| `services/retrieval/local_retriever.py` | 组装以上三者，实现 MemoryRetriever 契约 |
| `services/retrieval/cli.py` | JSON stdin/stdout 粘合层 |
| `apps/server/src/chat/memory-client.ts` | TS 子进程客户端，首次失败进程内禁用 |

**开发机首次运行**（本模块需要 Python 3.10+）：

```bash
python -m venv .venv
.venv\Scripts\pip install -r services/embedding/requirements.txt

# TS 侧对接：PYTHON_EXECUTABLE 指向 venv 解释器
# PowerShell: $env:PYTHON_EXECUTABLE = "D:\code\ai\.venv\Scripts\python.exe"
# 或直接使用已下载的本地模型：EMBEDDING_MODEL_NAME 指向模型目录（如 data/models/bge-base-zh-v1.5），无需联网
# 在线下载则建议先设置 HF 镜像（模型约 400MB）
$env:HF_ENDPOINT = "https://hf-mirror.com"   # PowerShell
.venv\Scripts\python services/embedding/embedder.py        # 冒烟：期望 shape (2, 768)
.venv\Scripts\python services/retrieval/local_retriever.py # 冒烟：期望 smoke OK（无需模型）
.venv\Scripts\python services/retrieval/semantic_check.py  # 真语义召回验证（需先设 EMBEDDING_MODEL_NAME）
```

配置项（`EMBEDDING_MODEL_NAME` / `EMBEDDING_DEVICE` / `MEMORY_DB_PATH` / `MEMORY_TOP_K` 等）见 `apps/server/.env.example`。

已知限制：全量余弦检索约 10 万条内毫秒级，超过需把 `store.py` 换成 FAISS（只换一个文件）；每轮入库为同步子进程调用，若成瓶颈可将 CLI 升级为常驻 HTTP 服务（只改 `memory-client.ts`）。

## 项目结构

```text
.
├─ apps/
│  ├─ web/                     # React 前端
│  │  └─ src/
│  │     ├─ app/               # App 启动状态机 / ChatView / Bootstrap / CharacterPortrait（立绘）
│  │     ├─ chat/              # useChat、transport 契约映射、消息组件
│  │     ├─ persona/           # 人格面板（锚点编辑 / 提案 diff / 版本历史）
│  │     ├─ proactive/         # 主动消息前端（空闲计时 / 设置 / 历史）
│  │     ├─ settings/          # LLM 设置弹窗
│  │     ├─ status/            # 情绪状态面板与状态时间线
│  │     ├─ memories/          # 记忆查看器抽屉
│  │     ├─ bookshelf/         # 书架与共读面板（整章阅读 / 划线批注 / 侧栏列表 / 章节选择器 / 目录跳章）
│  │     ├─ diary/             # 日记与梦境面板（每日回顾 / 梦境分区 / 溯源展示）
│  │     └─ shared/            # API 领域函数（唯一 fetch 点）/ store / 组件
│  └─ server/                  # Hono 后端（仅监听 127.0.0.1:8787）
│     ├─ drizzle/              # SQL 迁移（启动时自动执行，幂等）
│     └─ src/
│        ├─ api/               # /api/health、/api/dev/mock-chat（仅开发环境）
│        ├─ plugins/            # 插件挂载点（上下文注入/情绪抽取/记忆检索/主动策略）+ 类型化注册表
│        ├─ bootstrap/         # 会话恢复服务（日记/梦境 7 天窗口补写入口）
│        ├─ chat/              # 聊天编排 / 情绪抽取与 OU 衰减 / 分层上下文（窗口+摘要）/ 语义记忆接入
│        ├─ emotion/           # 阅读情绪闭环（章节情绪落库，与聊天同一套状态数学）+ 内部路由
│        ├─ persona/           # 人格装配（composePersonaSystem 全链路同源）/ 演化（提案/diff/确认/回滚）
│        ├─ dream/             # 梦境惰性生成（7 天窗口补写/掷骰/素材加权/梦痕浮出）与 API
│        ├─ proactive/         # 主动消息（策略 / 时机治理 / API）
│        ├─ conversations/     # 会话列表、详情分页与删除
│        ├─ memories/          # 记忆 repository / 情感化检索 / 生命周期（遗忘·再巩固·摘要）
│        ├─ extraction/        # 事实抽取器（LLM 容错解析，可注入测试）
│        ├─ state-timeline/    # 状态事件分页接口
│        ├─ data-control/      # 数据导出与删除
│        ├─ settings/          # LLM / 内心生活开关服务与路由（DB 优先，热生效）
│        ├─ util/              # 惰性生成共用工具（日期边界 / LLM 补全工厂）
│        ├─ llm/               # OpenAI 兼容 Provider（按配置键缓存）
│        ├─ db/                # 连接层 / 全部表 schema / 迁移 / 幂等 seed
│        └─ config/            # 服务 / LLM / 数据目录环境变量校验
├─ packages/
│  └─ shared/                  # Zod schema（单一事实来源）与共享类型
├─ services/
│  ├─ embedding/               # bge-base-zh embedding 封装（惰性加载，CPU 即可）
│  └─ retrieval/               # SQLite 向量存储 / 对话切片 / 检索组装 / JSON CLI
├─ plugins/                    # 外部插件目录（plugin.json 清单，AIKO_PLUGINS_DIR 可覆盖）
│  └─ aiko-bookshelf/          # 书架插件：index.mjs（路由/数据访问）+ lib/parsing.mjs（解析切块）+ lib/generation.mjs（LLM 生成，依赖注入）+ lib/prompt-fallbacks.mjs（内置兜底提示词，与 prompts.json 逐字同步，漂移测试锁定）
├─ data/                       # 本地 SQLite 数据（不入库）
└─ docs/                       # 活文档（API 契约 / 数据库 / 人格种子）；历史设计文档在 docs/archive/

## 插件架构（Phase 1）

服务端已提供四个类型化插件挂载点（apps/server/src/plugins/），内置实现以 builtin.* 插件身份注册，第三方可用同一 register API 扩展：

| 挂载点 | 接口 | 内置插件 |
|---|---|---|
| 上下文注入 | ContextContributor（按 order 排序，失败降级跳过） | 关系阶段 / 情绪行 / 梦痕 / 长期记忆 / 语义记忆 / 会话摘要 |
| 主动消息策略 | ProactiveStrategyPlugin（按 priority 依次尝试） | 情绪关怀 / 记忆回想 / 好奇提问 |
| 情绪抽取 | EmotionExtractorPlugin | emotion-llm-v3 |
| 记忆检索后端 | MemoryRetrieverPlugin | semantic-python / noop |

设计边界：人格内核（锚点 + 风格）、消息持久化、数据导出/删除**不开放插件化**——这是安全底线；插件注入的内容随 debug_mode 进入 Prompt 快照，可审计。

**Phase 2 已完成**：插件支持启用/禁用（`PATCH /api/plugins/:id`，持久化于 `app_settings`，设置面板可视化开关，即时生效）；事件总线（`message_created` / `state_changed` / `summary_ready` / `response_completed`，handler 抛错自动隔离不阻断聊天）。**Phase 3 已完成**：插件目录发现（默认 `plugins/`，`AIKO_PLUGINS_DIR` 可覆盖）+ `plugin.json` 清单——支持声明式上下文模板（`{{today}}` 插值）、工具链接前端插槽（侧栏「插件链接」）、以及 ESM 代码入口 `install(api)`（可访问全部注册表与事件订阅）。清单非法或入口失败只跳过该插件，绝不阻断启动。

## 文档导航

| 文档 | 说明 |
|---|---|
| [docs/api-contract.md](docs/api-contract.md) | API 契约：接口定义、错误码、流式协议、幂等策略、实测记录 |
| [docs/database-schema.md](docs/database-schema.md) | 数据库设计：SQLite 表结构、约束、迁移与事务 |
| [docs/bookshelf-dream-design.md](docs/bookshelf-dream-design.md) | 书架·共读·梦境设计文档（Phase A/B/C 实施依据） |
| [docs/persona-core.md](docs/persona-core.md) | 人格锚点初始种子 v5（古灵精怪、会做梦会无聊会害怕；关系从陌生开始随相处成长；可在面板自定义编辑） |

> 历史设计文档（需求、技术设计、React 架构、记忆/情绪设计等）已归档至 [docs/archive/](docs/archive/)，仅供查阅，不再随功能更新维护。

## 安全与隐私

- 本地单用户应用，后端仅监听 `127.0.0.1`，不暴露到局域网或公网；
- 所有业务数据保存在本机 SQLite（`data/`），不自动上传云端；
- LLM API Key 支持环境变量或本地设置面板写入（存于本机 SQLite，明文保存——本地单用户应用常规做法），任何接口不回显完整 Key、不写日志；
- 调用外部 LLM 时会携带近期对话内容，这一数据流向会在 UI 中明确告知。

## License

待定。