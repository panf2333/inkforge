# InkForge 开发计划

> 个人小说写作平台：采集热门小说的公开数据 → 拆解题材与结构 → 分层生成原创小说 → 导出发布。
>
> 最后更新：2026-10-29

## 0. 前提与风险

| 风险 | 说明 | 对策 |
|---|---|---|
| 版权 | 网文正文受版权保护，主流平台用户协议禁止爬取 | 只采集**公开元数据**（榜单、书名、简介、标签、字数、章节标题）；正文不入库、不改写；拆解产出的是抽象模式而不是原文 |
| 订阅转 API | 通过 cliproxy 把订阅 OAuth 额度当 API 用，可能违反服务条款，有封号风险 | 主用官方 CLI `agy` 的非交互模式（见第 2 节）；cliproxy 只保留为可选后端，默认关闭 |
| 平台 AI 规定 | 番茄、起点等平台对 AI 生成内容有声明或限制要求，自动发布脚本可能违规 | 第一版只做"导出 + 人工发布"；发布前核对目标平台规则 |
| 正文批量下载 | 番茄"免费"指广告变现的免费阅读，版权仍属作者和平台；网页正文有字体混淆等反爬措施，绕过技术保护措施本身就违法（《著作权法》对此有专门规定） | **不做正文下载器**；深度拆解只用公开信息（简介、目录、章节标题、数据指标）和你自己阅读后写的笔记 |
| 番茄严查 AI 量产 | 2026-05 公告禁止"滥用 AI 工具批量生成"；7 月拒签 16 万本、处置 5621 个量产账号，严重者永久封号 | 定位为 **AI 辅助、人主导**，不做批量量产；每一层都必须经过人工修改；内置去 AI 味和质量审稿 |

## 0.1 题材路线

结论：**先做女频短故事，再做男频长篇。**

| 阶段 | 方向 | 理由 |
|---|---|---|
| 第一步 | 女频短故事（1–3 万字）：追妻火葬场、复仇、古言、情感反转 | 篇幅短、验证快，一周能试多个题材；AI 生成短篇一致性问题小；番茄有短故事扶持；容易改编短剧 |
| 第二步 | 男频长篇脑洞文：规则怪谈 + 无限流、都市、系统流 | 当前上升类型；依赖记忆系统保证长篇一致性 |
| 持续 | 用榜单数据决定下一个题材 | 用数据选题，不凭感觉 |

备注：番茄新书爆款率据称不到 0.8%，头部效应强。全勤奖、分成比例等收入数字来自非官方来源，以作者后台协议原文为准。

## 1. 整体架构：云端 Web + 本地 Runner

`agy` 只能跑在本机（依赖本机登录的订阅），所以采用**混合部署**：Web 和数据放在 Cloudflare，生成任务由本机 Runner 主动拉取执行。本机**不对公网开放任何端口**。

```
         浏览器
           │  (Cloudflare Access 登录保护)
           ▼
┌───────────────────────── Cloudflare ─────────────────────────┐
│  Workers 静态资源：前端 SPA（React + Vite），与 API 同域名      │
│  Workers：API（Hono）                                          │
│    ├─ D1：书目/标签/人物/关系/大纲索引/任务队列/调用日志         │
│    ├─ R2：章节 md、大纲 md、人物图片、导出文件                   │
│    └─ Vectorize：章节摘要与设定片段的向量检索                    │
└──────────────────────────────▲───────────────────────────────┘
                               │ HTTPS 出站轮询（Runner Token 鉴权）
┌──────────────────────── 本机（Oracle VM）──────────────────────┐
│  Runner（Python）                                              │
│    ├─ 拉取任务 → 组装上下文 → 调用 LLM → 回传结果/流式进度        │
│    ├─ LLM 网关：agy 常驻会话（主）│ Gemini API Key │ cliproxy（可选）│
│    ├─ 榜单采集（crawler）                                       │
│    └─ library/ 本地镜像（git 版本管理，作为备份）                 │
└──────────────────────────────────────────────────────────────┘
```

### 为什么这样拆

- **Pages + Workers + D1 + R2** 都在 Cloudflare 免费额度内，单人使用足够。
- Worker 不能直接调用本机的 `agy`，所以由 Runner **主动出站拉任务**（轮询 `/api/jobs/next`，或连接 Durable Object 的 WebSocket），不需要内网穿透。
- 生成进度：Runner 把流式文本分段 POST 回 Worker，前端轮询或通过 SSE 展示。

### 任务流

```
前端点"生成第 12 章" → Worker 写入 job 表(status=queued)
  → Runner 领取 → 从 D1/R2 拉上下文包 → agy 生成
  → 分段回传进度（每次回传同时续租）→ 写入 R2 的 chapters/0012.md、更新 D1 → status=done
  → 触发后处理任务：章节摘要、人物状态更新、伏笔检查、向量入库
```

**领取与租约**（防止 Runner 崩溃后任务永远卡在 running，也防止重复领取）：

```sql
-- 原子领取：一条语句完成，两个 Runner 不会领到同一个任务
UPDATE job SET status='running', runner_id=?, claimed_at=now, lease_until=now+5min,
       attempts=attempts+1
WHERE id = (SELECT id FROM job
            WHERE status='queued'
               OR (status='running' AND lease_until < now)   -- 租约过期的任务重新领取
            ORDER BY created_at LIMIT 1)
  AND attempts < max_attempts
RETURNING *;
```

- Runner 每 30 秒发一次心跳（或随进度回传）把 `lease_until` 往后推。
- 租约过期没续上 → 任务被重新领取；`attempts` 达到上限 → `status=failed`，在网页上显示错误，可手动重试。
- 回传结果时校验 `runner_id`，旧的 Runner 晚到的结果直接丢弃。

