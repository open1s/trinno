# Changelog

All notable changes to **Trinno Research Assist** are documented here.
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.6.2] - 2026-12-26

### Fixed
- **Unreadable TODO completed-count pill.** `.sa-count-done` (the `done/total`
  chip next to the `TODO` header) painted its background with
  `var(--vscode-testing-iconPassed)` — the same solid theme colour it uses for
  the text — then dimmed the whole chip to `opacity: 0.7`, so the label
  vanished into the pill. The background is now a 16% `color-mix` tint of that
  colour (matching `.sa-badge-completed`) and the chip is fully opaque.

## [2.6.1] - 2026-12-26

### Changed
- **`@open1s/ezbos` 2.3.1 → 2.3.2** (wraps `@open1s/jsbos` 4.1.49 → 4.1.54). No
  API change in ezbos: the one observable difference in the package is the
  engine's own background-job tools being renamed `job_output` / `job_kill` →
  `poll_job` / `kill_job` (via `withJobTools()`), alongside refreshed jsbos
  native bindings. Trinno registers its own background `bash` jobs in
  `src/bos/infrastructure/http/coding_tools.ts` and never calls `withJobTools`
  or names those tools, so no source changed; the pinned versions in
  `docs/agents/project-scope.md` and `docs/ezbos-2-migration.md` follow.

## [2.6.0] - 2026-12-23

### Added
- **Proof-carrying ARIZ.** An ARIZ pass is no longer trusted because it reads
  well: `src/bos/domain/ariz/proof.ts` re-checks the finished analysis against
  ten explicit obligations and returns a certificate. The checker is **pure and
  reads only the public `ArizResult`** — never engine internals, never the
  model — so a bug in the prover cannot certify itself and no AI is inside the
  trusted computing base. Each obligation is three-valued: `proved` (a witness
  was verified), `unproved` (an honest open input the analyst still owes, not a
  failure), `refuted` (a rule is violated; the analysis must not be treated as
  certified). The verdict is the worst status, `refuted` > `unproved` > `proved`.
  - `stages_complete` — all 8 stages in blueprint order, each carrying at least
    one finding;
  - `contradiction_pair` — the technical contradiction is two *distinct* TRIZ
    parameters in 1..39 (a missing, out-of-range or repeated pair stays
    `unproved` and names what was supplied);
  - `principles_certified` — every cited principle exists in the 40-principle
    catalogue **and** is traceable to its real source: the matrix cell of the
    certified pair (a non-empty cell must be cited in full), or a keyword match
    the problem statement actually supports; a rationale with no recognised
    provenance is a refutation;
  - `ifr_self`, `physical_contradiction`, `separation_cover`,
    `sufield_consistent`, `ideality_rule`, `plan_measurable` — the ideal-form
    rules of the remaining stages (blank Su-Field components count as absent,
    matching the Su-Field service, which trims before classifying);
  - `narrative_grounded` — added only when an AI narrative is supplied.
- **`checkArizNarrative(result, text)`** guards the free-text summary: it scans
  numeric citations in English and Chinese form (`principle #15`,
  `parameter 9`, `原理15`, `参数9`) and reports any parameter or principle
  outside the certified set. Both entry points **discard** such a narrative and
  record a note instead of showing it, so the summary cannot smuggle in an
  unproved claim. It is a citation guard, not a semantic proof, and
  `docs/ariz.md` says so.
- **Visible everywhere the analysis lands.** `/ariz` prints
  `### Proof obligations — verdict: …` with one line per obligation (witness,
  missing input or counter-example) and stores `proof` in
  `03_Analyze/ariz_<slug>.json`; `triz_ariz` returns `proof` in its payload.
- `docs/ariz.md` § *Proof obligations* documents the ten rules, the three-valued
  status and the limits of the narrative guard; README (EN + ZH) describe the
  certificate.

## [2.5.8] - 2026-12-23

### Added
- **`[agent] max_retries` and `[[agent.fallback]]` endpoints.** `max_retries`
  (0–10, `0` = no retries) is forwarded to the engine's `withMaxRetries`, and
  each `[[agent.fallback]]` table (`base_url` + `model`, optional `api_key`)
  adds an endpoint tried in order when the primary call keeps failing. The
  builder cache and the worker's run-shape key include both, so editing either
  rebuilds the agent, and fallback ordering is part of the key.
- **`/context` reports the full run shape** including retries and fallbacks;
  fallback keys are redacted.

### Changed
- **`@open1s/ezbos` 2.3.1** (wraps jsbos 4.1.49, up from 4.1.47). No API changes;
  jsbos gains a finite execution budget, deterministic loop detection and
  bounded recovery underneath the existing agent run shape.
- README (EN + ZH), `USER_GUIDE.md` and the shipped config template document
  `max_retries` and `[[agent.fallback]]`.

