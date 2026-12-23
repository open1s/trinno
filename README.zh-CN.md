# Trinno Research Assist

<p align="center">
  <strong>从一个想法，到一份专利草稿 —— 全程不离开编辑器。</strong><br>
  内置于编辑器的 AI 科研助手，覆盖专利、论文与创新方法（TRIZ）。
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=Open1s.trinno-research"><img alt="VS Code Marketplace" src="https://img.shields.io/badge/VS%20Code-Install-blue?logo=visualstudiocode"></a>
  <a href="https://open-vsx.org/extension/Open1s/trinno-research"><img alt="Open VSX" src="https://img.shields.io/open-vsx/v/Open1s/trinno-research?label=Open%20VSX"></a>
  <a href="https://github.com/open1s/trinno/actions"><img alt="CI" src="https://github.com/open1s/trinno/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="License" src="https://img.shields.io/badge/license-MIT-green">
</p>

<p align="center">
  <a href="https://github.com/open1s/trinno/blob/main/README.md">English</a> · 简体中文
</p>

---

大多数 AI 助手止步于"给你几条搜索结果"。Trinno 把整件事做完：检索**真实**的现有技术，用结构化创新方法（TRIZ）分析问题，把文献 PDF 拉进你的工作区，再**逐节**起草专利或论文 —— 全程在聊天面板里，看得见、随时可干预。

**30 秒认识 Trinno：**

- 🔍 **真实检索，拒绝幻觉** —— `/search` 并行查询 Google Patents、USPTO PatentsView、OpenAlex、Crossref、Semantic Scholar 五大库（中英文同时发起）；`/download` 竞速 12 个开放源，把真正的 PDF 落到 `06_References/`。
- 🧠 **TRIZ 内建，而非外挂** —— 经交叉校验的 39×39 矛盾矩阵、40 条发明原理、物场模型、带证明的 ARIZ-85C、理想度评分、S 曲线 + 技术成熟度（Hype Cycle）分析，每项都是一条斜杠命令。
- ✍️ **文档自己长出来** —— 智能体逐节起草专利与论文（锚点定位续写），且每条引用必须指向它真实下载过的文件，杜绝"幽灵参考文献"。
- 🔁 **研究自动跑起来** —— AutoResearch 按"提出 → 行动 → 评估 → 棘轮"循环推进假设，每次实验都有日志，失败自动回滚（jj 快照支撑的撤销）。
- 👁 **它知道你在哪** —— 每一轮对话自动注入编辑器状态、git 状态、项目指令、当前时间与当前人格；展开回答上方的提示条，即可看到注入的原文。
- 🔌 **模型随你接** —— 任何 OpenAI 兼容端点（本地中转或 NVIDIA 托管模型），外加 MCP 服务器与自定义技能。

## 什么是 TRIZ？