## 2. LLM 后端方案

### 2.1 主用：`agy` 常驻会话（已在本机实测可用）

`agy` 支持 stream-json 多轮模式：启动一次，从 stdin 每行发送一条消息，同一会话保持上下文。

```bash
agy --input-format stream-json --output-format stream-json \
    --model gemini-3.8-flash-low -p=
# stdin 每行一条：
{"event":"user","message":{"content":"……"}}
# stdout 事件：init → step_update(text_delta 流式) → result(每轮结束)
```

本机可用模型（`agy models`）：Gemini 4 Argon（low/medium/high）、Gemini 3.8 Flash（low/medium/high）、Claude Opus 5.5 / Sonnet 5.5（low/medium/high）、GPT-OSS 120B。

实测注意点：

| 项 | 结论 | 处理 |
|---|---|---|
| 系统开销 | 每轮固定开销按模型不同：Claude 约 5.7k、Gemini 约 7.1k input token（试跑实测），常驻会话也省不掉，未命中缓存 | 开销值按模型写进配置（`overhead_tokens`），不硬编码；尽量把一次请求做大 |
| 上下文延续 | 同一会话内自动保持 | 只用于对话式步骤（见下面"两种调用模式"） |
| 历史膨胀 | 每轮带上全部历史，token 越来越多 | 对话式会话计入预算，超过阈值就总结后换新会话；跨进程可用 `--conversation <id>` 恢复 |
| 它是 agent | 自带 `run_command`、`write_to_file`、`generate_image` 等工具，权限模式为 `request-review`；无头模式下一旦发起工具调用会**一直等待批准而卡死** | 在空的隔离目录运行，加 `--sandbox`；提示词禁止使用工具；解析事件流，**出现任何工具调用步骤立即中止**；每轮设超时，超时就杀进程重启 |
| 结构化输出 | 支持 `--json-schema` | 人设卡、节拍表、状态更新都用 schema 强制输出 JSON |

**两种调用模式**：

| 模式 | 用在哪 | 上下文来源 |
|---|---|---|
| **单次调用（默认）** | 正文生成、润色、抽取、摘要、审稿等所有生成任务 | 每次开新会话，上下文**只来自 ContextPack**（见 5.2），不带会话历史，避免历史和上下文包重复、超窗 |
| **对话式会话** | 网页上和 AI 反复讨论人物卡、节拍表这类需要来回修改的步骤 | 会话历史；历史 token 计入预算，超阈值就总结换新会话 |

`AgySession` 封装：

```
AgySession
├── start(model, workdir)          subprocess，隔离目录 + --sandbox
├── send(prompt, timeout) -> (text, usage)
│     写一行 NDJSON，读事件直到 result；
│     出现工具调用步骤 → 中止并报错；超时 → kill 进程，任务标记可重试
├── history_tokens()               对话式模式下累计的历史 token
├── rotate(summary)                总结后换新会话
└── 每轮 usage 写入 llm_call_log
run_once(model, prompt, schema?)   单次调用模式：起进程 → send → 关闭
```

### 2.1.1 额度原则

- **抓取不消耗 LLM 额度**，只有 LLM 处理才消耗。所以抓取可以按需，LLM 处理要省。
- 每次调用有 5.7k–7.1k token 的固定开销（视模型而定），所以**批量处理**：一次调用处理 30–50 条评论或一整个榜单，不要一条一调。
- 低价值任务（抽取、摘要、标签映射）用 Flash low；高价值任务（大纲、正文、润色）才用强模型。
- 每次调用记录 usage；遇到限流就自动降级到下一个模型，并在面板上显示。

### 2.2 备用：Gemini API（AI Studio Key）

- Google AI Pro 的订阅额度和 AI Studio / Gemini API 额度是**两套**；免费层近一年多次缩减，Pro 模型可能只开放给付费层，具体额度以 AI Studio 项目页为准。免费层的数据可能被用于改进产品。
- 用途：低频的轻量任务（摘要、分类、标签、榜单分析），以及 agy 不可用时的 fallback。

### 2.3 可选：cliproxy

- 本机 Docker 部署：容器 `cli-proxy-api`（`eceasy/cli-proxy-api:v8.0.10`），端口 8317 只在内部网络 `cliproxyapi_internal`，经 nginx 容器 `cliproxyapi-gateway`（80/443）对外；配置在 `/opt/cliproxyapi/config.yaml`。
- 有条款风险，默认关闭，只保留配置项。

### 2.4 路由配置示例

```yaml
providers:
  agy:      { kind: agy, workdir: ~/.inkforge/agy-sandbox, sandbox: true }
  gemini:   { kind: openai_compat, base_url: https://generativelanguage.googleapis.com/v1beta/openai/, api_key: ${GEMINI_API_KEY} }
  cliproxy: { kind: openai_compat, base_url: https://<nginx 网关域名>/v1, api_key: ${CLIPROXY_KEY}, enabled: false }
  # 走 nginx 网关 cliproxyapi-gateway，不要写容器 IP（容器重建后 IP 会变）

routing:   # 初始值来自 2026-10-29 试跑，正式评测后更新
  bible:     agy/claude-opus-5-5-medium    # 世界观、人设、大纲（重逻辑）
  draft:     agy/gemini-4-argon-medium     # 正文初稿（网文节奏），备选 claude-sonnet-5-5-medium
  polish:    agy/claude-sonnet-5-5-medium  # 润色、去 AI 味
  review:    agy/claude-sonnet-5-5-medium  # 一致性审稿
  extract:   agy/gemini-3.8-flash-low      # 评论抽取、标签映射、摘要（试跑只测了 medium，low 档待评测确认）
  report:    agy/gemini-4-argon-medium     # 周报、选题建议

fallback:    # 按任务分级，不是一个全局 fallback
  low_value:            # extract / summarize / report：可以降级到 API 免费层
    - agy/gemini-3.8-flash-low
    - gemini/<填具体模型名>
  creative:             # bible / draft / polish / review：涉及未发表的稿件
    - agy/claude-sonnet-5-5-medium
    - agy/gemini-4-argon-medium
    # 不降级到免费层（免费层数据可能被用于改进产品）；
    # 只有配置了付费 Key 才加 gemini 付费层；都不可用就让任务排队等待，并在面板提示
```

