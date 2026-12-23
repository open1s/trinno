# Trinno Research Assist

<p align="center">
  <strong>From idea to patent draft — without leaving your editor.</strong><br>
  An AI research copilot for patents, papers and innovation, powered by TRIZ.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=Open1s.trinno-research"><img alt="VS Code Marketplace" src="https://img.shields.io/badge/VS%20Code-Install-blue?logo=visualstudiocode"></a>
  <a href="https://open-vsx.org/extension/Open1s/trinno-research"><img alt="Open VSX" src="https://img.shields.io/open-vsx/v/Open1s/trinno-research?label=Open%20VSX"></a>
  <a href="https://github.com/open1s/trinno/actions"><img alt="CI" src="https://github.com/open1s/trinno/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="License" src="https://img.shields.io/badge/license-MIT-green">
</p>

<p align="center">
  English · <a href="https://github.com/open1s/trinno/blob/main/README.zh-CN.md">简体中文</a>
</p>

---

Most AI assistants stop at "here are some search results." Trinno carries the work through: it searches **real** prior art, analyses the problem with structured innovation methods (TRIZ), pulls the PDFs into your workspace, and drafts the patent or paper **section by section** — while you watch and steer from a chat panel.

**Trinno in 30 seconds:**

- 🔍 **Real prior art, not hallucinations** — `/search` queries Google Patents, USPTO PatentsView, OpenAlex, Crossref and Semantic Scholar in parallel (English + Chinese at once); `/download` races 12 open sources to land the actual PDF in `06_References/`.
- 🧠 **TRIZ built in, not bolted on** — a verified 39×39 contradiction matrix, the 40 inventive principles, Su-Field models, proof-carrying ARIZ-85C, ideality scoring, and S-curve + Hype Cycle analysis. Each is one slash command away.
- ✍️ **Documents that write themselves** — the agent drafts patents and papers incrementally, one anchored section at a time, and every citation must point to a file it actually downloaded. No phantom references.
- 🔁 **Research that runs itself** — AutoResearch loops *propose → act → evaluate → ratchet* on your hypothesis, logs every experiment, and reverts failures with jj-backed undo.
- 👁 **It knows where you are** — every turn is auto-injected with your editor state, git status, project instructions, the current time and the active persona. Expand the tip above any answer to see exactly what was sent.
- 🔌 **Bring your own model** — any OpenAI-compatible endpoint (a local relay or NVIDIA-hosted models), plus MCP servers and custom skills.

## What is TRIZ?