### Fixed
- **Stopping a turn that produced nothing no longer leaves an empty bubble.**
  `finalizeCurrentMessage` drops a message with no text, reasoning or tool
  calls and tells the webview to remove it; error paths (rate-limit max
  retries, cancel-retry) keep the bubble so the error banner and Retry button
  still attach to it.

## [2.5.7] - 2026-12-13

### Added
- **Workspace `.skills/` folder is searched by `find_skill`.** A project can
  now ship its own skills in `<workspace>/.skills/<name>/SKILL.md`; the skill
  search and load functions (`scanLocalSkills`, `searchLocalSkills`,
  `loadLocalSkill`) accept an optional `workspaceRoot` and look there first,
  so a project-level skill overrides a home-level one of the same name.
- **Project-scope skill documented.** `docs/agents/project-scope.md` describes
  the built-in skill that teaches agents to discover and respect project
  conventions (`MODEL.md`, `AGENTS.md`, `CLAUDE.md`, `.cursorrules`, etc.)
  before making changes. Both READMEs link to it.
- **Offline remote-skills test.** `src/test/suite/remote-skills-offline.test.ts`
  exercises the workspace-first lookup order without network access.

### Changed
- **`@open1s/ezbos` 2.2.0 → 2.3.0.** Adds `workspaceRoot` option and
  rate-limit tuning (`rateLimitRetryBackoffSecs`, `rateLimitAutoWait`).
- README (EN + ZH) updated: project-scope skill section, `.skills/` folder
  documentation, and doc-link in the reference list.

## [2.5.6] - 2026-12-12

### Added
- **A project's `.bos` folder is kept out of git.** Trinno keeps per-project
  state — sessions, the search cache, the run log — in `<workspace>/.bos`, and a
  project under version control saw all of it as untracked noise. The first time
  the panel opens a folder, `ensureBosIgnored` writes
  `<workspace>/.bos/.gitignore` holding a single `*` line: a `.gitignore`
  *inside* a folder hides everything below it, present and future, without a
  recursive rule and without matching anything outside the folder. The project's
  own `.gitignore` is never created or edited, and the call is idempotent — a
  file that already carries the rule is left byte-for-byte untouched. Both
  entry points call it: the panel when it creates the sessions folder, and the
  worker when it changes into the workspace root. `~/.bos` and a filesystem-root
  `.bos` are skipped, since those are Trinno's own home rather than a project to
  annotate. `src/test/suite/workspace-gitignore.test.ts` checks the result
  against real `git` rather than against the pattern logic — `git add -A` in a
  scratch repository stages the project's file and nothing from `.bos`.

### Fixed
- **The turn flyout is clamped again when the room it has changes.** It was
  positioned when it opened and when a tick was hovered, so a panel that got
  shorter — or a turn that just arrived and made the card taller — left the card
  where the old transcript ended, over the composer. A window resize and a
  rebuilt rail now re-clamp an open flyout, so it moves with the transcript and
  takes the room actually left below it.
- **The code-comment prompt test asserts the rule, not its capitalisation.**
  The policy sentence opens with the rule, so the prompt capitalises it while the
  test wrote it the way the policy reads mid-sentence; the comparison is now
  case-insensitive instead of only passing by luck.

## [2.5.5] - 2026-12-11

### Fixed
- **The turn flyout opens from a tick, not from the empty gutter.** Hovering the
  blank rail between two dots dropped a card under a pointer that had not asked
  for one; `mouseenter` / `mousemove` now sit on each tick, and the keyboard
  still opens the list from the rail end to end.
- **The flyout stays inside the transcript.** It was clamped to the whole panel,
  so a pointer near the foot of the rail pulled rows down over the composer,
  where a second copy overlapped the first. It is now clamped between the top
  and the bottom of the message box, and follows the pointer only within that
  range.
- **A long conversation scrolls instead of shrinking its rows.** A column flex
  list shrinks its items to fit its cap, so twenty turns became twenty rows of
  14px, each one slicing its own line of text. A row keeps its height
  (`flex: 0 0 auto`), the list is capped at 320px and scrolls, and the wheel
  snaps it to a row boundary so no row is ever shown cut in half.
- **The row text is legible whole.** Rows are sized in whole pixels (18px
  line-height, 30px plus the 2px gap), and the browser's own `title` tooltips
  are gone from the ticks and rows — they painted a second grey card on top of
  the flyout the reader had just opened.

### Changed
- **The lit tick is easier to see, and the flyout closes on a pick.** The tick of
  the turn in view is thicker and a little longer, the flyout stays centred on
  the height the pointer is at, and it hides as soon as a row is clicked.

## [2.5.4] - 2026-12-11

### Fixed
- **Re-opening a session no longer doubles the conversation.** `sendWelcome()`
  replayed the transcript, and a visibility change or a re-resolve called it
  again on top of the copy already on screen, so two questions came back as
  four. The replay now runs once, from `webview-ready` — a webview that has just
  loaded has an empty transcript — and `historyReplayBurst()` decides in one
  place what a burst carries (the messages, or the compaction summary when they
  are gone).