`<填具体模型名>` 在 P0 实现时从 AI Studio 的可用模型列表确定，配置加载时校验，不允许占位符。

### 2.5 模型评测模块（`runner/bench/`）

目的：用数据决定每类任务用哪个模型，新模型出来时重跑一遍。

**试跑记录**：`docs/benchmarks/2026-10-29-pilot/`（4 个模型 × 2 个任务，单样本，只作参考）。

| 观察 | 结论 |
|---|---|
| Claude Opus 文笔最好、逻辑最稳，Sonnet 接近且最快 | 大纲、润色、审稿用 Claude |
| Gemini Argon 钩子最强、网文节奏最好，输出 token 最省；Flash 网文味最浓但用力过猛 | 正文初稿候选 |
| 抽取任务 Gemini 分类更干净 | 抽取用 Gemini Flash low |
| 系统开销 Claude 约 5.7k、Gemini 约 7.0k token；Flash medium 思考 token 很多 | 批量任务注意档位 |

**评测集**（存 `bench/cases/`，每类 5–10 个用例）：

| 任务 | 用例 | 自动指标 | 人工 / 评审指标 |
|---|---|---|---|
| 开篇写作 | 不同题材的设定 → 800 字开篇 | 字数达标、耗时、token | 钩子强度、网文感、文笔、AI 味 |
| 续写 | 给人物卡 + 前文摘要 + 章纲 → 一章 | 字数、是否出现未登场人物 | 一致性、衔接、节奏 |
| 润色 | 给 AI 味重的段落 → 改写 | 改动率 | AI 味下降程度、是否改坏情节 |
| 抽取 | 评论 → JSON | JSON 有效率、字段召回率（对照标注） | 分类是否干净 |
| 大纲 | 创意 → 节拍表 | schema 有效率 | 结构合理性、反转质量 |

**评审方式**：
1. **盲评（主）**：Web 上 A/B 两两对比，隐藏模型名，你选更好的一个，结果用 Elo 排名。
2. **交叉 LLM 评审（辅）**：Claude 评 Gemini 的输出、Gemini 评 Claude 的输出，避免自评偏向；按评分细则打分。
3. **性价比**：订阅模式下没有单价，用"质量分 ÷（耗时 × token）"和"是否触发限流"来衡量，每个模型记录每日调用次数和限流次数。

**运行频率**：新模型出现时或每月一次；每次结果存 `docs/benchmarks/<日期>/`，自动更新路由建议，人工确认后改配置。

## 3. 书库组织：按章拆分的 Markdown

每本书在 R2 上是一个目录（本机 `library/` 有一份 git 镜像）。**一章一个文件，大纲和正文分开**，生成时按需分批加载。

**唯一权威来源**（同一份数据只在一个地方修改，其他地方都是导出）：

| 数据 | 权威来源 | 其他副本 |
|---|---|---|
| 结构化数据：书目、标签、人物卡字段、关系、伏笔、人物状态、时间线、选题卡 | **D1** | R2 里的 `book.yaml`、`relations.yaml`、`memory/*.yaml`、人物卡 frontmatter 都是从 D1 **导出**的只读快照 |
| 长文本：正文、大纲、章纲、人物小传、设定、摘要 | **R2 的 md** | D1 只存索引（路径、字数、版本） |
| `library/` 本地镜像 | 不是权威来源 | Runner 定时从 D1 + R2 导出，用 git 记录版本，作为备份 |

网页上的所有编辑（包括确认状态 diff）都只写权威来源，写完再触发导出。ContextPack 和审稿 agent 只读权威来源，不读导出文件。下面目录结构里的 yaml 文件都按导出快照理解。

```
library/<book-slug>/
├── book.yaml                 # 书名、类型(短故事/长篇)、频道、标签、状态、目标平台、字数
├── bible/
│   ├── premise.md            # 一句话创意 + 卖点
│   ├── world.md              # 世界观、势力、力量体系
│   └── style.md              # 文风要求、人称、禁用词、示例段落
├── characters/
│   ├── <id>.md               # 人物卡：frontmatter 放结构化字段，正文放小传
│   └── images/<id>-*.png     # 立绘
├── relations.yaml            # 人物关系边（带起止章节）
├── outline/
│   ├── book.md               # 全书大纲
│   ├── volumes/v01.md        # 分卷大纲（短故事没有这一层）
│   └── chapters/0001.md      # 章纲：情节点、出场人物、伏笔埋/收
├── chapters/
│   └── 0001.md               # 正文（frontmatter：标题、字数、版本、状态）
├── summaries/
│   └── 0001.md               # 章节摘要（自动生成）
└── memory/
    ├── state.yaml            # 人物当前状态（位置、伤势、持有物、已知信息）
    ├── foreshadow.yaml       # 伏笔表
    └── timeline.md           # 时间线
```

短故事用同一套结构，只是"章"变成"段"（每段 2000–4000 字），没有分卷。

### 人物卡格式

