# Context

## Project

Trinno is a VS Code extension that adds Typst markup cells to Jupyter notebooks and a Trinno Chat AI assistant sidebar panel.

## Agent Guidelines (CRITICAL)

### Before Modifying Any File
1. Read `.instructions.md` for task decomposition rules
2. Read `.agent.md` for operational heuristics
3. Check `AGENTS.md` for project structure details

### Non-Negotiable Rules
- **Never rewrite files**: Use incremental edits or multi_replace_string_in_file
- **Never ignore compilation**: `npm run compile` must succeed before testing
- **Never touch these**: `node_modules/`, `dist/`, `tride/`, `.git/`
- **Always verify changes**: After edits, run `npm run compile` + relevant tests

### Task Decomposition (Prevent Timeout)
For multi-file work:
1. Analyze state (read files in parallel)
2. State 3-step plan (no implementation yet)
3. Execute one file at a time, verifying between each

## Domain model

### Core concepts

- **Notebook Context**: auto-extracted snapshot of the active notebook's cells (one per cell, truncated at `maxCharsPerCell`). Part of the Auto Context block (see below).
- **Auto Context**: machine-generated, per-turn context block (`<auto_context>`) injected as a prefix on the user message. Two halves: the extension snapshots what only VS Code knows (`src/chat/auto_context.ts` — active editor, cursor, selection, open tabs, notebook cells) and the worker adds what it can read itself (`src/bos/infrastructure/context/auto_context.ts` — project instruction files, git state, bounded workspace map). Budgeted per section by `[context] auto_inject_budget`; rebuilt every turn because the agent is reused across messages, so a system-prompt snapshot would pin turn one's environment forever. `/context` prints the block that was actually sent.
- **Attachment**: user-initiated context injection via Send Selection / Send Current File / Choose File. Each attachment is either **inlined** (full content embedded in message) or sent as a **file reference** (the LLM uses `read_file` tool to fetch content on demand).
- **File Reference**: a lightweight attachment format consisting of a workspace-relative path, line range, and a short preview (~200 chars / 3-5 lines). Triggers the LLM's `read_file` tool for full content.
- **Hybrid Attachment Strategy**: content ≤ `maxCharsPerAttachment` is inlined; larger content is sent as a file reference + preview. Whole notebooks are always sent as references with cell-header previews.
- **Session**: a chat conversation with persisted message history. Attachments in history store reference + preview, not full content.
- **Turn Navigation**: the rail down the transcript's left gutter (`#turn-nav` in `panel.ts`, wired in `src/chat/webview/chat.js`), vertically centred on the transcript and scrolling inside itself once a conversation outgrows it. One dot per user turn, the dot of the turn at the top of the viewport kept lit; the rail never grows more than one dot per turn, however many blocks an answer has. Hovering a dot (or focusing it) opens a card listing the whole turn as bubbles — the user input, then a one-line preview of every answer block — which scrolls and whose bubbles can be clicked to jump to that block. Hidden while a conversation holds a single turn, and rebuilt from scratch on `clearHistory`. Tracks turns by DOM anchor and records answer blocks as they finish, so it needs no message ids from the worker.
- **Compaction**: summarization of conversation history into a `systemSummary` appended to the system prompt when the context window fills up.
- **Tool Output Truncation**: All tool output is capped at **2000 lines / 50KB**. When exceeded, full output saved to a temp file. Model sees a bounded preview + hint to use Grep or spawn a Task sub-agent. The LLM must **never re-read the full output** — it will be truncated again.
- **Chunked File Reading**: The `read` tool defaults to 2000 lines max with `offset`/`limit` params for pagination. The output explicitly tells the model where to continue (`Use offset=N to continue.`). Never read entire large files; always paginate in 500-2000 line chunks. Never request tiny slices (<50 lines).
- **Binary File Detection**: First 4096 bytes are sampled to detect binary content before full read. Known binary extensions (.zip, .exe, .dll, etc.) are rejected immediately.
- **BOS Worker**: external process (spawned via stdio) handling LLM streaming, tool orchestration, and skill execution. Communicates with the extension via JSON messages.
- **Skill**: a markdown-based agent instruction loaded from `~/.trinno/skills/` or the BOS skills directory. Activated via slash commands.
- **Tool Permission**: per-tool allow/ask/deny policy controlling which BOS tools require user approval before execution.

### Message flow

```
User input → Webview (chat.js) → Extension (panel.ts) → Agent (agent.ts) → BOS Worker (worker.ts) → LLM API
                                                                                  ↑
                                                                         read_file tool
                                                                         (reads workspace files)
```

### Attachment pipeline

```
User clicks "Send Selection" / "Send File" / "Choose File"
  → Extension extracts content (context.ts)
  → If ≤ threshold: inline full content as markdown code block
  → If > threshold: format as file reference + preview with tool hint
  → Posted to webview as chips
  → Webview prepends attachment text to user message
  → Sent to BOS Worker as part of user message
  → LLM calls read_file tool to fetch full content for references
```

## Key decisions

See [docs/adr/](docs/adr/) for architectural decision records.

## Stack

- TypeScript (strict mode, ES2020 target, CommonJS modules)
- VS Code Extension API (`@types/vscode` ^1.120.0)
- BOS (Brain Operating System) framework for LLM orchestration
- EZBOS for tool definitions and DI
- Mocha + @vscode/test-electron for testing