[TRIZ](https://en.wikipedia.org/wiki/TRIZ) is a systematic innovation methodology distilled from millions of patents. Its core insight: most inventive problems have been solved before, and those solutions follow recognizable patterns. Trinno operationalizes it — describe a bottleneck and `/contradiction` maps it onto the 39 engineering parameters, then returns the inventive principles that historically resolved that trade-off.

You don't need to know TRIZ to use Trinno. Ask plain questions and the right method is matched automatically:

| You ask about… | Trinno reaches for |
|---|---|
| A technical bottleneck / inventive problem | TRIZ contradiction analysis |
| Strategy / competitor analysis | SWOT + PEST |
| Evidence synthesis | PRISMA |
| Clinical / biomedical questions | PICO → PRISMA |
| An emerging tech / market landscape | PEST → SWOT |
| Something still undefined | 5W1H structured inquiry |

## Quick Start

1. **Install** from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=Open1s.trinno-research) or [Open VSX](https://open-vsx.org/extension/Open1s/trinno-research) (VSCodium, Theia, code-server, Gitpod).
2. **Open a workspace folder** — Trinno detects or creates the 8-phase directory structure.
3. **Point it at a model** — one block in `~/.bos/conf/config.toml` (command palette → **Open Trinno Config** scaffolds the file):

   ```toml
   [global_model]
   model = "nvidia/minimaxai/minimax-m3.1-flash"  # nvidia/ is the provider prefix
   base_url = "http://127.0.0.1:11436/v1"         # any OpenAI-compatible endpoint
   api_key = "..."                                # stored in secrets
   ```

4. **Open the panel** — the Research Assistant icon in the activity bar, or `Cmd+Shift+C`.
5. **Start with `/init`** — scaffolds your project, then just chat.

### Your first ten minutes

```text
you: /init fuel-cell bipolar plate
     → 8 phase folders + AGENTS.md scaffolded

you: /search metallic bipolar plate forming process
     → patents + papers from 5 databases, EN+ZH in parallel → 01_Discover/

you: /contradiction forming accuracy vs manufacturing cost
     → contradiction matrix → principles 10, 35, 19 … with reasoning

you: /s-curve metallic bipolar plates formability TRL 4
     → S-curve + Hype Cycle SVG saved to 02_TRL/

you: /download 10.1016/j.jpowsour.2023.233666
     → PDF raced from 12 sources into 06_References/

you: patent a bipolar plate with gradient pore channels
     → the agent drafts 07_Patent/patent.md section by section,
       citing only the files it actually downloaded
```

That is the whole loop: **discover → analyse → assess → reference → draft.**

## Trinno as a VS Code Agent

Trinno is not only a sidebar panel. It runs the same agent behind three
surfaces, with the same worker, tools, skills, slash commands and safety rules.

| Surface | How to start | Best for |
|---|---|---|
| Sidebar panel | Activity bar icon, `Cmd/Ctrl+Shift+C` | Full webview: SVG charts, approval cards, `@file` references, session management |
| Chat / agent picker | `@trinno <question>` in the chat pane | Asking Trinno something without leaving the editor |
| Agents window | Once: accept **Install login service** when Trinno asks (or run `Trinno: Agent Host: Install Login Service`), then reopen the Agents window and pick Trinno | Tabbed multi-session agent work beside your editor |

### Why the Agents window needs one extra click

The Agents window is a separate workbench with its own extension host, and in
VS Code 1.149 that host loads **only built-in extensions** — an extension you
install from a VSIX never activates there, so it cannot register itself. What
the window does read is a list of agents reachable over its own protocol (AHP).
So Trinno:

1. listens on `127.0.0.1:8737` as an AHP agent host (token-protected, loopback
   only), and
2. adds itself to `chat.remoteAgentHosts` in your user `settings.json`, the same
   list **Add Remote Agent Host…** writes — which is what the command above
   does, with a confirmation before it touches the file.

The window dials that address on start and Trinno shows up as an agent. If you
prefer the manual route: `Agent Host: Show Address & Clients` copies
`ws://127.0.0.1:8737?tkn=…`, and you paste it into **Add Remote Agent Host…**.
Running a VS Code build that allows the proposed API
(`--enable-proposed-api open1s.trinno-research`) Trinno registers itself instead
and there is nothing to add at all.

**The host has to outlive the editor window.** An address served from inside the
extension host stops answering the moment the last Trinno window closes, and the
Agents window then lists a host it cannot dial. So Trinno asks once, on first
activation, to install a **login service** — a launchd agent on macOS, a systemd
user unit on Linux — that runs `~/.bos/agent-host/standalone.js` in the
background, repointed at the running extension version on every activation.

Remove it any time with `Trinno: Agent Host: Uninstall Login Service`. While the
service is installed it owns the address, and a window does not bind a second
port or rewrite the entry.

- **One thread, one context.** A chat thread keeps a single worker session (the
  id is derived from the thread's first message), so follow-up turns continue the
  same conversation and separate threads stay independent.
- **Same tools and slash commands.** `/search`, `/ariz`, `/patent`, `/download`,
  `/goal`, `/auto` … all behave as they do in the panel; the agent edits files in
  your workspace rather than pasting code into chat.
- **Approvals still arrive.** A tool that needs permission shows a modal
  Approve / Reject dialog when the sidebar is not on screen.
- **Think out loud, quietly.** Reasoning is collapsed into one block above the
  answer; tool calls and results appear as progress lines; token usage is one
  footer at the end.
- **Stop works.** The chat's stop button or `Esc` cancels the running turn.
- **Model** comes from `[global_model]` in `~/.bos/conf/config.toml` — the
  status-bar model switcher is a panel feature.

The panel remains the richer surface (rendered S-curve SVGs, inline approval
cards, session list); the agent window is the convenient one when you are
already in the chat pane.

## The 8-Phase Workflow

```
01_Discover → 02_TRL → 03_Analyze → 04_Synthesize → 05_Deliver → 06_References → 07_Patent → 08_AutoResearch
```

| Phase | What you do | Output |
|---|---|---|
| **01_Discover** | Search patents, papers, technical solutions | `patents.md`, `papers.md` |
| **02_TRL** | Assess technology maturity & S-curve with Hype Cycle overlay | `s_curve.svg`, `trl_assessment.md` |
| **03_Analyze** | Identify contradictions & ideality gaps | `contradictions.md`, `su_field_analysis.md` |
| **04_Synthesize** | Apply 40 TRIZ inventive principles | `solutions.md`, `roadmap.md` |
| **05_Deliver** | Write research paper | `paper.md` |
| **06_References** | Download & organize references | PDFs, `library.md`, `catalog.md` |
| **07_Patent** | Incrementally draft patent | `patent.md` |
| **08_AutoResearch** | Autonomous iterative research | `scope.md`, `eval.md`, `experiments/log_N.md` |

---

## What's Inside

### 🔍 Research Search

- **Five live databases, one command** — Google Patents, USPTO PatentsView, OpenAlex, Crossref and Semantic Scholar are queried in parallel; results are merged and deduplicated.
- **Bilingual by default** — every query fans out in English and Chinese, so Chinese journals and CN/US patents surface in the same pass.
- **12-source PDF racing** — `/download` accepts a DOI, arXiv ID, PMID or URL and races arXiv, Unpaywall, Europe PMC, bioRxiv, Zenodo, PubScholar, Sci-Hub mirrors, publisher endpoints and more; the first real file wins and lands in `06_References/`.
- **Living bibliography** — `06_References/catalog.md` is kept up to date as a table of contents for everything you have collected.

### 🧠 TRIZ Analysis Toolkit

| Tool | What it gives you |
|---|---|
| `/contradiction` | 39×39 contradiction matrix (rebuilt from cross-verified sources, 623 populated cells) with the canonical Altshuller recommendations |
| `/principles` | The 40 inventive principles, searchable, with canonical examples |
| `/su-field` | Substance-Field modelling for harmful / insufficient interactions |
| `/ariz` | The full ARIZ-85C algorithm: problem → contradictions → Su-Field → physical contradiction → solution plan, closed by a proof certificate |
| `/ideality` | Benefit / cost / harm scoring of candidate solutions |
| `/s-curve` | Technology maturity stage, TRL assessment, and an SVG chart with a Gartner Hype Cycle overlay |

The deterministic engines behind these tools are pure, tested TypeScript — the LLM narrates their findings, it does not invent them.

**Proof-carrying ARIZ.** An ARIZ pass is not trusted because it reads well. A pure checker re-reads the finished analysis and discharges ten obligations — all 8 stages walked in order, a technical contradiction stated as two distinct parameters in 1-39, every cited principle traceable to the real matrix cell (or to a keyword match the problem statement supports), the IFR and the physical contradiction in their ideal form, the four separation principles, a Su-Field class consistent with the components supplied, the ideality rule, and a first experiment with a measurable acceptance test. Each obligation is `proved`, `unproved` (an input the analyst still owes) or `refuted`, and the verdict is the worst of the three. `/ariz` prints the certificate, `triz_ariz` returns it as `proof`, and an AI narrative that cites a parameter or principle outside the certified set is discarded instead of shown. See [docs/ariz.md](docs/ariz.md).

### ✍️ Paper & Patent Writing

- **Incremental drafting** — the model writes section by section with marker anchoring, so long documents never blow the context window (up to 20 auto-write turns per document, abortable at any time).
- **Grounded content** — drafting tools call the TRIZ engines and search results, so claims trace back to data.
- **Reference enforcement** — every citation must correspond to a real file in `06_References/`.

### 🔁 AutoResearch Loop

Give `/auto <hypothesis>` a goal and it runs the Karpathy-style loop:

1. **Propose** a change toward the hypothesis
2. **Act** — modify code/files
3. **Evaluate** against the locked metric in `08_AutoResearch/eval.md`
4. **Ratchet** — keep improvements, revert regressions (jj snapshots every iteration)

Every iteration is logged to `08_AutoResearch/experiments/log_N.md` with before/after metrics and a verdict. `/auto pause|resume|status|log` keeps you in control.

### 👁 Context-Aware Chat

Every chat turn is prefixed with a machine-generated `<auto_context>` block, so the model starts out knowing where you are instead of spending tool calls finding out:

```
<auto_context>
## Current Time           # UTC, local time + timezone, weekday — the model's only clock
## Runtime                # persona + brief, model, endpoint origin, session, sandbox, MCP servers
## Editor & Notebook      # focused file, language, cursor, selection, open files, notebook cells
## Project Instructions   # AGENTS.md, CLAUDE.md, .instructions.md, .agent.md, CONTEXT.md
## Repository State       # git branch, changed paths, last 5 commits
## Workspace Layout       # two-level listing, vendored dirs skipped
</auto_context>
```

- **Per turn, not per session** — switch files and the next turn already knows.
- **Bounded** — a 6000-char budget with per-section shares, so a large `AGENTS.md` cannot crowd out git state.
- **Visible** — a collapsed tip above each answer shows the sections and size; expand it to read the exact injected text. `/context` prints the same block on demand.
- **Switchable** — `[context] auto_inject = false` disables it; `auto_inject_time` / `auto_inject_runtime` disable one section.

On top of that: reference files with `@<path>` (auto-complete included), paste screenshots straight into the input (up to 4 per message, vision-capable model required), and manage persistent multi-session history.

### 🤝 Subagent Orchestration

The master agent can delegate bounded, read-only research tasks to background subagents that run in parallel and report back via structured notifications:

| Tool | Purpose |
|---|---|
| `spawn_agent` | Launch a subagent with a chosen skill + goal, returns a `jobId` |
| `list_agents` | List tracked subagents and their statuses |
| `get_agent_result` | Pull a subagent's output, error, and elapsed time |
| `stop_subagent` | Cancel a still-running subagent |

Subagents are **read-only by design** (write tools are filtered out before they see them), load skills from `~/.bos/skills/<name>/SKILL.md`, and retry rate-limited streams automatically.

### Project-scope skill

The built-in `project-scope` skill teaches agents to discover and respect project conventions before making changes. It reads `MODEL.md`, `AGENTS.md`, `CLAUDE.md`, `.cursorrules`, and other convention files from the workspace root, then applies the rules they define. See [docs/agents/project-scope.md](docs/agents/project-scope.md) for the full specification.

### 🛟 Safety Nets

- **`/undo`** — every AI prompt is a jj snapshot; undo is chainable and survives restarts.
- **Sandbox mode** — inspect or toggle with `/sandbox`.
- **`/compact`** — summarize old messages when the session grows long; **`/recover`** trims stale messages and oversized tool results after a token-limit error.
- **Contracted prompts** — every prompt declares its enforcement mechanism (tool schemas, injected invariants, runtime output validation, drift tests) and is covered by tests. See [docs/prompts.md](docs/prompts.md).

## Command Reference

| Command | What it does | Aliases |
|---|---|---|
| `/init [name] [goal]` | Scaffold the 8-phase workspace (folders + READMEs + AGENTS.md) | `/setup`, `/new` |
| `/search [patents\|papers\|tech\|all] <query> [limit N]` | Search patents, papers and technical solutions | `/s`, `/find` |
| `/contradiction <improving> vs <worsening>` | TRIZ contradiction matrix analysis | `/c`, `/contra` |
| `/principles [search <kw>\|list\|<n>]` | Browse / search the 40 inventive principles | `/p`, `/princ` |
| `/su-field <s1> <s2> <field> [harmful\|insufficient]` | Substance-Field model analysis | `/sf`, `/sufield` |
| `/ariz [<improving> vs <worsening>:] <problem>` | Run the ARIZ-85C inventive problem-solving algorithm and print its proof obligations | `/az` |
| `/ideality benefits: … costs: … harms: …` | Evaluate system ideality | `/i`, `/ideal` |
| `/s-curve <tech> <metric> [TRL n]` | Maturity analysis, S-curve + Hype Cycle SVG | `/sc`, `/scurve` |
| `/download <DOI\|arXiv\|PMID\|URL>` | Race 12 sources for the PDF → `06_References/` | `/d`, `/dl`, `/get` |
| `/goal <text>\|edit\|status\|pause\|resume\|log\|clear` | Persistent research goal, injected into every turn | `/g` |
| `/auto <hypothesis>\|status\|pause\|resume\|log\|clear` | AutoResearch iteration loop | `/a`, `/autoresearch` |
| `/undo` | Undo the last AI prompt (jj-backed, chainable) | `/u` |
| `/ping` | Probe the model's token limits | — |
| `/sandbox` | Show sandbox configuration and status | `/sb` |
| `/context` | Show the exact `<auto_context>` block injected last turn | `/ctx` |
| `/compact` *(panel)* | Summarize old messages when the session grows long | — |
| `/recover [keep N]` *(panel)* | Recover from a token limit | — |

> Slash commands are dispatched by Trinno itself. Plain phrases like `patent a …` or `write me a paper …` are free-form prompts the master agent interprets in context.

### Quick Actions

| Action | How |
|---|---|
| Reference a file | Type `@<path>` for auto-complete |
| Switch model | Click the model button in the status bar |
| Manage sessions | Click the session name in the status bar, `Ctrl+N` new, `Ctrl+Z` delete |
| Paste an image | `Ctrl/Cmd+V` in the chat input |
| Undo insert | `Cmd+Shift+Z` |
| Interrupt generation | `Esc` or the ■ button |

---

## Configuration

Trinno keeps state under `~/.bos/`:

```
~/.bos/
├── skills/          # user-installed skills (SKILL.md per sub-directory)
└── conf/
    ├── config.toml  # core config: models, agent, proxy, context, sandbox
    └── app.toml     # Trinno-specific MCP servers
```

Each project also keeps its own state in `<workspace>/.bos/` — chat sessions, the
search cache, the run log. Trinno writes `<workspace>/.bos/.gitignore` holding a
single `*` line the first time it opens the folder, so a project under git never
sees that state as untracked files; your own `.gitignore` is neither created nor
edited.

A `.skills/` folder at the project root holds project-level skills (one `SKILL.md` per sub-directory); `find_skill` searches it automatically.

### Models (`~/.bos/conf/config.toml`)

```toml
[global_model]
model = "nvidia/minimaxai/minimax-m3.1-flash"
base_url = "http://127.0.0.1:11436/v1"
api_key = "<stored in secrets>"

# Additional providers — switch from the status-bar model button
[llm.minimax]
model = "nvidia/minimaxai/minimax-m2.7"
base_url = "https://integrate.api.nvidia.com/v1"
api_key = "<stored in secrets>"

[llm.glm]
model = "nvidia/z-ai/glm-5.2"
base_url = "http://127.0.0.1:11436/v1"
api_key = "<stored in secrets>"

[llm.deepseek]
model = "nvidia/deepseek-ai/deepseek-v4-pro"
base_url = "http://127.0.0.1:11436/v1"
api_key = "<stored in secrets>"

[agent]
max_iterations = 100          # ReAct steps one run may take
tool_output_cap = 16000       # chars one tool result may add to the context
context_budget = 0            # send-side history ceiling in tokens; 0 = off
# max_output_tokens = 16384   # output-token ceiling per response
# max_retries = 2             # retries after the first attempt on a transient failure (0–10)
timeout_seconds = 30

# Alternate endpoints tried in order when the primary model call fails.
# Each block needs base_url + model; api_key is optional.
# [[agent.fallback]]
# base_url = "http://127.0.0.1:11436/v1"
# model = "nvidia/deepseek-ai/deepseek-v4-pro"
# api_key = "REPLACE_ME_WITH_YOUR_API_KEY"

[context]
auto_inject = true            # master switch for the <auto_context> block
auto_inject_time = true       # current date/time + timezone
auto_inject_runtime = true    # persona, model, session, platform
auto_inject_budget = 6000     # total character budget for the block

[proxy]
http_proxy = "http://127.0.0.1:9981"
https_proxy = "http://127.0.0.1:9981"

[logging]
level = "trace"
console = false

[sandbox]
enabled = false
```

### Remote Skills (`~/.bos/conf/config.toml`)

Trinno discovers and loads skills from remote git repos:

```toml
[[skills_registry.skills]]
name = "Awesome-Journal-Scholar-Skills"
description = "Research topic selection, strategy planning, tables and figures specs, submission and revision"
repo = "https://gitee.com/open1s/Awesome-Journal-Skills.git"
ref = "main"

[[skills_registry.skills]]
name = "scientific-agent-skills"
description = "Accelerate Your Research"
repo = "https://gitee.com/open1s/scientific-agent-skills.git"
ref = "main"
```

For repo mirrors or multi-source aggregation, use the `repos` array:

```toml
[[skills_registry.skills]]
name = "multi-source-skills"
repos = [
  "https://github.com/mirror/skills.git",
  "https://gitee.com/mirror/skills.git",
]
description = "Skills aggregated from multiple mirrors"
ref = "main"
```

### MCP Servers (`~/.bos/conf/app.toml`)

```toml
[[mcp.servers]]
name = "devel"
type = "stdio"
command = "npx"
args = ["-y", "chrome-devtools-mcp@latest", "--slim", "--headless"]

# http servers use url instead of command/args
# [[mcp.servers]]
# name = "hello"
# type = "http"
# url = "http://127.0.0.1:8000/mcp"
```

MCP status is shown in the bottom status bar; connected servers' tools are available to the LLM as regular function calls. VS Code `chat.mcp.servers` takes precedence over this file.

---

## FAQ

**Does everything need an API key?**
Only the model. The search and download sources are open APIs used without keys; an optional Serper key unlocks an extra patent source.

**Which models work?**
Any OpenAI-compatible endpoint — a local relay (vLLM, Ollama-style) or NVIDIA-hosted models via the `nvidia/` prefix. Use `/ping` to probe a model's context window and output limit. Vision features need a vision-capable model.

**Do I need to learn TRIZ?**
No. The slash commands wrap the methodology; plain-language questions get the right method automatically (see the table above).

**Where do my files go?**
Everything lives in your workspace: search results in `01_Discover/`, charts in `02_TRL/`, PDFs in `06_References/`, drafts in `05_Deliver/` and `07_Patent/`. Chat history and config live under `~/.bos/`.

**Is my code sent anywhere?**
Only to the model endpoint you configured. The `<auto_context>` block carries endpoint origin, never keys or query strings; sandbox mode gates shell execution.

## Development

```bash
npm ci                      # install dependencies (use npm; lockfile coexistence)
npm run compile             # build to dist/
npm run watch               # incremental build (tsc -watch)
npm run lint                # eslint src/chat/*.ts
npm run test:pipeline       # fast pipeline tests (no VS Code, no LLM)
npm run test:tools          # tool contract + ARIZ + cancel/background + prompt drift + auto-context + agent stream + AHP tests (231, no VS Code)
npm run test:agent-notify   # unit tests for subagent notification pipeline
npm run test:undo           # E2E undo verification (spawns worker + real jj repo)
npm run test:token          # per-message token cost linearity (real API call)
npm run test                # full suite (launches VS Code via @vscode/test-electron)
npm run cold-start          # run cold-start probe to verify the worker can boot
```

> **Note:** Although `package.json` declares `packageManager: yarn@4.13.0`, the project conventionally uses **npm** for compile, lint and tests. Three lockfiles coexist (`bun.lock`, `package-lock.json`, `yarn.lock`); pick npm unless the build pipeline specifically chooses otherwise.

### Project Structure

```
src/
  extension.ts       # entry point: panel + VS Code agent registration
  chat/              # sidebar panel, webview, agent process, session storage
    participant.ts   # VS Code chat agent (Agents window / @trinno)
    agent_stream.ts  # worker token → chat part mapping (pure, tested)
  papers/            # paper downloader (12 sources raced concurrently)
  bos/               # BOS framework: slash commands, TRIZ domain, AI infra
    worker.ts         # agent process (JSON-over-stdio)
    main.ts           # BOS root composition
    slash-commands/   # /init, /search, /contradiction, /auto, /goal, ...
    domain/           # pure logic: contradiction, s-curve, principle, su-field
    application/      # use-cases: analyze_contradiction, evaluate_ideality
    prompts/          # every LLM prompt + the adherence registry (see docs/prompts.md)
    infrastructure/   # AI tools, config, persistence, search, subagent
      http/           # TRIZ / paper / coding / subagent / remote-skill / websearch tool routers
      config/         # DI composition, tool permission hook, model config
      ai/             # agent factory, streaming wrappers
      subagent-manager.ts  # spawn / list / get_result / stop for sub-agent orchestration
  test/suite/        # Mocha + @vscode/test-electron unit & e2e tests
```

## Documentation

- [USER_GUIDE.md](USER_GUIDE.md) — full walkthrough, including all `[context]` keys
- [docs/prompts.md](docs/prompts.md) — the prompt system and its adherence tiers
- [docs/ariz.md](docs/ariz.md) — the ARIZ-85C engine
- [docs/persona.md](docs/persona.md) — personas
- [docs/ahp-minimal-server.md](docs/ahp-minimal-server.md) — the Agent Host Protocol surface the Agents window needs, plus how a server gets listed
- [docs/agents/project-scope.md](docs/agents/project-scope.md) — the project-scope skill: how to discover and respect project conventions
- [CHANGELOG.md](CHANGELOG.md) — release notes

## License

MIT © Open1s