```markdown
---
id: shen-yan
name: 沈砚
role: 男主
gender: 男
age: 26
appearance: 清瘦，左眉有疤，常穿深色长衫
personality: [隐忍, 嘴硬心软, 记仇]
motivation: 查清十年前的灭门真相
secret: 灭门案主谋是他的养父
speech_style: 话少，爱用反问
arc: 从复仇执念到学会信任
first_appear: 1
images:
  portrait: images/shen-yan-portrait.png
  prompt: "古风男子，清瘦，左眉疤痕，深色长衫，冷峻，半身像"
tags: [主角团]
---
小传正文……
```

### 关系图

`relations.yaml` 记录有向边，**带章节区间**，可以表达"关系随剧情变化"：

```yaml
- from: shen-yan
  to: lin-wan
  type: 契约婚姻
  since: 1
  until: 18
  note: 互相利用
- from: shen-yan
  to: lin-wan
  type: 爱人
  since: 19
```

前端用 **Cytoscape.js** 渲染关系图，带一个章节滑块，拖到第 N 章就显示当时的关系。

### 人物立绘

- 人物卡固定预留 `images.portrait` 位置和 `images.prompt`（从外貌字段自动生成）。
- 生图来源（按优先级）：
  1. `agy` 自带的 `generate_image` 工具（待实测：输出格式、额度、能否在 sandbox 里落盘）；
  2. Gemini 图像模型（API Key）；
  3. Cloudflare Workers AI 的图像模型（在 Worker 里直接调，有免费额度）；
  4. 手动上传。
- 图片存 R2，人物卡里只存路径。同一个人物生成多张时保留历史，选一张设为主图。

## 4. 标签与分类（和热点数据共用一套标签体系）

**核心原则：采集到的外部书和我们自己写的书用同一套标签。** 这样"某标签最近有多热"可以直接关联到"我们哪本书用了这个标签"。

| 维度 | 示例 | 外部书 | 自己的书 |
|---|---|---|---|
| 形态 | 短故事 / 长篇 | ✓ | ✓ |
| 频道 | 女频 / 男频 / 通用 | ✓ | ✓ |
| 题材 | 古言、现言、都市、玄幻、规则怪谈、无限流 | ✓ | ✓ |
| 元素 | 重生、系统、追妻火葬场、复仇、马甲、扮猪吃虎 | ✓ | ✓ |
| 平台 | 番茄 / 七猫 / 起点 / 晋江 / 知乎盐言 | ✓ | ✓（目标平台） |
| 状态 | 构思 / 大纲 / 写作中 / 待润色 / 已发布 / 弃坑 | — | ✓ |
| 自定义 | 用户自由添加 | — | ✓ |

### 4.1 标签映射

各平台的分类名不一样（番茄叫"豪门总裁"、晋江叫"豪门世家"），所以做一层映射：

```
platform_tag(平台, 原始标签名) ──映射──▶ tag(统一标签)
```

- 新出现的平台标签先进"待映射"队列，由 LLM 给出建议映射，人工确认。
- 简介里没打标签但明显有某元素的（比如简介里写了"重生"），用 LLM 从简介里补抽元素标签，标记为"推断"，和平台原生标签区分开。

### 4.2 选题卡：每本书都要回答"为什么写这个方向"

开书时必须先生成一张**选题卡**，存在 `book.yaml` 的 `rationale` 字段，同时在 D1 里关联当时的数据快照：

```yaml
rationale:
  decided_at: 2026-10-29
  tags: [女频, 短故事, 追妻火葬场, 古言]
  evidence:                     # 自动从热点数据填入，可人工补充
    - tag: 追妻火葬场
      heat_index: 87            # 当时的标签热度指数
      trend_30d: +12%           # 近 30 天变化
      competition: 中           # 同标签在榜书数 / 热度
    - combo: [古言, 追妻火葬场]  # 标签组合热度
      heat_index: 74
  benchmarks:                   # 对标书（只存元数据和链接）
    - { platform: 番茄, title: "...", rank_peak: 3, url: "..." }
  angle: 差异点：女主不回头，写男主的火葬场全过程
  hypothesis: 在同类里做"女主彻底不原谅"的反套路，预计完读率更高
  review_after: 发布后 14 天   # 到时对比实际表现
```

发布后把实际表现（阅读、完读、收益等，从作者后台手动录入）回填，对照当时的假设，形成"选题 → 结果"的复盘记录。时间长了就能看出哪类判断准。

### 4.3 检索

- 标签存 D1 的 `tag(id, dimension, name)` + `book_tag`，外部书用 `ext_book_tag`。
- 书库页：按维度筛选、多标签组合（AND/OR）、按更新时间、字数、状态排序。
- 全文搜索：D1 的 FTS5 索引书名、简介、人物名、章节标题。
- 人物和套路也能打标签，方便在不同书之间复用人物原型。

## 4.5 调研探索与数据面板

### 4.5.1 数据源

| 来源 | 能拿到什么 | 方式 | 频率 |
|---|---|---|---|
| 番茄小说（网页版公开榜单页） | 巅峰榜、新书榜、各分类榜：排名、书名、作者、分类、简介、字数、在读人数、状态 | 抓公开榜单页（**没有官方开放 API**） | 每日 1 次 |
| 番茄作家助手 | 只有你自己作品的数据 | 手动录入或导出 | 发布后 |
| 七猫 | 大热榜、新书榜、完结榜 | 公开榜单页 | 每日 |
| 起点 | 月票榜、畅销榜、新书榜 | 公开榜单页 | 每日 |
| 晋江 | 金榜、收藏、积分 | 公开榜单页 | 每日 |
| ~~知乎盐言~~ | 短故事热榜 | **不采集**：robots.txt 对通用爬虫 `Disallow: /`（2026-10-29 核实） | — |
| 优书网 | 读者评分、书单、评论数（口碑） | 公开页面 | 每周 |
| 短剧热榜（如红果短剧） | 正在被改编的题材（IP 信号） | 公开榜单页 | 每周 |
| 现成工具 | 社区里已有番茄扫榜、多平台扫榜的 Claude/agent 技能（如 oh-story 的 story-long-scan），可参考它们的指标口径 | 参考方法论 | — |