### Added
- **Turn navigator in the chat transcript.** One dot per user turn down the
  left gutter; the dot for the turn in view is lit in the accent colour, and a
  click jumps back to that question. The rail follows scrolling, sits inside the
  transcript box rather than over the composer, and is rebuilt from restored
  history so it survives a session reopen.

## [2.5.2] - 2026-12-11

### Fixed
- **The README's language switcher works on the extension pages.** The
  `<a href="README.zh-CN.md">` / `<a href="README.md">` anchors were raw HTML,
  which `vsce` does not rewrite the way it rewrites markdown links, so the
  store resolved them against the extension page and answered "Extension Not
  Found: Open1s.README.zh-CN.md". Both switchers now point at the GitHub blob
  URLs, and the Open VSX publish passes `--baseContentUrl` / `--baseImagesUrl`
  so relative links and images in the packaged README resolve as well.
- **A publish that does not reach the registry now fails the run.** Open VSX
  answered `ovsx publish` for 2.5.1 with a version record — `🚀 Published
  Open1s.trinno-research v2.5.1` — and never served it: `/api/Open1s/
  trinno-research/2.5.1` stayed 404 while the registry listed 2.5.0 as latest.
  The job now polls that endpoint for five minutes after uploading and fails
  unless it answers 200, so a silent drop is visible instead of green.

## [2.5.1] - 2026-12-11

### Changed
- **Marketplace releases no longer carry a personal access token.**
  `.github/workflows/vscode_trinno.yml` publishes with `vsce publish --oidc`:
  the job requests a GitHub Actions ID token (`id-token: write`), vsce 4.1.1
  exchanges it for a short-lived Marketplace token, and the long-lived PAT can
  be retired. The publisher policy on the Marketplace is bound to provider
  GitHub Actions, owner `open1s`, repository `trinno`, workflow
  `vscode_trinno.yml`, so the workflow file name is part of the credential.

### Fixed
- **The Open VSX job no longer fails on a version that is already there.**
  `ovsx publish --skip-duplicate` still exited 1 with "already published" when
  a tag was re-run, which failed the whole CI run and skipped the GitHub
  release. The job now asks `open-vsx.org` for the exact version first and
  returns early, and it reports a missing `OVSX_PAT` secret as its own error
  instead of letting `-p` swallow the next flag.
- **Both publish jobs check that the pushed tag matches `package.json`**, so a
  version bump that forgets the tag (or the reverse) fails before anything is
  uploaded to either registry.

## [2.5.0] - 2026-12-11

### Changed
- **Compaction folds by what the request costs, not by how many messages it
  has.** The old trigger counted messages and compared a character estimate
  against a fixed 60 000-token ceiling, so a turn carrying large tool results
  folded late and a turn with a long system prompt folded early. `compaction.ts`
  now prices the request the way the engine charges for it — system prompt, tool
  schema and every message, with the per-block and per-role overheads — and
  decides at one ceiling: `min(budget − (max_tokens + 1024), 80% of budget)`,
  never below 1 token. A turn over that ceiling retains 16% of the budget
  verbatim, newest first, and always keeps the message being answered. Both
  numbers come from `pressureCeiling` / `autoRetain`, which are exported so the
  panel and the tests decide at the same value, and `retainRecent` returns the
  split rather than a slice count. The budget is the model's own working limit
  from the model table; a model with no entry there has no budget to compare
  against, so the proactive fold stays off for it and the overflow path (a
  provider `context length` 400) still folds and retries.
- **`/compact` and the automatic fold ask the model the same question.** The
  panel builds the transcript once (`buildCompactRequest`) and the worker
  summarises it with `buildCompactSummaryPrompt`; a slash command and an
  automatic fold now send identical bytes, so a checkpoint written by hand and
  one written on the fly cannot drift apart. The instruction follows BSH's
  `compact_now` shape — transcript, `---`, instruction — and the stored summary
  is prefixed with a checkpoint preamble that marks it as the authoritative
  record of work already done, so the model builds on it instead of restating or
  re-discovering it. `chat.compact.summary` names the sections a checkpoint has
  to fill (request, concepts, files, errors, pending jobs, current work, next
  step, critical context) and carries the L1 invariants.

### Fixed
- **Thinking, writing and tool cards now appear in the order the turn produced
  them.** The transcript piled every reasoning token into one element and every
  content token into another, then drew all tool cards after all blocks, so a
  turn that reasoned, wrote, called a tool and wrote again read as though all of
  the thinking had happened first and the work only afterwards.
  - `src/chat/segments.ts` records which block each token belongs to (`reasoning`,
    `text` or a `tool` marker carrying the call id) and has no VS Code
    dependency, so the order is testable without a window.
  - Streaming opens a block when the kind changes and a card starts a fresh
    section below the blocks already rendered: the section the previous card
    used is cleared when a new block opens, so a card raised after further
    writing no longer jumps above text the model already wrote.
  - Stored history renders each card where its marker sits and falls back to the
    old single log for a session recorded before markers existed; `recordSegment`
    still appends to the flat `content` / `reasoning` strings, so context price,
    compaction and persistence see exactly the text they saw before.
  - `src/test/suite/message-segments.test.ts` pins the order for streaming,
    stored history and the marker boundaries, and runs in both `npm run
    test:tools` and the VS Code suite.

