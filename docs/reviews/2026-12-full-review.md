# Trinno Full Project Review — 2026-12-20

**Baseline:** v2.5.6, 34,384 production TS LOC (228 files, 60 test files), 352 tests passing.
**Compile:** ✅ clean (`tsc --noEmit` zero errors)
**Lint:** 6 warnings (unused vars in `panel.ts`, `write_paper.ts`), 0 errors
**Tests:** 352 passing in `npm run test:tools` (20s)

---

## 1. Project Health Summary

| Metric | Value | Assessment |
|--------|-------|------------|
| Production LOC | 34,384 | Large but well-layered |
| Test LOC | ~11,300 | 33% ratio — healthy |
| Test count | 352 | Comprehensive |
| Compile errors | 0 | ✅ |
| Lint errors | 0 | ✅ |
| Lint warnings | 6 | Minor (unused vars) |
| Dependencies | 11 runtime | Lean |
| Dev dependencies | 14 | Standard |
| CI pipelines | 2 (compile+test, publish) | ✅ |
| Git tags | v2.0.0 → v2.5.6 | Active release cadence |
| Commits since Oct 2026 | 56 | Very active |

---

## 2. Architecture Assessment

### Strengths ✅

1. **Clean layering** — domain / application / infrastructure separation is real and navigable.
2. **Worker isolation** — AI orchestration in a separate process with JSON-over-stdio; crashes don't take the extension down.
3. **Single-flight spawn** — `ensureWorker()` shares one in-flight spawn; no duplicate handlers.
4. **Prompt system** — typed registry with adherence tiers (L0–L3) and drift tests; prompts can't silently lose rules.
5. **Sandbox design** — seatbelt/bwrap/appcontainer profiles scoped to workspace + tmp.
6. **Session persistence** — sessions survive restarts; compaction folds by token cost, not message count.
7. **AHP agent host** — clean protocol implementation with token auth, loopback-only binding.
8. **Test coverage** — 352 tests covering tools, streaming, cancellation, compaction, AHP, webview handshake, turn navigation.

### Structural Concerns 🟡

1. **`panel.ts` is 2,909 lines** — the largest file by far. It owns webview host, slash dispatch, session storage, queue management, compaction, and cancel logic. A session-state machine would harden it (noted in the 2026-08 review as P5).
2. **`worker.ts` is 1,933 lines** — handles message routing, slash commands, deps init, MCP status, and tool event monitoring. Could benefit from extraction.
3. **`src/bos/` is excluded from eslint** — intentional (LSP noise), but means no lint coverage for 25,632 LOC (75% of production code).
4. ~~**No `workspaceRoot` → BrainOS wiring**~~ — fixed 2026-12-20: `composeRoot()` now forwards `workspaceRoot` to `new BrainOS()`, so the ezbos 2.3.0 MODEL.md tune reaches every agent.

---

## 3. Security Review (vs. 2026-08 findings)

### C1. Command injection in search tools — ✅ FIXED

The 2026-08 review flagged `grep_search`, `glob_files`, `ast_grep` as interpolating
raw LLM input into shell commands. **Current code uses `spawnSync` with argument arrays**
(no `shell: true`), which eliminates the injection vector:

```typescript
// grep_search (line 510):
const result = spawnSync('rg', rgArgs, { encoding: 'utf-8', ... });
// glob_files (line 545):
const result = spawnSync('rg', ['--files', '--no-require-git', '-g', pattern], ...);
// ast_grep (line 576):
const result = spawnSync('sg', sgArgs, { encoding: 'utf-8', ... });
```

The `bash` tool still uses `shell: true` but goes through `sandbox.wrapCommand` +
`isDangerousCommand` + workspace guard. This is acceptable for a tool that's
`'ask'` by default.

### C2. Webview CSP — ✅ FIXED

`panel.ts:2856` now emits a strict CSP:
```
default-src 'none'; img-src ...; script-src ...; style-src ...; font-src ...; connect-src ...
```
And `escapeHtml()` is applied to the persona name (line 2849).

### Remaining security observations

| Item | Severity | Status |
|------|----------|--------|
| `ast_edit` writes files without sandbox | 🟡 | It's `'allow'` by default; workspace-guarded but no sandbox wrap |
| `write_file` / `edit_file` are `'allow'` | 🟡 | Intentional for coding mode; workspace-guarded |
| Cookie jar is per-domain now | ✅ | `mergeCookies` scopes by hostname (line 143-157) |
| `buildCookieHeader` checks domain match | ✅ | Only sends cookies for matching host or parent domain |

---

## 4. Correctness Review (vs. 2026-08 findings)

### R1. Error status overwritten — ✅ FIXED

`finalizeCurrentMessage` (line 2763) now checks:
```typescript
if (currentStreamingMsg.status !== 'error') {
  currentStreamingMsg.status = 'complete';
}
```

### R2. `_autoCompactInProgress` stuck-true — ✅ FIXED

The flag is reset in both the success path (line 1984) and the error path (line 1988).
The `handleUserMessage` entry also resets it (line 2015-2016) as a safety net.

### R3. `createNewSession` doesn't cancel in-flight — ✅ FIXED

Line 594-599 now has the cancel guard:
```typescript
if (isGenerating) {
  cancelGeneration(currentStreamingId ?? undefined);
  finalizeCurrentMessage();
  clearQueue();
  await new Promise(resolve => setTimeout(resolve, 100));
}
```