采集规则：
- 只抓**公开的榜单和书籍详情元数据**，不抓正文；每个站点低频率、加随机间隔、遵守 robots。
- **番茄实测（2026-10-29）**：榜单页的书名、作者、简介用混淆字体渲染（不采）；排名、书 ID、在读数、状态、分类是明文。书籍详情页内嵌的 JSON（bookName、authorName、wordNumber、abstract、categoryV2 标签）是明文，每本新书抓一次详情页，本地缓存 7 天。每个分类榜单页只有前 10 名，质量检查阈值设为 8。
- **只采集页面上本来就是明文的字段。** 番茄等站点会用自定义字体混淆部分文字或数字。P0 写采集器前先逐个检查每个字段是不是明文；凡是用混淆字体渲染的字段**直接放弃，不做字体解码**（解码就是绕过技术保护措施，和第 0 节的边界冲突）。
- 质量检查加一条：字段里出现私有区 Unicode 字符（U+E000–U+F8FF）或乱码，就判定这个字段被混淆，告警并丢弃该字段。
- 每个榜单做数据质量检查：有效条目数（≥15，小平台 ≥10）、必填字段（排名、书名、作者）缺失就告警，不入分析。
- 页面结构变了导致解析失败时，告警并跳过当天，不要写入脏数据。
- 各平台指标口径不同（番茄看流量和完读、起点看订阅和月票、晋江看收藏和积分），**不跨平台直接比数字，只比排名和趋势**。

### 4.5.2 深度拆解（不用正文）

| 输入 | 能分析出什么 |
|---|---|
| 简介 | 卖点、金手指、开篇钩子类型、主角人设 |
| 目录（章节标题列表） | 节奏：多少章一个高潮、反转点位置、卷结构 |
| 在读人数、字数随时间变化 | 更新速度、留存走势 |
| 公开的读者讨论和拆书文章（见 4.5.6） | 爽点、毒点、具体套路、读者情绪，自动录入"套路库" |
| （可选）你自己的阅读笔记 | 补充，非必需 |

拆解结果存为 `pattern`（套路）并打上统一标签，和热度数据关联。

## 4.5.6 套路库的公开数据来源（不用人工写笔记）

读者和作者已经在网上写了大量讨论，这些就是现成的"拆书笔记"。由 Runner 定期收集，LLM 抽取成结构化数据。

| 来源 | 内容 | 价值 | 难度 |
|---|---|---|---|
| **LLM 自身知识** | 模型本身熟悉各题材的常见套路 | 冷启动最快：让 agy 按题材生成初始套路库，后续再用真实数据修正 | 低 |
| **oh-story-claudecode**（GitHub，MIT） | 网文写作 skill 包，含钩子、爽感、期待感方法论和拆文模块 | 直接借鉴它的套路分类体系作为种子 | 低 |
| **优书网** | 评分、短评、读者书单（书单名本身就是读者视角的分类） | 口碑、毒点、读者喜欢的原因 | 中 |
| **龙空（龙的天空）** | 推书区、网文讨论帖，作者和老读者多 | 行业视角的套路分析、扑街原因 | 中 |
| **百度贴吧** | 各书的书吧、小说吧推书帖 | 大众读者反馈、追更情绪 | 中 |
| **B 站专栏** | 拆书、写作教程类文章 | 成体系的结构分析 | 中 |
| **起点书评区 / 本章说** | 按章节的评论数和内容 | **哪一章、哪一段读者反应最强 → 定位爽点位置** | 中 |
| 知乎、小红书、抖音 | 推文和书评 | 量大，但反爬严格、条款限制多 | 高，暂不做 |

### 处理流程

```
按 ext_book（在榜书）和标签生成查询
  → 抓公开帖子和评论（低频、遵守 robots）
  → LLM 用 --json-schema 抽取：
      { 书名, 提及的套路[], 爽点[], 毒点[], 读者情绪, 引用片段[] }
      # 引用片段：每条 ≤50 字，是对单条评论的摘句；一个帖子可以有多条
      # 限长是为了只做"引用"而不是转载，也方便分享
  → 按书 / 标签聚合 → pattern 表（每个套路带"证据数""来源链接"）
  → 只存抽取结果和来源链接，不存帖子全文；去掉用户名等个人信息
```

### 套路库的产出

- **套路**：名称、定义、适用标签、常见位置（开篇 / 中段 / 高潮）、代表书、证据数。
- **爽点**：情绪类型（打脸、逆袭、甜宠、虐后反转）、触发条件、读者反馈强度。
- **毒点**：读者最反感的写法（比如"女主圣母""男主洗白太快"），写作时作为检查项。
- 写作时，节拍表生成会把选定标签对应的高证据套路和毒点清单一起放进上下文。

### 不采用的数据

- HuggingFace 上一些整本小说语料（例如 CNNovel125K）虽然标了开源许可，但内容是从小说站抓取的，许可证不能覆盖原作版权，**不使用**。
- 只含元数据的数据集（例如 Chinese_interactive_novels_3k 的标签和热度字段）可以作为历史参考。

### 4.5.3 调研任务频率（全部由 Runner 交给 agy 执行）

