# Project Scope — Trinno Research Assist

**Type:** Scope boundary definition
**Version:** 1.0 (2026-12-20)

## What Trinno Is

Trinno is a **VS Code extension** that provides an AI-powered research assistant
sidebar panel and Jupyter notebook integration. It is published as
`trinno-research` on the VS Code Marketplace and Open VSX.

### Core Capabilities (in scope)

| Domain | What it does | Key modules |
|--------|-------------|-------------|
| **Chat panel** | Webview sidebar with streaming AI chat, session persistence, turn navigation, attachments, compaction | `src/chat/` |
| **AI orchestration** | Worker process (stdio JSON), ezbos/jsbos agent runtime, tool dispatch, streaming, cancellation | `src/bos/worker.ts`, `src/bos/infrastructure/` |
| **TRIZ/ARIZ** | 7-phase innovation workflow: contradiction matrix, 40 principles, Su-Field, S-curve/TRL, ideality, ARIZ-85C engine | `src/bos/domain/`, `src/bos/infrastructure/http/triz_tools.ts` |
| **Paper search & download** | Multi-source race (arxiv, openalex, crossref, semantic-scholar, etc.), format detection, workspace output | `src/papers/` |
| **Coding tools** | `bash`, `read_file`, `write_file`, `edit_file`, `grep_search`, `glob_files`, `ast_grep`, `ast_edit`, `apply_patch` | `src/bos/infrastructure/http/coding_tools.ts` |
| **AHP agent host** | Loopback WebSocket server so the VS Code Agents window can drive Trinno | `src/bos/infrastructure/ahp/` |
| **Chat participant** | `vscode.chat.createChatParticipant` for the Agents window picker | `src/chat/participant.ts`, `src/chat/agent_stream.ts` |
| **Prompt system** | Typed prompt registry with adherence tiers (L0–L3), drift tests | `src/bos/prompts/` |
| **Skills** | Markdown-based agent instructions. Discovery order: `<workspace>/.skills/` (workspace-local, wins on name clashes), `~/.bos/skills/`, `~/.agents/skills/`, then remote repos from `bos.config.json`. Found via `find_skill` / `load_offline_skill` / `load_best_skill` and exposed as slash commands | `src/bos/infrastructure/remote_skills.ts`, `src/chat/panel.ts` |
| **Typst LSP** | Language server for Typst markup cells in Jupyter | `src/bos/infrastructure/lsp/typst_lsp.ts` |
| **Sandbox** | OS-level command sandboxing (seatbelt/bwrap/appcontainer) | `src/bos/infrastructure/sandbox.ts` |
| **Auto context** | Per-turn machine-generated context block (editor, git, workspace map) | `src/chat/auto_context.ts`, `src/bos/infrastructure/context/` |
| **Sub-agents** | Spawn parallel helper agents for research tasks | `src/bos/infrastructure/subagent-manager.ts` |
| **Memory & TODO** | Persistent memory store and todo list per workspace | `src/bos/infrastructure/http/memory_tools.ts`, `todo_tools.ts` |

### What Trinno Is NOT (out of scope)

- **Not a general-purpose IDE** — it augments VS Code, it doesn't replace it.
- **Not a standalone app** — it requires VS Code ≥ 1.120.0.
- **Not a model trainer** — it consumes LLM APIs (OpenAI-compatible), never trains.
- **Not a document editor** — Typst cells are notebook cells, not a full editor.
- **Not a patent filing system** — it drafts text, never submits to any office.
- **Not a multi-user platform** — single-user, single-machine, local state only.

## Architecture Boundaries

