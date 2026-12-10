# ezbos 2.x idiom guide (trinno)

How trinno talks to `@open1s/ezbos` ^2.1.0 (which wraps `@open1s/jsbos`
^4.1.27) / `zod` ^4.6.5. Conventions are enforced by
`src/test/suite/typed-tools.test.ts` and the scripts below.

**Import from `@open1s/ezbos` only.** ezbos 2.1.0 re-exports the jsbos
primitives a program needs (`ConfigLoader`, `McpClient`, `Memory`, `Goal`,
`SessionManager`, `estimateTokens`, `initTracing`, `version`, …), so `src/`
declares no `@open1s/jsbos` import of its own — the package is not a
dependency of trinno, and reaching into it would break the moment ezbos
moves to another jsbos major.

## Tool definition: typed `defineTool` (required)

Every tool uses the object form. The legacy builder
(`defineTool('name','desc').param()/required().handle()`) is banned — the contract
test greps `src/bos/infrastructure/http/*_tools.ts` for `.param(`, `.required(`, `.handle(`.

```ts
import { defineTool, ok, err } from '@open1s/ezbos';
import { z } from 'zod';

const tool = defineTool({
  name: 'websearch',
  description: '…what the model should know before calling…',
  parameters: z.object({ query: z.string().min(1), maxResults: z.number().int().min(1).max(10) }),
  execute: async ({ query, maxResults }) => { … return ok({ … }); },
});
```

Rules learned across the migration (39 sites, 9 files):

- **Enums, not prose.** Type-like params use `z.enum([...])` so the generated JSON
  Schema lists allowed values (`memory_store.type`, `triz_*` action/target, todo status/priority).
- **Keep domain rules in `execute`, returning their original shapes.** Friendly checks that
  are *policies* (one `in_progress` todo, update_goal complete/blocked gate, 3-strike blocked
  audit) stay as code so their exact messages survive; pure type/range validation moves to zod.
- **`.loose()` when runtime-only keys must survive parsing.** `z.object` strips unknown keys;
  bash needs `__call_id__` (tests pass it; nothing in ezbos injects it). `parameters:
  z.object({command, timeout}).loose()` keeps it in `parsed.data` while the model-facing
  schema still declares only `command`/`timeout`.
- **`.describe(...)` carries prompt docs** that legacy `.required(name, type, text)` had.
- **`exactOptionalPropertyTypes`**: omit optional execute-fields with
  `...(x !== undefined ? { x } : {})` instead of `{ x: x }`.

### Error contract (runtime, not throw)

ezbos `defineTool` wraps the callback (`node_modules/@open1s/ezbos/dist/tool.js`):
`def.parameters.safeParse(args)` fails → **returns** the string `'Error: tool "name" received invalid arguments: …'`;
`execute` returning `err({error})` → `'Error: tool "name" failed: …'`; `ok(data)` → JSON string.
Tests must assert the returned string, never `expect(fn).to.throw`.

### Cancellation

Typed defs declare `cancelable: true` + `onCancel: (callId) => …` (ezbos surfaces them as
`cancelable`/`cancelCallback` on the tool object). Call-id-scoped work (bash background jobs)
kills only that process group.

## Agents

- Builder methods are camelCase: `withModel/withBaseUrl/withApiKey/withSystemPrompt/
  withTemperature/withMaxTokens/withTimeout/withApiMode/withReasoningEffort/withTools/
  withHooks/withPlugins/withMcpProcess/withMcpHttp/withSkills/withResilience` (snake_case
  `with_*` is deprecated — zero usages may remain in `src/`).
- Every builder gets `withResilience({circuitBreakerMaxFailures:5, circuitBreakerCooldownSecs:30,
  rateLimitCapacity:120, rateLimitWindowSecs:60, rateLimitMaxRetries:3})` via
  `src/bos/infrastructure/agent-factory.ts` `DEFAULT_RESILIENCE`.
- Streaming: `for await (const ev of agent.streamEvents(prompt, {signal}))`
  (`src/bos/infrastructure/ai/streaming.ts`) — exactly one terminal done/error; partial text
  is returned, zero-text errors rethrow; pass `{ signal }` only when defined (TS2379).