| 任务 | 频率 | 是否消耗 LLM 额度 | 说明 |
|---|---|---|---|
| 抓榜单（番茄；后续七猫、起点、晋江） | **每日 1 次** | 否 | 纯 HTTP，趋势要靠连续数据，不能断 |
| 计算指标（热度、趋势、竞争度） | 每日 | 否 | 纯 SQL / Python |
| 新书标签推断 + 标签映射 | 每日 | 少 | 只处理当天**新出现**的书，整批一次调用，Flash low |
| 热点简报 | **每周 2 次**（周一、周四） | 少 | 日变化不大，没必要每天写；有异常（某标签单日暴涨）时临时触发 |
| 优书网 / 龙空 / 贴吧 / B 站讨论抽取 | **每周 1 次** | 中 | 只查"本周新进榜"和"热度上升最快"的书和标签，增量抓取，30–50 条一批 |
| 起点本章说 | 每两周 1 次 | 中 | 只针对排名稳定在前列的书 |
| 简介 + 目录拆解 | 每周 1 次 | 中 | 只拆新进前 50 的书 |
| 套路库聚合 + 周报（选题建议） | 每周 1 次 | 中 | 用 Gemini Argon |
| 模型评测 | 每月或新模型出现时 | 高 | 见 2.5 |

```
每日 06:00  抓榜 → 入库 → 新书标签推断 → 算指标 → 异常检测
周一/周四   热点简报
周日        讨论抽取 → 目录拆解 → 套路库聚合 → 周报（选题建议，附证据）
```

### 4.5.4 指标

| 指标 | 定义 |
|---|---|
| 标签热度指数 | 某标签在各榜单的出现次数 × 排名权重（第 1 名权重最高），按平台归一化后加权 |
| 趋势 | 热度指数的 7 日 / 30 日变化率 |
| 竞争度 | 同标签在榜书数 ÷ 热度指数；热度高、竞争低就是机会 |
| 组合热度 | 标签两两共现的热度，找"重生 + 系统 + 都市"这类组合 |
| 新书冲榜速度 | 新书从上架到进前 50 的天数 |
| 在榜寿命 | 一本书连续在榜的天数（衡量题材的持久性） |

**判断原则：单本书上榜只是线索，多个样本反复出现的模式才算信号。**

### 4.5.5 数据面板（Web 的一个页面）

- **总览**：今日简报、上升最快的 10 个标签和组合、新上榜书。
- **标签趋势**：选标签看热度曲线（7/30/90 天），可多标签叠加对比，按平台和频道筛选。
- **机会象限**：横轴竞争度、纵轴热度，每个点是一个标签或组合。
- **榜单浏览**：某平台某榜单某天的完整排名，点进去看书的历史排名曲线。
- **我的书**：每本书的选题卡证据、当时的热度和现在的热度对比、实际表现。
- 图表用 ECharts；数据由 Worker 从 D1 聚合，预计算的日指标表 `tag_daily_metric` 保证查询快。

## 4.6 研究数据归档到 Google Drive

本机已配置 rclone，remote 名为 `gdrive:`。研究数据定期归档到一个专门的目录，方便长期保存和分享给其他人。

```
gdrive:InkForge/
├── private/                       # 只自己用
│   ├── raw/rank_snapshot/YYYY-MM.parquet   # 榜单原始快照（按月）
│   ├── raw/ext_book/…                       # 外部书元数据和指标时间序列
│   ├── raw/evidence/YYYY-WW.jsonl           # 讨论抽取结果（含引用片段和来源链接）
│   └── backup/d1-YYYYMMDD.sql               # D1 全量备份
└── shared/                        # 可以分享给其他用户
    ├── 套路库/patterns.csv + patterns.json   # 套路、爽点、毒点（带证据数，引用≤50字，带来源链接）
    ├── 标签体系/tags.csv                     # 统一标签和各平台映射
    ├── 趋势/tag_trend_YYYY-MM.csv            # 标签热度、趋势、竞争度（聚合后的指标）
    ├── 报告/weekly/YYYY-WW.md                # 周报（选题建议）
    └── README.md                             # 字段说明、更新时间、数据来源与使用限制
```

**同步方式**：Runner 每周日跑完周报后执行导出，用 `rclone copy` 增量上传；D1 每周备份一次。

**分享边界**：
| 可以分享 | 不分享 |
|---|---|
| 我们加工出来的东西：套路库、标签体系、聚合趋势指标、周报 | 榜单逐条原始快照（属于平台的数据，大量转发有条款风险） |
| 短引用（每条 ≤50 字，附来源链接） | 帖子全文、用户名、用户主页等个人信息 |

分享方式：给 `shared/` 文件夹设"知道链接的人可查看"，或者按人添加。套路库也可以同时导出成一个 Google Sheet，方便别人在线筛选。

## 5. Memory 方案

不直接上重型记忆框架。小说的"记忆"大部分是**结构化事实**（谁在哪、谁知道什么、关系怎样、伏笔收没收），用结构化文件管理最可控，向量检索只做补充。

### 5.1 四层记忆

| 层 | 内容 | 加载方式 |
|---|---|---|
| **常驻层** | premise、style、本章出场人物卡、当前关系 | 每次都带 |
| **结构化状态层** | `state.yaml`、`foreshadow.yaml`、`timeline.md` | 只带与本章出场人物、未回收伏笔相关的条目 |
| **滚动层** | 前 1–2 章正文全文 + 更早章节的摘要（越远越粗：近 10 章逐章摘要，再往前按卷汇总） | 按距离递减 |
| **检索层** | 所有章节摘要和设定片段的向量（Cloudflare Vectorize，embedding 用支持中文的 bge-m3） | 用本章章纲做查询，取 top-k 相关的前文 |

### 5.2 上下文包组装（ContextPack）

每次生成前，Runner 按 token 预算组装：

生成任务默认走**单次调用模式**（见 2.1），会话里没有历史，上下文全部来自这个包；对话式会话则还要减去已有历史。

```
预算 ≈ 模型窗口 − overhead_tokens(按模型配置) − 会话历史(单次调用为 0) − 预期输出
1. 常驻层（必选）
2. 本章章纲（必选）
3. 结构化状态中相关的条目
4. 上一章正文结尾 2000 字（保证衔接）
5. 滚动摘要
6. 检索命中的片段（按相关度填到预算用完为止）
```