```
┌─────────────────────────────────────────────────────────┐
│  VS Code Extension Host                                  │
│  ┌──────────┐  ┌──────────┐  ┌───────────────────────┐ │
│  │ panel.ts │  │agent.ts  │  │ participant.ts        │ │
│  │(webview) │  │(spawn)   │  │(chat API)             │ │
│  └────┬─────┘  └────┬─────┘  └───────────┬───────────┘ │
│       │              │                     │             │
│       ▼              ▼                     ▼             │
│  ┌─────────────────────────────────────────────────┐    │
│  │  AHP host (WebSocket, port 8737)                │    │
│  └─────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────┘
         │ stdio JSON
         ▼
┌─────────────────────────────────────────────────────────┐
│  Worker Process (node dist/bos/worker.js)                │
│  ┌─────────────────────────────────────────────────┐    │
│  │  ezbos BrainOS → AgentBuilder → Agent           │    │
│  │  Tools: TRIZ, papers, coding, search, memory    │    │
│  │  Slash commands: /ariz /search /download ...    │    │
│  │  Domain: contradiction, principle, s_curve      │    │
│  └─────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────┘
         │ HTTPS
         ▼
┌─────────────────────────────────────────────────────────┐
│  LLM API (OpenAI-compatible endpoint)                    │
│  Paper sources (arxiv, openalex, crossref, ...)          │
└─────────────────────────────────────────────────────────┘
```

## Dependency Surface

| Package | Role | Pinned |
|---------|------|--------|
| `@open1s/ezbos` ^2.3.0 | Agent runtime (wraps jsbos) | yes |
| `@open1s/jsbos` (transitive) | LLM orchestration engine | via ezbos |
| `zod` ^4.6.5 | Tool parameter schemas | yes |
| `ws` ^8.23.1 | AHP WebSocket transport | yes |
| `undici` ^8.5.0 | HTTP client (proxy, timeouts) | yes |
| `marked` ^18.0.5 | Markdown rendering in webview | yes |
| `mermaid` ^11.15.0 | Diagram rendering in webview | yes |
| `pino` ^10.3.1 | Structured logging | yes |
| `toml` ^4.3.0 | Config file parsing | yes |
| `i18next` ^26.3.1 | Localization | yes |
| `global-agent` ^4.1.3 | Proxy support | yes |

## Workspace Model (TRP)

Trinno expects a "Trinno Research Project" folder with 7 phase directories:

```
<workspace>/
  01_Discover/     free-form exploration
  02_TRL/          S-curve / TRL assessments
  03_Analyze/      contradictions, ideality, su-field
  04_Synthesize/   inventive principles, solutions
  05_Deliver/      selected concepts
  06_References/   downloaded papers, search results
  07_Patent/       patent drafts
```

## Platform Support

| Platform | Status |
|----------|--------|
| macOS (arm64, x64) | ✅ Primary |
| Linux (x64) | ✅ CI-tested |
| Windows (x64) | ✅ Supported (sandbox uses psexec) |

## Release Cadence

- Version in `package.json` must match the git tag (`v*`).
- CI publishes to Open VSX (PAT) and VS Code Marketplace (OIDC).
- CHANGELOG.md is the authoritative release record.

## Agent Skill References

This project uses the following engineering skills (see `CLAUDE.md`):

- **triage** — Issue triage through a state machine
- **to-issues** — Convert plans/specs into tracker issues
- **to-prd** — Convert context into a PRD
- **diagnose** — Debug hard bugs and performance regressions
- **tdd** — Test-driven development with red-green-refactor
- **improve-codebase-architecture** — Find refactoring opportunities
- **zoom-out** — Understand broader context

## Scope Guardrails for Agents

When working on this project, agents must:

1. **Respect the boundary** — don't add features that belong in a different tool.
2. **Preserve the worker isolation** — AI orchestration runs in a separate process; never import worker code into the extension host.
3. **Keep the phase model** — all research output goes to the 7-phase directory structure.
4. **Never bypass the sandbox** — coding tools must go through `workspaceGuard` + `sandbox.wrapCommand`.
5. **Compile before test** — `npm run compile` must succeed before any test run.
6. **Use incremental edits** — never rewrite entire files.
7. **Trust `npm run compile`** — LSP errors in `src/bos/` are noise; the compiler is the source of truth.