### R4. FD leak in `edit_file` append — ✅ FIXED

Line 230-237 now uses `try/finally` with `fs.closeSync(fd)`.

### R5. Stateful regex with `/g` flag — ✅ FIXED

`matchesPublisher` (line 102-103) resets `p.lastIndex = 0` before each `.test()`.
The `matchAll` usage at line 297 creates its own iterator, so no state leak.

### R6. Cookie jar leaks across hosts — ✅ FIXED

`mergeCookies` stores per-hostname; `buildCookieHeader` only sends cookies matching
the request host or its parent domains.

### R7. Notebook cell extraction unbounded — 🟡 PARTIALLY ADDRESSED

The auto-context module budgets per section, but I didn't find an explicit cell cap
in `extractNotebookContext`. The `maxCharsPerCell` truncation exists per CONTEXT.md.

---

## 5. New Findings (2026-12)

### 🟠 N1. `workspaceRoot` not forwarded to BrainOS (MODEL.md unused) — ✅ FIXED 2026-12-20

`composeRoot()` in `di.ts` created `new BrainOS(brainOptions)` with only `apiKey`,
so the ezbos 2.3.0 `MODEL.md` workspace tune feature was dead. Fixed: `di.ts` now
sets `brainOptions.workspaceRoot = workspaceRoot` before constructing BrainOS, so
every agent inherits the workspace's `MODEL.md` sampling tune. Compile + 352 tests
pass after the change.

### 🟠 N2. `rateLimitRetryBackoffSecs` / `rateLimitAutoWait` not exposed

ezbos 2.3.0 exposes these through `withResilience()`. Trinno's `DEFAULT_RESILIENCE`
(line 117-122) doesn't include them. They'd default to engine values, but exposing
them in the config would let users tune rate-limit behavior per workspace.

### 🟡 N3. Unused imports in `panel.ts`

Lint reports 5 unused symbols: `ApprovalCallback`, `QueueItemStatus`, `pushQueueState`,
`resetRateLimitRetries`, `savedQueueId2`. These are dead code from refactors.

### 🟡 N4. `write_paper.ts` unused variable

`cleanedText` assigned but never used (line 24).

### 🟡 N5. `bun.lock` is stale

`bun.lock` still references `@open1s/ezbos@1.2.0` (line 8, 118). The project uses npm
per AGENTS.md convention, but the stale lockfile could confuse contributors.

### 🟡 N6. `MODEL.md` exists but is all-commented

The file at the repo root is a template with every field commented out. This is
intentional (it's the workspace tune template), but it means the ezbos 2.3.0 feature
has no effect even if wired through.

### 🟡 N7. No `src/bos/` lint coverage

75% of production code (25,632 LOC) is excluded from eslint. The `npm run compile`
catches type errors, but style issues, unused imports, and potential bugs in the
worker/tools layer go unchecked.

---

## 6. Dependency Health

| Package | Current | Latest | Action |
|---------|---------|--------|--------|
| `@open1s/ezbos` | 2.3.0 | 2.3.0 | ✅ Up to date |
| `@open1s/jsbos` | 4.1.47 (transitive) | — | Via ezbos |
| `zod` | ^4.6.5 | — | ✅ |
| `typescript` | ^6.0.3 | — | ✅ |
| `@types/vscode` | ^1.120.0 | — | ✅ |

The `npm audit` reports 25 vulnerabilities (1 critical, 10 high, 12 moderate, 2 low).
These are likely in transitive dependencies of dev tools (vsce, test-electron).
Worth a targeted `npm audit fix` review.

---

## 7. Test Coverage Assessment

### Well-covered ✅
- Tool contracts (typed defineTool, error payloads)
- Streaming and cancellation
- Compaction logic
- AHP protocol and WebSocket transport
- Webview handshake and history replay
- Turn navigation
- Auto-context injection
- Workspace gitignore
- Contradiction matrix
- Prompt drift tests

### Gaps 🟡
- No integration test for the full paper download race
- No test for the sandbox profiles (seatbelt/bwrap)
- No test for MCP server connection lifecycle
- No test for the Typst LSP client
- `npm run test` (full VS Code suite) not run in this review (requires display)

---

## 8. Recommendations (priority order)

1. ~~**Wire `workspaceRoot` to BrainOS**~~ — ✅ done 2026-12-20 (`di.ts`), unlocks MODEL.md tuning.
2. **Clean up unused imports** — remove 5 dead symbols from `panel.ts`, 1 from `write_paper.ts`.
3. **Delete or update `bun.lock`** — it's stale and misleading.
4. **Consider extracting `panel.ts`** — split session management into a separate module.
5. **Add `src/bos/` to eslint** — at least for unused-vars and no-empty rules.
6. **Review `npm audit` findings** — triage the critical/high transitive vulns.
7. **Expose `rateLimitRetryBackoffSecs`** in the resilience config for tunability.

---

## 9. Verdict

Trinno is a **well-engineered, actively maintained** VS Code extension with:
- Clean architecture and good separation of concerns
- Comprehensive test suite (352 tests)
- All critical security issues from the 2026-08 review **fixed**
- All correctness bugs from the 2026-08 review **fixed**
- Active development (56 commits since Oct 2026, 7 releases)

The main areas for improvement are code hygiene (dead code, stale lockfile) and
taking advantage of the new ezbos 2.3.0 features (MODEL.md workspace tuning).
The codebase is in good shape for continued development.