### 5.3 写后更新（每章生成后自动执行）

1. 生成章节摘要 → `summaries/NNNN.md` → 写入向量库。
2. 用 `--json-schema` 抽取状态变化（人物状态、新关系、新埋伏笔、已回收伏笔）→ 生成 diff → **在前端给人确认**后合并进 `memory/`。
3. 审稿 agent 对照状态层检查冲突（人设、战力、时间线），在前端给出警告。

### 5.4 可选框架（后期再评估）

| 方案 | 特点 | 什么时候考虑 |
|---|---|---|
| Graphiti（Zep） | 时序知识图谱，天然支持"关系随时间变化" | 长篇人物多、关系复杂时，替代 `relations.yaml` + `state.yaml` |
| LightRAG / GraphRAG | 图谱 + 向量的混合检索 | 百万字以上的长篇，检索质量不够时 |
| Mem0 / Letta | 偏对话助手的记忆 | 不太适合小说，暂不考虑 |

## 6. 技术选型

| 层 | 选型 |
|---|---|
| 前端 | React + Vite + TypeScript，作为 Worker 的静态资源部署（同一个域名，Access 只需保护一个应用）；P0 编辑器用原生 textarea，关系图用自绘 SVG，长篇阶段再换 Tiptap / Cytoscape.js |
| API | Cloudflare Workers + Hono |
| 数据 | D1（元数据、索引、任务）、R2（md 和图片）、Vectorize（向量） |
| 鉴权 | Cloudflare Access 保护 Web；Runner 用 **Access Service Token**（请求头 `CF-Access-Client-Id` / `CF-Access-Client-Secret`）通过 Access，Worker 内部再校验 Runner 专用 token 并只开放 `/api/runner/*`。否则 Access 会在请求到达 Worker 前就把 Runner 拦下（返回登录页） |
| Runner | Python 3.11+；httpx；pydantic（schema）；无用户命令行，所有操作走网页 |
| 采集 | httpx + selectolax；动态页面用 Playwright；只抓公开元数据，限速、遵守 robots |
| 部署 | wrangler；Runner 用 systemd 常驻 |

## 7. 数据模型（D1）

| 表 | 关键字段 |
|---|---|
| `book` | id, slug, title, form(短故事/长篇), channel, status, premise, word_count, updated_at |
| `tag` / `book_tag` | id, dimension, name / book_id, tag_id |
| `character` | id, book_id, slug, name, role, r2_path, portrait_path, tags |
| `relation` | book_id, from_id, to_id, type, since_ch, until_ch, note |
| `outline_node` | id, book_id, parent_id, level(全书/卷/章), ord, r2_path |
| `chapter` | id, book_id, ord, title, r2_path, word_count, status, version |
| `foreshadow` | id, book_id, content, planted_ch, resolved_ch |
| `job` | id, book_id, kind, payload, status(queued/running/done/failed), progress, result, runner_id, claimed_at, lease_until, heartbeat_at, attempts, max_attempts, error, created_at |
| `idea` | id, title, logline, tags, hook, twist, ending, source(ai/pasted/variant/weekly_report), raw_text, heat_evidence_json, status, book_id, created_at |
| `rationale` | book_id, decided_at, angle, hypothesis, evidence_json, review_after, outcome_json |
| `ext_book` | id, platform, platform_book_id, title, author, channel, intro, url, first_seen |
| `ext_book_metric` | ext_book_id, date, word_count, readers, rating, status |
| `ext_book_tag` | ext_book_id, tag_id, source(原生/推断) |
| `platform_tag` | platform, raw_name, tag_id, status(已映射/待映射) |
| `rank_snapshot` | platform, list_name, date, rank, ext_book_id |
| `tag_combo` | id, combo_key(排序后的 tag_id 拼接，唯一), size |
| `tag_combo_member` | combo_id, tag_id |
| `tag_daily_metric` | subject_type(tag/combo), subject_id, date, platform, heat_index, competition, trend_7d, trend_30d |
| `research_report` | date, kind(日报/周报), r2_path |
| `pattern` | id, type(套路/爽点/毒点/结构), name, description, position, tags, evidence_count |
| `pattern_evidence` | pattern_id, ext_book_id, source(优书网/龙空/贴吧/…), url, quote, extracted_at |
| `bench_run` | id, date, case_id, task, model, output_path, duration, tokens_in, tokens_out, auto_scores_json |
| `bench_vote` | run_a, run_b, winner, voter(人/模型), rubric_json |
| `llm_call_log` | job_id, task, provider, model, tokens_in, tokens_out, latency, created_at |

章节正文、大纲、人物小传都放在 R2 的 md 里，D1 只存索引和结构化字段。

## 8. 仓库结构

```
inkforge/
├── web/              # Pages 前端（React + Vite）
├── worker/           # Workers API（Hono）+ D1 迁移 + wrangler.toml
├── runner/
│   ├── llm/          # 网关：agy 会话、openai_compat、路由、fallback
│   ├── memory/       # ContextPack 组装、写后更新、向量入库
│   ├── writer/       # 生成管线：人设 → 节拍/大纲 → 正文 → 润色 → 审稿
│   ├── crawler/      # 榜单采集、讨论采集
│   ├── bench/        # 模型评测：用例、运行、评审、报告
│   └── jobs.py       # 任务拉取与回传
├── prompts/          # prompt 模板（YAML/Markdown）
├── schemas/          # 人物卡、节拍表、状态 diff 的 JSON Schema
├── library/          # 本地书库镜像（git 管理，可单独拆仓库）
└── docs/
```

## 9. 里程碑