## [2.4.4] - 2026-12-10

### Added
- **`bash` keeps both ends of a long log.** The engine caps one tool result at
  `tool_output_cap` (16 000 chars by default) and keeps one end, so a build or
  test log lost exactly the half a coding turn needs — the command at the top or
  the assertion summary at the bottom. The `bash` tool now clips each stream
  itself: first 6 000 and last 5 000 characters, with a marker naming how many
  characters were elided and how to narrow the re-run (`| tail -80`,
  `2>&1 | grep -i -m20 error`, `--reporter=dot`). Both halves fit inside the
  engine cap with room for the exit code, and a short stream comes back
  untouched. `clipBashStream` is exported and pinned by two tests in
  `typed-tools.test.ts`.
- **`[agent]` limits now reach the engine, and `/context` shows them.** Until
  now nothing read the `[agent]` block: `max_iterations = 100` was documented
  but the agent ran on the engine's own 10-step ceiling, so a turn that had to
  search, download and then write ended mid-task. The worker now merges
  `[agent] max_iterations`, `tool_output_cap`, `context_budget` and
  `max_output_tokens` over `DEFAULT_CHAT_RUN_SHAPE` (100 steps, 16 000-character
  tool results, no send-side budget, 16 384 output tokens) and passes the result
  to `AgentFactory.create()`, which forwards it to `withMaxSteps` /
  `withToolOutputCap` / `withContextBudget` / `withMaxTokens`. Helper agents
  (compaction, summariser, TRIZ assessor) get none of the three new limits and
  keep the engine's own ceilings. The answer ceiling is now part of the shape
  rather than an implicit factory default, so the number the prompt and
  `/context` state is the number the engine receives. `/context` prints the run
  shape in force. Two readings are deliberate: `context_budget` counts tokens
  (ezbos's `withContextBudget` unit, `0` = off) and `tool_output_cap = 0` reads
  as unset rather than being forwarded, because ezbos documents no meaning for a
  0 cap and Trinno's 16 000 must not silently become "keep nothing".
- **`/context` reports the tool offer.** jsbos 4.1.36 rebuilds the advertised
  tool array per request; ezbos 2.2.0 exposes the result as
  `modelToolDefinitions()` / `withheldTools()`. `/context` now shows how many
  tools are registered, how many the request advertises, which ones were
  withheld (still callable by name) and which entries the engine adds itself
  (`find_tool`), so a "the model says the tool is missing" report has an answer.
  Pinned by `src/test/suite/tool-offer.test.ts`, which `npm run test:tools` and
  the VS Code suite now both run.

### Changed
- **Trinno now works in three modes, not just research.** `chat.methodology`
  opens with a `## Work Modes` router — research, code, design — and each mode
  states its loop, its artifact and the proof that ends it, so a code request is
  no longer squeezed into the research phase pipeline. Two new sections carry the
  rules that were missing: `## Coding` (read the file and every caller of a
  symbol before editing, smallest sufficient change, file work through
  `read_file`/`edit_file`/`apply_patch` rather than `sed -i`, find the repo's own
  check in `package.json`/`Makefile`/CI and run the narrowest one that covers the
  change, never weaken a test to go green, report files changed + check +
  unverified) and `## Design` (constraints first, 2–3 options with the deciding
  trade-off, one chosen spec with states and failure modes, a prototype rendered
  and looked at, and a self-review that names the weakest point). The persona's
  role line and method now name code and design beside research, and the output
  contract puts each artifact where its mode lands it instead of always in a
  numbered phase directory. Prompt budget moved to 12 000 chars for
  `chat.methodology` and 2 800 for `chat.persona.fallback`; `PROMPT_VERSION` is
  `2026-10-08.4`.
- **The two chat prompts that ride every turn were rewritten around what the
  engine actually does.** `chat.persona.fallback` now names the loop (target →
  fetch → act → verify) and states the tool-offer reality: the request
  advertises a subset of the registered tools, a missing one is still callable by
  name and `find_tool` finds one the model cannot name — the prompt no longer
  teaches "report the tool as missing". `chat.methodology` grew a generated
  `## Run Budget (this turn)` block, a `## Tools` section with the real registered
  names (`triz_matrix`, `papers_list_downloaded`, `spawn_agent`, `memory_store` —
  the old text said `principles`/`download`/`search`, which no model can call), a
  `## File Ops` section with the read-back and pagination rules, and the parallel
  subagent route. Its stale "tool output is capped at 100K chars" claim is gone:
  the numbers now come from the `[agent]` run shape in force, and the drift test
  renders two different shapes to prove it.
- **`@open1s/ezbos` 2.1.0 → 2.2.0** (jsbos 4.1.36). The adopted run-shape and
  tool-offer APIs are pinned by `src/test/suite/tool-offer.test.ts`.

## [2.4.3] - 2026-12-06

### Fixed
- **Model picker offered only "Auto" and the footer said "No session".** The
  panel posts its first state (welcome, agents, models) immediately after
  assigning `webview.html`, and VS Code drops a `postMessage` the iframe cannot
  receive yet instead of buffering it. Since 2.4.2 the extension activates on the
  click that opens the view, so the webview is created cold and the burst lands
  before `chat.js` registers its listener: the dropdown rendered its lone "Auto"
  fallback while the extension had six `[llm.*]` entries loaded, and a hide/show
  of the view appeared to repair it. The webview now announces
  `webview-ready` once its listener is live and the panel re-sends state on it;
  the welcome also carries the active model so the label survives a reload.

## [2.4.2] - 2026-12-06

### Fixed
- **Trinno activated in every VS Code window.** `activationEvents` still listed
  the `*` catch-all, so the whole extension (worker spawn, agent host, config
  load) ran on startup before the window finished opening, even in projects that
  never touch Trinno. `*` is gone; the declared reasons remain — the Trinno
  commands, the Jupyter notebook event, and `onStartupFinished` for the agent
  host and the service prompt — so the sidebar, chat participant, chat session
  and Agents-window registration still come up, just without holding up startup.

## [2.4.1] - 2026-12-06

### Fixed
- **Trinno missing from the VS Code Agents window.** The agent host lived only
  in the extension host, so the entry Trinno wrote into `chat.remoteAgentHosts`
  resolved only while a Trinno window happened to be open: opening the Agents
  window first showed nothing, and the client retried a port nobody listened on.
  - `trinno-chat.agentHost.installService` now registers a launchd/systemd
    **login service** that runs `dist/.../ahp/standalone.js` through the stable
    `~/.bos/agent-host/standalone.js` launcher, so the host answers the Agents
    window with no editor window open.
  - Activation asks once per version for that service (`promptAgentHostService`)
    instead of leaving it to a command nobody runs, and skips the prompt when a
    service is already installed.
  - `resolveNodeBinary` proves a candidate binary by loading the host's own
    dependency graph before writing a unit file, so the VS Code binary (which
    cannot load the native bindings) is never installed as the service runner.

### Added
- Tests for the service definition and node resolution
  (`src/test/suite/ahp-service.test.ts`, 12 cases), wired into `npm run test:tools`.

## [2.4.0] - 2026-12-06

### Added
- **Trinno as an AHP agent host**, so the Agents window can list and drive it
  instead of only the extension's own sidebar.
  - `src/bos/infrastructure/ahp/` implements the Agent Host Protocol: a JSON-RPC
    model (`protocol.ts`), the channel store and reducers (`store.ts`), the host
    itself (`host.ts`), and a loopback WebSocket transport (`websocket.ts`).
  - The address is published three ways, best first: the official
    `vscode.chat.registerRemoteAgentHost` API (needs `--enable-proposed-api`),
    the `chat.remoteAgentHosts` setting that *Add Remote Agent Host…* writes, or
    manual copy of the URL. `trinno.agentHost.registration` selects one.
  - The server binds `127.0.0.1` on port 8737 (next free port if taken) and
    requires a per-install token, created once and stored in `globalState`.
    The token is accepted from a `?tkn=` query parameter — the name the chat
    client appends — as well as `Authorization`, subprotocol or `?token=`.
  - Turns reuse the existing worker transport (`createTrinnoRunner`), so the
    Agents window gets the same tools, skills and `/` commands as the panel.
  - `Agent Host: Show Address & Clients` reports the URL, live client count and
    registration mode, and copies `ws://…?tkn=…` to the clipboard.
  - `Agent Host: Add Trinno to the Agents Window` writes the entry into the user
    `settings.json` by text (`settings-entry.ts`, JSONC-preserving) because the
    Agents window — a separate workbench whose extension host loads only
    built-in extensions in 1.149 — never activates an installed extension, and
    a plain window has no `chat.remoteAgentHosts` setting registered, so
    `WorkspaceConfiguration.update` cannot write it. It confirms first, keeps
    other hosts' entries, and removes only Trinno's.
  - `ahp-settings.test.ts` covers that edit: insert, refresh in place, remove,
    other entries untouched, comments and trailing commas preserved, and a
    malformed file left alone.
- `ahp-websocket.test.ts` covers the transport end to end: token rejection,
  `?tkn=` acceptance, a streamed turn from `createSession` to `turnComplete`,
  and rejection of an action on an unknown channel.


## [2.3.0] - 2026-12-06

### Added
- **Trinno as a first-class VS Code agent.** The manifest now declares a
  `chatSessions` contribution (`type: "trinno"`) alongside the `chatParticipants`
  entry, and `registerAgentParticipant` attaches the implementation with
  `vscode.chat.createChatParticipant("trinno", handler)`. VS Code's main thread
  accepts that id because it backs a declared chat session type, so Trinno shows
  up in the Agents window and the agent picker next to Copilot, Claude and Codex
  — no proposed API, and the sidebar panel keeps working unchanged.
  - One worker, two surfaces: agent turns go through the same
    `sendMessage` / `sendSlashRequest` transport as the panel, so tools, skills,
    the TRIZ engines, safety rules and `/` commands behave identically.
  - `src/chat/agent_stream.ts` maps worker tokens to chat parts: text to
    markdown, reasoning buffered into one collapsible block, tool calls and
    results to progress lines (flattened, truncated to 140 chars), usage to a
    single footer emitted once.
  - A chat thread keeps one worker session: the id is an FNV-1a hash of the
    thread's first user prompt (`conversationSessionId`), stable across turns
    and distinct between threads.
  - Cancelling the chat (stop button / `Esc`) sends a targeted
    `cancelGeneration`.
  - **Tool approvals no longer stall** when the sidebar webview is closed or
    not visible: `setFallbackApprovalUiCallback` answers with a modal
    (Approve / Reject) and `setApprovalUiVisibilityProbe` makes the dispatcher
    prefer it over the panel's hidden approval card.
  - 13 unit tests (`dist/test/suite/agent-stream.test.js`, no VS Code needed).

## [2.2.0] - 2026-12-05

### Added
- **Automatic context injection.** Every chat turn now starts with a
  machine-generated `<auto_context>` block, so the model knows where it is
  without spending a tool round finding out: the active editor (path, language,
  line count, cursor, dirty state, selected text), open files, the active
  notebook, project instruction files (`AGENTS.md`, `CLAUDE.md`,
  `.instructions.md`, `.agent.md`, `CONTEXT.md`,
  `.github/copilot-instructions.md`), git branch + changed paths + last five
  commits, and a two-level workspace listing that skips vendored directories.
  - Split by what each side can see: `src/chat/auto_context.ts` snapshots the
    VS Code host (editor/selection/tabs/notebook) and sends it as the `context`
    field the panel already carried but the worker dropped;
    `src/bos/infrastructure/context/auto_context.ts` adds the workspace data the
    worker can read itself.
  - Injected as a prefix on the **user turn**, not the system prompt: the worker
    reuses one agent per session, so a system-prompt snapshot would describe the
    first turn for the rest of the session. A smoke check asserts a reused
    agent's second message carries the *new* snapshot.
  - Budgeted (`[context] auto_inject_budget`, 6000 chars) with a per-section
    share, so a large `AGENTS.md` cannot starve the git and layout sections; a
    git probe slower than `auto_inject_git_timeout_ms` is skipped rather than
    stalling the turn, and a failure to collect never fails the turn.
  - `/context` (alias `/ctx`) prints the block that was actually sent —
    sections, size, timestamp and exact text.
  - `[context]` keys are documented in `USER_GUIDE.md` §2.5 and the shipped
    config template; `auto_inject = false` disables both halves.
  - **Time and runtime sections.** The block also carries `## Current Time`
    (UTC, local time with offset and timezone, weekday, and the rule that the
    newest block wins over remembered timestamps and over the training cutoff)
    and `## Runtime` (persona name plus a 240-character brief, model with API
    mode and reasoning effort, endpoint origin only — never a key or a query
    string — session id, workspace root, platform, sandbox state and the
    connected MCP server names). The model can now answer "what date is it?"
    and "which persona and model are you?" without a tool call or a guess.
    Both are budgeted with a floor (`auto_inject_time` 6 % / 300 chars,
    `auto_inject_runtime` 12 % / 500 chars) so neither is ever cut mid-sentence.
  - **The chat says what went in.** A turn that receives a block shows one
    collapsed tip on the assistant message — section list and character count —
    expanding to the exact injected text (capped at 12 000 characters for
    display). It is attached once per message, so a repeated announcement cannot
    stack a second card, and `/context` prints the same block as text, with its
    sections, size and build time.

### Changed
- **Runtime is `@open1s/ezbos` 2.1.0**, which wraps jsbos 4.1.27 (up from
  jsbos 3.0.2). No trinno code relied on an API that moved: the typed
  `defineTool` contract, the error/cancel surface, `streamEvents`, session
  export/restore and the resilience defaults are unchanged, and
  `npm run test:tools` stays at 103 passing.
  - `BrainOS.stop()` now closes the Zenoh bus, so a disposed BrainOS releases
    its session instead of leaving the process pinned open.
  - The builder/jsbos 4 extras (fallbacks, `withToolOutputCap`,
    `withContextBudget`, plan/goal/job/bash/memory helpers, live tool and skill
    overlays, `compactNow`) are available but unused; `docs/ezbos-2-migration.md`
    records them so a future feature does not hand-roll what the engine now
    provides.
  - `src/` no longer imports `@open1s/jsbos` directly — `ConfigLoader` and
    `initTracing` come from the ezbos re-exports, so the extension depends on
    its declared dependency and survives the next jsbos major without a
    hoisting accident.
  - The postinstall import patch (`scripts/fix-ezbos-imports.mjs`) is now a
    no-op guard: 2.1.0 fixed the extensionless `./errors` import upstream.

### Fixed
- **One worker, one handler — no duplicate tips or status cards.** Worker boot
  fires several commands in the same tick (agent init plus MCP/LSP/todo status),
  and each one entered the spawn path: the worker started by the first call was
  killed by the next, and every caller attached its own `stdout` handler to
  whichever process was current when its readiness await resolved. One worker
  event was then delivered once per handler — four "context injected" tips for
  a single turn, four approval cards for a single request. Spawning is now
  single-flight (`ensureWorker` shares one in-flight spawn), the persistent
  message handler is attached once per worker process (`persistentHandlerProc`)
  and detached on exit, and the panel still refuses a duplicate tip for the same
  message. `src/test/suite/worker-single-spawn.test.ts` asserts the fan-out
  produces one event listener and one tip.
- **A model call inside a tool can no longer hang the turn.** helper-agent
  streams (`streamAgent`) now carry a wall-clock ceiling (180 s by default,
  `timeoutMs` to override). jsbos itself waits on the HTTP response with no
  deadline, so a relay that accepted the request and then dropped the
  connection left `triz_ariz` (and the TRL/S-curve tools) showing "running..."
  forever. A timed-out call now fails like any other model error - the abort
  also stops the run, so the agent stays usable and the queue behind it moves -
  and `triz_ariz` keeps its deterministic stages, adding an "AI narrative
  failed" note.

### Improved
- **`triz_ariz` no longer has dead ends, and its narrative is grounded.** The
  deterministic engine now validates the parameter pair (integers 1-39; a
  parameter outside the range or a repeated improving/worsening pair is
  reported and the analysis continues), falls back to keyword principles when
  the contradiction-matrix cell is empty (236 of the 1 482 pairs) instead of
  returning none, and models a partial Su-Field (any of tool/product/field)
  rather than skipping the stage. The physical-contradiction and plan stages
  name the conflicting element and write a first experiment against the two
  parameters; ideality states the 0-10 scoring rule and what makes a candidate
  weak.
- The AI narrative receives the engine's own findings (capped at 24 lines) and
  is told to compress, never contradict them; its answer is de-fenced, capped
  at 4 000 characters, and a blank answer is reported instead of stored.
- The tool is **cancellable** (the stop reaches the model stream) and its
  schema enforces `z.number().int().min(1).max(39)` for both parameters.

- **`triz_insight` no longer times out, and no longer "succeeds" with an empty
  answer.** The TRIZ expert agent behind it was built with the full tool belt
  while its system prompt tells it to verify with `triz_search`/`websearch`, so
  one insight could spend the whole deadline on tool calls (the 180 s timeout in
  the log) and then answer with nothing (the two characters `""`). The agent is
  now built for single-shot answers (no default tools, 2 048 output tokens), the
  prompt asks for at most 180 words of plain prose, a blank answer gets one
  shorter retry, and a still-blank answer returns a labelled deterministic
  scaffold (principle, canonical examples, three questions) instead of
  `insight: ""`. The tool also refuses an empty result and validates the
  principle index as an integer in 1-40.

## [2.1.2] - 2026-10-26

### Fixed
- **`triz_s_curve` no longer fails with "Agent is already running" when one
  turn calls it twice.** A single assistant message can request two tool calls
  at once, and both reached the same lazily-started helper agent; jsbos then
  refused the second run. Runs are now queued per agent (`streamAgent` in
  `src/bos/infrastructure/ai/streaming.ts`), so a submission waits for the one
  ahead of it, and the helper agents start exactly once (`ensureAgent`) instead
  of racing to start two. The same guard covers the TRL assessor, the S-curve
  estimator/data extractor, the search summarizer and the TRIZ insight agent.

## [2.1.1] - 2026-10-11

### Added
- **Paste images into the chat input.** Ctrl/Cmd+V with a screenshot or a
  copied figure on the clipboard attaches it to the next message as a
  removable thumbnail chip (up to 4 per message). Images ride the send
  queue, survive force-execute and a rate-limit retry, and reach the model
  as multimodal content on the first round of the turn. Text pastes keep
  their normal insert behaviour; an image-only paste is still a valid turn.

  **Requires a vision-capable model** — with a text-only model the API
  rejects the image parts and the turn fails with the provider error.
  Images live in memory only: they are not persisted to 06_References/
  and are not restored when a session is reopened.

## [2.1.0] - 2026-10-08

### Fixed
- **A message could be sent and cancelled at the same time.** The send button
  carried two click handlers, so using it while a turn was streaming posted the
  message *and* a cancel. The worker then aborted the controller belonging to the
  request it had just started: the message never reached the model (the round
  ended with `lastPromptTokens=0 / lastCompletionTokens=0`) and the chat kept
  showing a generation that never finished.
- **Cancelling could hit the wrong turn.** A cancel now names the generation it
  means to stop. A cancel for an already-superseded turn is ignored by both the
  extension and the worker instead of aborting the request that replaced it, and
  stream output is tagged with its generation so an aborted turn's remaining
  tokens can no longer appear in the next answer.
- **Force-executing a queued message (▶) is now reliable.** It halts the current
  turn and sends the queued one immediately, and a retry the halted turn was
  waiting on can no longer re-send the forced message.

### Changed
- Starting a new request supersedes the previous stream before installing its
  own controller, so two turns can no longer interleave their output.
- The send button is a single state-dependent handler: it only cancels while it
  is a stop button, and only sends while it is a send button.

### Added
- `src/test/suite/cancel-target.test.ts` covers generation targeting, including
  the queue force-execute path end to end through the mock worker.
- README documents the Open VSX install and the contracted prompt system.

## [2.0.1] - 2026-10-08

### Added
- **Prompt system.** Every LLM prompt now lives in `src/bos/prompts/` and is
  assembled from typed blocks, with an explicit adherence tier per rule:
  L0 (tool schemas / parser shapes), L1 (invariant blocks injected into every
  call), L2 (runtime validation of the model output) and L3 (drift tests).
- `docs/prompts.md` documents the tiers, the 19 registered prompts and how to
  change one safely.

### Changed
- The TRL assessment prompt now declares the JSON schema its parser reads — it
  previously specified none — and the S-curve data, estimator and summarizer
  prompts name the keys the caller parses.
- Extractor prompts end on the output-shape rule, so the model's final
  instruction is about format rather than evidence.
- The `/auto` state-file example is valid JSON instead of a placeholder
  template, and prompts that referred to tools they never named now name them.

### Fixed
- Prompts are covered by a drift test: a prompt can no longer silently lose an
  invariant or a section, name a tool that does not exist, omit a parsed JSON
  key, ship a placeholder, exceed its budget, or vanish from the documentation.

## [2.0.0] - 2026-10-08

### Changed
- **Breaking:** AI tools now use the ezbos 2.x typed contract. A failed tool
  call returns `err(...)` / `{ success: false, error }` and is surfaced to the
  model as a tool error; previously some failures came back as `{ ok: false }`
  or a bare `Error:` string and were reported as completed calls.
- **Breaking:** contradiction lookups now return the verified canonical
  Altshuller recommendations. Many parameter pairs that previously read the
  wrong column — or silently returned nothing — now return a different
  (correct) set of principles.
- **Breaking:** a slash command typed while a response is streaming is queued
  instead of interrupting the stream. Only `/session` and `/new` act
  immediately.

### Security
- Stop logging the full API key in plaintext on every chat request (#6).
- Reject directory traversal in `loadLocalSkill`, and stop `papers_download`
  from escaping the workspace guard (#7).
- Escape user-supplied labels in generated S-curve SVGs (stored XSS) (#8).

### Added
- `contradiction-matrix` test suite covering row shape, principle ranges,
  blank cells and canonical values; `npm run test:tools` runs it.

### Fixed
- Rebuilt the 39×39 contradiction matrix from cross-verified sources
  (623 populated cells) and removed the override table that shadowed real
  cells, so lookups no longer read the wrong column (#3).
- Chat no longer hangs when the worker exits mid-request or reports
  rate-limited — the dispatch slot is always released (#4).
- Slash dispatch survives cancellation: each command gets a fresh abort signal,
  every failure emits an error payload, and the abort listener no longer leaks
  (#5).
- Deleting the active session no longer resurrects the deleted file on disk
  (#9).
- Panel: auto-compact failures no longer leave the chat stuck in "generating",
  and `/recover` tolerates histories whose messages have no reasoning field
  (#10).
- HTTP client: body reads have a deadline and honour cancellation, retries
  actually fire on self-timeout and 429/5xx, the cookie jar works in the
  default mode, and multi-source search requests time out instead of hanging
  (#11).
- Paper downloader: non-2xx responses are treated as errors, buffer magic beats
  Content-Type, EPUB/ZIP downloads keep the right extension, `&`-entities in
  links are decoded, and duplicate filenames are written without a race (#12).
- Worker/slash robustness: user skill directories can no longer shadow built-in
  commands, the slash path initialises the model like chat does, `/auto`
  honours cancellation, `/contradiction` cannot hang on cancel, `/undo`
  survives a restart, and `/s-curve` rejects out-of-range TRL (#14).
- Assorted fixes: `set-workspace` no longer consumes the dispatch slot, coding
  tools report spawn failures, raw-facts filenames are Windows-safe,
  `/download` help points at the right directory, dead code removed, and panel
  listeners are registered once (#15).