[TRIZ](https://en.wikipedia.org/wiki/TRIZ)（发明问题解决理论）是从数百万件专利中提炼出的系统化创新方法论。它的核心洞察是：大多数发明问题早已被解决过，而且这些解法遵循可识别的规律。Trinno 把它工程化了 —— 描述一个技术瓶颈，`/contradiction` 会把它映射到 39 个工程参数上，返回历史上真正化解过这类取舍的发明原理。

你不需要先学 TRIZ 才能用 Trinno。直接用大白话提问，方法会自动匹配：

| 你在问…… | Trinno 自动选用 |
|---|---|
| 技术瓶颈 / 发明问题 | TRIZ 矛盾分析 |
| 战略 / 竞品分析 | SWOT + PEST |
| 证据综合 | PRISMA |
| 临床 / 生物医学问题 | PICO → PRISMA |
| 新兴技术 / 市场全景 | PEST → SWOT |
| 问题还没想清楚 | 5W1H 结构化追问 |

## 快速开始

1. **安装**：[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=Open1s.trinno-research) 或 [Open VSX](https://open-vsx.org/extension/Open1s/trinno-research)（VSCodium、Theia、code-server、Gitpod 均可）。
2. **打开一个文件夹** —— Trinno 会自动识别或创建八阶段目录结构。
3. **接上模型** —— 在 `~/.bos/conf/config.toml` 写一段配置即可（命令面板 → **Open Trinno Config** 可生成模板）：

   ```toml
   [global_model]
   model = "nvidia/minimaxai/minimax-m3.1-flash"  # nvidia/ 是提供方前缀
   base_url = "http://127.0.0.1:11436/v1"         # 任何 OpenAI 兼容端点
   api_key = "..."                                # 存入 secrets
   ```

4. **打开面板** —— 活动栏的 Research Assistant 图标，或 `Cmd+Shift+C`。
5. **从 `/init` 开始** —— 先初始化项目，然后直接聊天。

### 头十分钟可以这样过

```text
你: /init 燃料电池双极板
     → 八阶段目录 + AGENTS.md 就绪

你: /search 金属双极板成形工艺
     → 五大库并行检索（中英双语）→ 01_Discover/

你: /contradiction 成形精度 vs 制造成本
     → 矛盾矩阵 → 原理 10、35、19 …… 附推理过程

你: /s-curve 金属双极板 成形性能 TRL 4
     → S 曲线 + Hype Cycle SVG 存入 02_TRL/

你: /download 10.1016/j.jpowsour.2023.233666
     → 12 源竞速下载 PDF → 06_References/

你: 起草一份带梯度孔道双极板的专利
     → 智能体逐节写出 07_Patent/patent.md，
       只引用它真实下载过的文件
```

这就是完整闭环：**发现 → 分析 → 评估 → 引证 → 起草。**

## 作为 VS Code 智能体使用 Trinno

Trinno 不只是一个侧边栏面板。同一个 worker、同一套工具、技能、斜杠命令与安全规则，
可以从三个入口驱动它。

| 入口 | 怎么打开 | 适合场景 |
|---|---|---|
| 侧边栏面板 | 活动栏图标，`Cmd/Ctrl+Shift+C` | 完整 webview：SVG 图表、审批卡片、`@文件` 引用、会话管理 |
| 聊天 / 智能体选择器 | 聊天中输入 `@trinno <问题>` | 不离开编辑器就问一句 |
| Agents 窗口 | 只需一次：`Trinno: Agent Host: Add Trinno to the Agents Window`；之后重开 Agents 窗口选中 Trinno | 可与编辑器并排的多会话智能体工作 |

### Agents 窗口为什么需要多点一次

Agents 窗口是一套独立的 workbench，有自己的扩展宿主；在 VS Code 1.149 中该宿主
**只加载内置扩展** —— 从 VSIX 安装的扩展在那儿永远不会激活，也就无法自我注册。它真正读取的，
是一份「可经其自有协议（AHP）连通的智能体」清单。所以 Trinno 做两件事：

1. 在 `127.0.0.1:8737` 上扮演 AHP agent host（带令牌校验、仅监听回环地址）；
2. 把自己写进用户 `settings.json` 的 `chat.remoteAgentHosts` —— 与 **Add Remote Agent Host…**
   写入的是同一个列表。上面那条命令做的就是这件事，动文件前会先确认。

窗口启动时会连上该地址，Trinno 便作为一个智能体出现。想手动：`Agent Host: Show Address & Clients`
会复制 `ws://127.0.0.1:8737?tkn=…`，粘进 **Add Remote Agent Host…** 即可。若你的 VS Code
允许 proposed API（`--enable-proposed-api open1s.trinno-research`），Trinno 会自行注册，无需任何额外操作。

注册只需一次、不是每个会话一次：条目会持久保存，宿主随扩展一起启动。

- **一线程一上下文。** 一个聊天线程对应一个 worker 会话（会话 id 由该线程首条消息派生），
  后续追问延续同一段对话，不同线程互不干扰。
- **工具与斜杠命令一致。** `/search`、`/ariz`、`/patent`、`/download`、`/goal`、`/auto`
  …… 行为与面板完全一致；智能体直接改你工作区里的文件，而不是把代码贴回聊天里。
- **审批不会丢。** 侧边栏不在屏幕上时，需要授权的工具会弹出 Approve / Reject 模态框。
- **推理收拢、不刷屏。** 思考过程折叠成回答上方的一块；工具调用与结果以进度行呈现；
  token 用量在结尾统一给一行。
- **随时可停。** 聊天自带的停止按钮或 `Esc` 会中断当前回合。
- **模型**取自 `~/.bos/conf/config.toml` 的 `[global_model]`；状态栏的模型切换是面板的功能。

面板仍是更丰富的入口（渲染 S 曲线 SVG、内联审批卡片、会话列表）；当你已经在聊天面板里时，
智能体窗口是更顺手的那一个。

## 八阶段工作流

```
01_Discover → 02_TRL → 03_Analyze → 04_Synthesize → 05_Deliver → 06_References → 07_Patent → 08_AutoResearch
```

| 阶段 | 你做什么 | 产出 |
|---|---|---|
| **01_Discover** | 检索专利、论文、技术方案 | `patents.md`、`papers.md` |
| **02_TRL** | 评估技术成熟度，S 曲线叠加 Hype Cycle | `s_curve.svg`、`trl_assessment.md` |
| **03_Analyze** | 识别矛盾与理想度差距 | `contradictions.md`、`su_field_analysis.md` |
| **04_Synthesize** | 应用 40 条发明原理 | `solutions.md`、`roadmap.md` |
| **05_Deliver** | 撰写研究论文 | `paper.md` |
| **06_References** | 下载并整理参考文献 | PDF、`library.md`、`catalog.md` |
| **07_Patent** | 逐节起草专利 | `patent.md` |
| **08_AutoResearch** | 自主迭代研究 | `scope.md`、`eval.md`、`experiments/log_N.md` |

---

## 核心能力

### 🔍 科研检索

- **一条命令，五个数据库** —— Google Patents、USPTO PatentsView、OpenAlex、Crossref、Semantic Scholar 并行查询，结果合并去重。
- **默认双语** —— 每个查询同时以英文和中文发出，中文期刊与中美专利同轮呈现。
- **12 源竞速下载** —— `/download` 接受 DOI、arXiv ID、PMID 或 URL，竞速 arXiv、Unpaywall、Europe PMC、bioRxiv、Zenodo、PubScholar（公益学术平台）、Sci-Hub 镜像、出版社直连等 12 个源；第一个真实文件胜出，落入 `06_References/`。
- **活目录** —— `06_References/catalog.md` 随下载自动更新，成为你文献库的总目录。

### 🧠 TRIZ 分析工具箱

| 工具 | 给你什么 |
|---|---|
| `/contradiction` | 39×39 矛盾矩阵（交叉校验重建，623 个有效单元），返回 Altshuller 权威推荐 |
| `/principles` | 40 条发明原理，可检索，附经典案例 |
| `/su-field` | 物场模型分析，处理有害 / 不足作用 |
| `/ariz` | 完整 ARIZ-85C 流程：问题 → 矛盾 → 物场 → 物理矛盾 → 求解计划，并以证明证书收尾 |
| `/ideality` | 按收益 / 成本 / 危害为候选方案打分 |
| `/s-curve` | 技术成熟度阶段判定、TRL 评估，以及叠加 Gartner Hype Cycle 的 SVG 图表 |

这些工具背后是纯函数式的确定性引擎（经过测试的 TypeScript）—— 大模型负责讲解引擎的结论，而不是凭空编造。

**带证明的 ARIZ。** ARIZ 结论不是「读起来合理」就算数：一个纯函数检查器会重读整份分析，逐条兑现十项证明义务 —— 8 个阶段按顺序全部走完、技术矛盾写成两个 1–39 的不同参数、每条引用的原理都能追溯到真实的矩阵单元（或问题陈述确实支持的关键词匹配）、IFR 与物理矛盾都写到理想形式、四个分离原理齐备、物场类型与给出的组件一致、理想度规则成立、并给出带可度量验收测试的首次实验。每条义务的状态是 `proved`（已证）、`unproved`（分析者仍需补齐的输入）或 `refuted`（违反规则），总判定取三者中最差的一个。`/ariz` 会打印这份证明，`triz_ariz` 在返回值里带 `proof` 字段；AI 叙述一旦引用了未获认证的参数或原理，就会被丢弃而不是展示出来。详见 [docs/ariz.md](docs/ariz.md)。

### ✍️ 论文与专利写作

- **增量起草** —— 模型逐节写作、锚点续写，长文档不会撑爆上下文（每篇文档最多 20 轮自动写作，随时可中止）。
- **内容有据** —— 写作工具会调用 TRIZ 引擎与检索结果，论断可回溯到数据。
- **引用强约束** —— 每条引用必须对应 `06_References/` 里真实存在的文件。

### 🔁 AutoResearch 自动研究循环

给 `/auto <假设>` 一个目标，它就按 Karpathy 式循环跑起来：

1. **提出** —— 面向假设提出一项改动
2. **行动** —— 修改代码 / 文件
3. **评估** —— 对照 `08_AutoResearch/eval.md` 中锁定的指标
4. **棘轮** —— 改进保留、退化回滚（jj 每轮迭代都做快照）

每轮迭代写入 `08_AutoResearch/experiments/log_N.md`，含前后指标与结论。`/auto pause|resume|status|log` 让你随时掌控。

### 👁 上下文感知对话

每轮对话都会自动注入一个机器生成的 `<auto_context>` 块，模型一上来就知道"你在哪"，不用浪费工具调用去打探：

```
<auto_context>
## Current Time           # UTC、本地时间 + 时区、星期 —— 模型唯一的时钟
## Runtime                # 人格 + 简介、模型、端点来源、会话、沙箱、MCP 服务器
## Editor & Notebook      # 焦点文件、语言、光标、选区、打开的文件、notebook 单元
## Project Instructions   # AGENTS.md、CLAUDE.md、.instructions.md、.agent.md、CONTEXT.md
## Repository State       # git 分支、变更路径、最近 5 次提交
## Workspace Layout       # 两级目录清单，跳过 vendored 目录
</auto_context>
```

- **每轮重建，而非每会话一次** —— 切换了文件，下一轮模型就已经知道。
- **有预算** —— 默认 6000 字符、按节分配份额，超大的 `AGENTS.md` 不会挤掉 git 状态。
- **看得见** —— 每条回答上方有一条折叠提示（分节 + 字符数），展开即注入原文；`/context` 随时打印同一块内容。
- **可开关** —— `[context] auto_inject = false` 整体关闭；`auto_inject_time` / `auto_inject_runtime` 单独关闭某一节。

在此之上：`@<path>` 引用文件（带自动补全）、直接往输入框粘贴截图（每条消息最多 4 张，需视觉模型）、多会话历史持久化管理。

### 🤝 子智能体编排

主智能体可以把有边界的只读研究任务派给后台子智能体并行执行，完成后以结构化通知回报：

| 工具 | 用途 |
|---|---|
| `spawn_agent` | 以指定技能 + 目标启动子智能体，返回 `jobId` |
| `list_agents` | 列出子智能体及其状态 |
| `get_agent_result` | 取回子智能体的输出、错误与耗时 |
| `stop_subagent` | 取消仍在运行的子智能体 |

子智能体**天生只读**（写类工具在它看到之前就被过滤），自动加载 `~/.bos/skills/<name>/SKILL.md` 技能，遇到限流自动重试。

### 项目范围技能（Project-scope）

内置的 `project-scope` 技能教会智能体在修改代码前发现并遵守项目约定。它会读取工作区根目录下的 `MODEL.md`、`AGENTS.md`、`CLAUDE.md`、`.cursorrules` 等约定文件，并将其中的规则应用于后续操作。完整规范见 [docs/agents/project-scope.md](docs/agents/project-scope.md)。

### 🛟 安全网

- **`/undo`** —— 每次 AI 提示都是一份 jj 快照；撤销可连续多次，重启后依然有效。
- **沙箱模式** —— `/sandbox` 查看或切换。
- **`/compact`** —— 会话过长时压缩旧消息；**`/recover`** 在撞上 token 上限后裁剪陈旧消息与超大工具结果。
- **契约化提示词** —— 每条提示词都声明其执行机制（工具 schema、注入不变量、输出运行时校验、漂移测试），并有测试守护。见 [docs/prompts.md](docs/prompts.md)。

## 命令速查

| 命令 | 作用 | 别名 |
|---|---|---|
| `/init [名称] [目标]` | 初始化八阶段工作区（目录 + README + AGENTS.md） | `/setup`、`/new` |
| `/search [patents\|papers\|tech\|all] <查询> [limit N]` | 检索专利、论文与技术方案 | `/s`、`/find` |
| `/contradiction <改善参数> vs <恶化参数>` | TRIZ 矛盾矩阵分析 | `/c`、`/contra` |
| `/principles [search <关键词>\|list\|<编号>]` | 浏览 / 检索 40 条发明原理 | `/p`、`/princ` |
| `/su-field <物质1> <物质2> <场> [harmful\|insufficient]` | 物场模型分析 | `/sf`、`/sufield` |
| `/ariz [<改善> vs <恶化>:] <问题描述>` | 运行 ARIZ-85C 发明问题求解算法并打印证明义务 | `/az` |
| `/ideality benefits: … costs: … harms: …` | 评估系统理想度 | `/i`、`/ideal` |
| `/s-curve <技术> <指标> [TRL n]` | 成熟度分析，S 曲线 + Hype Cycle SVG | `/sc`、`/scurve` |
| `/download <DOI\|arXiv\|PMID\|URL>` | 12 源竞速下载 PDF → `06_References/` | `/d`、`/dl`、`/get` |
| `/goal <文本>\|edit\|status\|pause\|resume\|log\|clear` | 持久研究目标，每轮自动注入 | `/g` |
| `/auto <假设>\|status\|pause\|resume\|log\|clear` | AutoResearch 迭代循环 | `/a`、`/autoresearch` |
| `/undo` | 撤销上一次 AI 提示（jj 支撑，可连续） | `/u` |
| `/ping` | 探测模型 token 上限 | — |
| `/sandbox` | 查看沙箱配置与状态 | `/sb` |
| `/context` | 查看上一轮实际注入的 `<auto_context>` 原文 | `/ctx` |
| `/compact` *（面板命令）* | 会话过长时压缩旧消息 | — |
| `/recover [keep N]` *（面板命令）* | 从 token 上限错误中恢复 | — |

> 斜杠命令由 Trinno 直接分发；`patent a …`、`write me a paper …` 这类自然语句则由主智能体结合上下文自由理解。

### 快捷操作

| 操作 | 方式 |
|---|---|
| 引用文件 | 输入 `@<路径>`，带自动补全 |
| 切换模型 | 点击状态栏的模型按钮 |
| 管理会话 | 点击状态栏会话名，`Ctrl+N` 新建，`Ctrl+Z` 删除 |
| 粘贴图片 | 在聊天输入框 `Ctrl/Cmd+V` |
| 撤销插入 | `Cmd+Shift+Z` |
| 中断生成 | `Esc` 或 ■ 按钮 |

---

## 配置

Trinno 的状态保存在 `~/.bos/` 下：

```
~/.bos/
├── skills/          # 用户安装的技能（每个子目录一个 SKILL.md）
└── conf/
    ├── config.toml  # 核心配置：模型、agent、代理、上下文、沙箱
    └── app.toml     # Trinno 专属的 MCP 服务器
```

每个项目还有自己的工作区状态：`<workspace>/.bos/`（会话记录、检索缓存与运行日志）。Trinno 首次写入该目录时会同时生成 `<workspace>/.bos/.gitignore`，内容只有一行 `*`，所以受 git 管理的项目不会把这些状态当成未跟踪文件；你自己的 `.gitignore` 不会被创建或改写。

项目根目录下的 `.skills/` 文件夹用于存放项目级技能（每个子目录一个 `SKILL.md`），`find_skill` 会自动搜索该目录。

### 模型（`~/.bos/conf/config.toml`）

```toml
[global_model]
model = "nvidia/minimaxai/minimax-m3.1-flash"
base_url = "http://127.0.0.1:11436/v1"
api_key = "<存入 secrets>"

# 更多提供方 —— 在状态栏模型按钮间切换
[llm.minimax]
model = "nvidia/minimaxai/minimax-m2.7"
base_url = "https://integrate.api.nvidia.com/v1"
api_key = "<存入 secrets>"

[llm.glm]
model = "nvidia/z-ai/glm-5.2"
base_url = "http://127.0.0.1:11436/v1"
api_key = "<存入 secrets>"

[llm.deepseek]
model = "nvidia/deepseek-ai/deepseek-v4-pro"
base_url = "http://127.0.0.1:11436/v1"
api_key = "<存入 secrets>"

[agent]
max_iterations = 100          # 单轮运行可用的 ReAct 步数
tool_output_cap = 16000       # 单个工具结果可进入上下文的字符上限
context_budget = 0            # 发送侧历史上限（token）；0 表示关闭
# max_output_tokens = 16384   # 单次响应的输出 token 上限
# max_retries = 2             # 瞬时故障后首次重试之外的重试次数（0–10）
timeout_seconds = 30

# 主模型调用失败时按顺序尝试的备用端点。
# 每个块需要 base_url + model；api_key 可选。
# [[agent.fallback]]
# base_url = "http://127.0.0.1:11436/v1"
# model = "nvidia/deepseek-ai/deepseek-v4-pro"
# api_key = "REPLACE_ME_WITH_YOUR_API_KEY"

[context]
auto_inject = true            # <auto_context> 块的总开关
auto_inject_time = true       # 当前日期时间 + 时区
auto_inject_runtime = true    # 人格、模型、会话、平台
auto_inject_budget = 6000     # 注入块的总字符预算

[proxy]
http_proxy = "http://127.0.0.1:9981"
https_proxy = "http://127.0.0.1:9981"

[logging]
level = "trace"
console = false

[sandbox]
enabled = false
```

### 远程技能（`~/.bos/conf/config.toml`）

Trinno 可以从远程 git 仓库发现并加载技能：

```toml
[[skills_registry.skills]]
name = "Awesome-Journal-Scholar-Skills"
description = "选题、核心进展识别、策略规划、图表规范、复现与数据可用性准备、投稿与返修"
repo = "https://gitee.com/open1s/Awesome-Journal-Skills.git"
ref = "main"

[[skills_registry.skills]]
name = "scientific-agent-skills"
description = "Accelerate Your Research"
repo = "https://gitee.com/open1s/scientific-agent-skills.git"
ref = "main"
```

需要镜像或多源聚合时，使用 `repos` 数组：

```toml
[[skills_registry.skills]]
name = "multi-source-skills"
repos = [
  "https://github.com/mirror/skills.git",
  "https://gitee.com/mirror/skills.git",
]
description = "聚合多个镜像的技能"
ref = "main"
```

### MCP 服务器（`~/.bos/conf/app.toml`）

```toml
[[mcp.servers]]
name = "devel"
type = "stdio"
command = "npx"
args = ["-y", "chrome-devtools-mcp@latest", "--slim", "--headless"]

# http 类型用 url 代替 command/args
# [[mcp.servers]]
# name = "hello"
# type = "http"
# url = "http://127.0.0.1:8000/mcp"
```

MCP 状态显示在底部状态栏；已连接服务器的工具会以普通函数调用的形式提供给模型。VS Code 的 `chat.mcp.servers` 优先于本文件。

---

## 常见问题

**所有功能都需要 API key 吗？**
只有模型需要。检索与下载源都是免 key 的开放 API；可选配置 Serper key 以启用额外的专利源。

**支持哪些模型？**
任何 OpenAI 兼容端点 —— 本地中转（vLLM、Ollama 类）或经 `nvidia/` 前缀接入的 NVIDIA 托管模型。用 `/ping` 探测模型的上下文窗口与输出上限；视觉功能需要视觉模型。

**需要先学 TRIZ 吗？**
不需要。斜杠命令封装了方法论；大白话提问也会自动匹配正确方法（见上表）。

**文件都存在哪？**
全部在你的工作区里：检索结果在 `01_Discover/`，图表在 `02_TRL/`，PDF 在 `06_References/`，草稿在 `05_Deliver/` 与 `07_Patent/`。聊天历史与配置在 `~/.bos/` 下。

**我的代码会被发到哪里？**
只发往你自己配置的模型端点。`<auto_context>` 块只携带端点来源，绝不含密钥或查询串；沙箱模式管控 shell 执行。

## 开发

```bash
npm ci                      # 安装依赖（用 npm；注意 lockfile 共存）
npm run compile             # 构建到 dist/
npm run watch               # 增量构建（tsc -watch）
npm run lint                # eslint src/chat/*.ts
npm run test:pipeline       # 快速管线测试（无 VS Code、无 LLM）
npm run test:tools          # 工具契约 + ARIZ + 取消/后台 + 提示词漂移 + 自动上下文 + 智能体流 + AHP 测试（218 项，无 VS Code）
npm run test:agent-notify   # 子智能体通知管线单元测试
npm run test:undo           # 撤销端到端验证（启动 worker + 真实 jj 仓库）
npm run test:token          # 每条消息 token 成本线性度（真实 API 调用）
npm run test                # 全量测试（经 @vscode/test-electron 启动 VS Code）
npm run cold-start          # 冷启动探针，验证 worker 可启动
```

> **注意：** 尽管 `package.json` 声明了 `packageManager: yarn@4.13.0`，项目惯例使用 **npm** 执行编译、lint 与测试。三个 lockfile 共存（`bun.lock`、`package-lock.json`、`yarn.lock`）；除非构建流水线另有选择，请用 npm。

### 项目结构

```
src/
  extension.ts       # 入口：面板 + VS Code 智能体注册
  chat/              # 侧边栏面板、webview、agent 进程、会话存储
    participant.ts   # VS Code 聊天智能体（Agents 窗口 / @trinno）
    agent_stream.ts  # worker token → 聊天片段的映射（纯函数，已测试）
  papers/            # 论文下载器（12 源并发竞速）
  bos/               # BOS 框架：斜杠命令、TRIZ 领域、AI 基础设施
    worker.ts         # agent 进程（JSON-over-stdio）
    main.ts           # BOS 根组合
    slash-commands/   # /init、/search、/contradiction、/auto、/goal …
    domain/           # 纯逻辑：矛盾、S 曲线、原理、物场
    application/      # 用例：analyze_contradiction、evaluate_ideality
    prompts/          # 全部 LLM 提示词 + 遵循度注册表（见 docs/prompts.md）
    infrastructure/   # AI 工具、配置、持久化、检索、子智能体
      http/           # TRIZ / 论文 / 编码 / 子智能体 / 远程技能 / 网络搜索工具路由
      config/         # DI 组装、工具权限钩子、模型配置
      ai/             # agent 工厂、流式封装
      subagent-manager.ts  # 子智能体 spawn / list / get_result / stop
  test/suite/        # Mocha + @vscode/test-electron 单元与端到端测试
```

## 文档

- [USER_GUIDE.md](USER_GUIDE.md) —— 完整使用手册，含全部 `[context]` 配置键
- [docs/prompts.md](docs/prompts.md) —— 提示词系统与遵循度分层
- [docs/ariz.md](docs/ariz.md) —— ARIZ-85C 引擎
- [docs/persona.md](docs/persona.md) —— 人格系统
- [docs/ahp-minimal-server.md](docs/ahp-minimal-server.md) —— Agents 窗口所需的 AHP 协议面，以及服务端如何被列入清单
- [docs/agents/project-scope.md](docs/agents/project-scope.md) —— 项目范围技能：如何发现并遵守项目约定
- [CHANGELOG.md](CHANGELOG.md) —— 版本说明

## 许可证

MIT © Open1s