| 阶段 | 内容 | 验收标准 | 预估 |
|---|---|---|---|
| **P0** | **不做命令行，直接上网站。** ① Worker（含静态资源）+ D1 + R2 骨架，Cloudflare Access 登录 ② Runner：`AgySession` + 任务拉取与流式回传 ③ 网页短故事工作台：创意池（AI 推荐 / 自己粘贴 / 变体）→ 选一条开书 → 人物卡 → 节拍表 → 分段正文 → 润色，每一步可在网页上编辑后再往下 ④ 番茄榜单采集（Runner 每日 15:30 跑，写入 D1；知乎不允许爬取，已放弃） | 在网页上从一句话创意走完一篇 1–3 万字短故事，结果按段存为 R2 的 md；每日自动抓到榜单数据 | 2–3 周 |
| **P1** | 书库（标签筛选、搜索）、章节阅读和编辑完善；**数据面板第一版**（标签趋势、热点简报） | 面板能看标签热度曲线 | 2 周 |
| **P2** | 选题卡（关联热点证据）；扩展数据源（七猫、起点、晋江、优书网、短剧榜）；标签映射；机会象限；周报；**套路库：LLM 冷启动 + 优书网/龙空/贴吧/B 站讨论抽取** | 开新书时自动生成带数据证据的选题卡；套路库每个条目都有来源证据 | 2–3 周 |
| **P3** | 人物卡页面 + 关系图 + 立绘生成；Memory 四层 + 写后更新 | 连续生成 10 章，人设和情节前后一致；状态 diff 在网页上确认 | 2–3 周 |
| **P4** | 审稿 agent、去 AI 味、导出（txt/epub）、发布后表现回填与复盘 | 持续迭代 | — |

优先级：**采集要尽早开始**，历史数据需要时间积累，晚一天开始就少一天趋势数据，所以放进 P0。P0 同时产出短故事验证写作流程。P0 内部顺序：先搭 Worker/D1/R2 骨架和 Runner 任务通路，再做短故事工作台页面；采集器可以先于网页上线，数据先写进 D1。

### P0 创意池

开书的第一步不是空白输入框，而是**创意池**：AI 给一批候选创意让你挑，你也可以自己粘贴。

**创意来源**：

| 来源 | 说明 |
|---|---|
| AI 推荐 | 按你选的标签（或者"当前最热的标签组合"）一次生成 10 个候选。P0 阶段榜单数据还少，先根据标签和套路库生成；P2 有了热度数据后，每条都附带热度证据 |
| 自己粘贴 | 粘贴一句话、一段梗概，或者一段灵感笔记都行；AI 自动整理成标准格式并补上标签，原文保留 |
| 基于已有创意变体 | 对某个候选点"换个角度"，生成 3–5 个变体（换反转、换人设、换结局） |
| 周报推荐（P2 起） | 每周的选题建议自动进创意池 |

**每条创意的格式**：

```yaml
title: 替嫁三年，我递上和离书
logline: 替嫡姐冲喜嫁入侯府的庶女，在侯爷白月光回京当天递上和离书，并当众揭开当年救他的人是自己
tags: [女频, 短故事, 古言, 追妻火葬场, 替嫁]
hook: 开篇当众甩和离书
twist: 救命恩人身份互换；女主身中旧毒命不久矣
ending: 女主不回头（反套路）
source: ai | pasted | variant | weekly_report
heat_evidence: …           # P2 起自动附上
status: 候选 | 收藏 | 已开书 | 放弃
```

**网页操作**：卡片列表，可以按标签筛选；每条可以**收藏、编辑、要变体、放弃、开书**。点"开书"就带着这条创意进入下面的流程，并自动生成选题卡。放弃的创意也保留，避免重复推荐。

D1 新增表 `idea(id, title, logline, tags, hook, twist, ending, source, raw_text, heat_evidence_json, status, book_id, created_at)`。

### P0 短故事生成流程（网页上逐步操作）

```
创意池里选一条（AI 推荐的 / 自己粘贴的）+ 题材标签
  → 人物卡（主角/对手/关键配角，各含动机与反差）+ 关系
  → 情节节拍表（开篇钩子 → 冲突升级 → 反转 ×1~2 → 高潮 → 结局/爽点回收）
  → 分段生成正文（每段 2000–4000 字，携带节拍表与前文摘要）
  → 润色 / 去 AI 味
  → 人工修改 → 导出
```

## 10. 待确认

- [x] 主攻题材：先女频短故事，后男频长篇（见 0.1）
- [x] LLM 后端：主用 `agy` 常驻会话（见 2.1）
- [x] 部署：Cloudflare Pages + Workers，本机 Runner（见 1）
- [x] 标签体系：外部书与自己的书共用，选题卡关联热点证据（见 4）
- [x] 数据源：公开榜单页，不下载正文（见 4.5）
- [ ] 目标发布平台（默认番茄，核对短故事投稿规则）
- [ ] 逐个确认各平台公开榜单页的结构和 robots 规则
- [x] 调研频率：榜单每日，讨论抽取每周，简报每周 2 次（见 4.5.3）
- [x] 模型评测模块（见 2.5），试跑结果在 `docs/benchmarks/2026-10-29-pilot/`
- [ ] Google Drive 归档目录：`gdrive:InkForge/`（见 4.6），待确认后创建
- [ ] 实测 `agy` 的 `generate_image`：输出方式和额度
- [ ] 正文生成字数偏多（目标约 3000 字，实测 4000–6300 字），需要调提示词或在节拍表里收紧每段目标
- [x] Cloudflare 个人账号 + `ink.clarkpf.top`，Cloudflare Access 邮箱验证码登录（2026-10-30 上线）
- [ ] `library/` 放在主仓库还是单独的私有仓库