- Structured errors: `src/bos/worker.ts` `errorPayload(err)` attaches `code` from
  `EzbosError` (CONFIGURATION|TOOL_EXECUTION|INVALID_ARGUMENTS|STREAM_ERROR|CANCELLED|TIMEOUT).

## What 2.1.0 (jsbos 4.1.27) changed under us

Nothing trinno relied on moved, but three differences matter when reading the
code:

- `BrainOS.stop()` now closes the Zenoh bus (`bus.close()`), clears the session
  and marks the instance stopped. A stopped BrainOS is dead — create a new one
  instead of restarting it — and it no longer keeps the process pinned open.
  Both shutdown paths already call it, so nothing had to change:
  `src/bos/main.ts` (`await deps.brain.stop()`) and
  `AgentFactory.dispose()` in `src/bos/infrastructure/agent-factory.ts`.
- The builder gained jsbos-4 knobs trinno does not use yet: `withMaxRetries`,
  `withParallelToolCalls`, `withFallback`, `withPlanTool`, `withBash`,
  `withGoalTools`, `withJobTools`, `withMemory`, `withSkillCatalogue`,
  `deferTool(Prefix)`, `withPromptSection`, `registerSkill`. Adopt one only with
  a test that pins its behaviour; `DEFAULT_RESILIENCE` stays the single place
  the shared resilience settings live.
- **Adopted in 2.2.0** (see `src/bos/infrastructure/agent-run-options.ts`):
  `withMaxSteps`, `withToolOutputCap`, `withContextBudget`. The engine stops a
  run after 10 ReAct steps and caps nothing per tool result, which ends a
  research turn mid-task and lets one paper dump crowd out the rest of the run.
  `worker.ts` merges `[agent] max_iterations`, `tool_output_cap`,
  `context_budget` and `max_output_tokens` over `DEFAULT_CHAT_RUN_SHAPE`
  (100 steps / 16 000 chars / budget off / 16 384 output tokens) and passes the
  result to `AgentFactory.create()`, which applies exactly the keys it is given —
  a caller that passes none (compaction, summariser, TRIZ assessor) keeps the
  engine's own ceilings for all three. Pinned by
  `src/test/suite/tool-offer.test.ts`.
- **Tool offer is readable.** `Agent.modelToolDefinitions()` /
  `withheldTools()` expose the per-request array jsbos 4.1.36 rebuilds, so
  `describeToolOffer()` (`src/bos/infrastructure/ai/tool-offer.ts`) can say what
  was withheld, and `/context` prints it. Hosted entries the engine adds
  (`find_tool`, provider `web_search`) are reported separately — they are not
  registered tools.
- `QueryableServer` no longer caches a handler on the object; `stop()` on
  subscriber/queryable now aborts the handler task. New run-shape helpers on
  `Agent` (`compactNow`, `planItems`/`setPlan`, `steer`, `addLiveTool`,
  `toolDefinitions`, `messages`, `addMessage`) are available if a screen needs
  them.

## Tooling gotchas

- npm in this repo needs `--cache /tmp/npm-trinno-cache` (home cache is root-owned, EPERM).
- ezbos 2.0.1 shipped an extensionless relative import in a `type:module`
  package (`dist/tool.js`: `from './errors'`); `scripts/fix-ezbos-imports.mjs`
  (postinstall) appended `.js`. **2.1.0 fixed it upstream** — the shim is now a
  no-op that only guards an accidental install of an older release. Keep it
  idempotent.
- Tests: `npm run compile` first (`dist/test` is wiped by compile), then
  `npm run test:tools` runs the whole tool-contract suite (typed-tools + worker errorPayload +
  tool-cancel + background-e2e). For a single file:
  `TRINNO_LOG_DIR=/tmp/trinno-logs npx mocha --timeout 20000 dist/test/suite/<file>.js`
  (default mocha timeout is 2000ms; bash-timeout tests wait 5s+; `--exit` needed when a
  suite imports `bos/worker`).
