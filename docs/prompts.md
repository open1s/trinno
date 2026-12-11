# Prompt system

Every LLM prompt the extension sends is built in `src/bos/prompts/` and
registered with `definePrompt`. Nothing in `src/bos/prompts/` imports the
agent stack, so the whole prompt surface can be rendered, measured and asserted
without starting a model — that is what makes the drift test possible.

Run it with `npm run test:tools` (or `npx mocha --ui bdd dist/test/suite/prompt-contract.test.js`).

## The four adherence tiers

A rule is only as strong as the mechanism that enforces it. Each prompt records
the tiers it actually relies on (`meta.enforcedBy`), and the convention is to
**use the lowest tier that can actually enforce the rule**:

| Tier | Mechanism | Example |
| --- | --- | --- |
| **L0** | Machine-enforced: tool parameter schemas, parser shapes, code guards | `update_goal` only accepts `complete`/`blocked`; the incremental writer owns file writes, so the prompt must not call `write_file` |
| **L1** | A short, non-negotiable invariant block injected into every prompt of a kind (`CORE_INVARIANTS`, `DATA_INVARIANTS`, `PROBE_INVARIANTS`) | evidence, no fabrication, tool truth, bounded failure |
| **L2** | Runtime validation of the model output: the caller parses it and can repair once, then fail loudly | the extractor JSON schemas, the `===SCOPE===` planner split |
| **L3** | Drift test (`src/test/suite/prompt-contract.test.ts`) — fails when a prompt loses a section, an invariant, a declared JSON key, a named tool, or grows past its budget | every registered prompt |

A prompt-only rule (L1 alone) is a weaker promise than a parsed one (L2). If a
rule can be checked by code, check it there and let the prompt say what to do
rather than being the only defence.

## Invariant sets

| Set | Used by | Rules |
| --- | --- | --- |
| `core` | system, task, writer, planner, prose extractors | evidence traceable to a tool result / file / URL; no fabrication; tool truth; stop after two failed attempts and report the error |
| `data` | JSON extractors | no invented values (`null` + a note instead); every value traceable; **the exact declared JSON shape, with the shape rule last** so format is the model's final instruction |
| `probe` | context-capacity self-test | answer the unrelated question directly; do not behave like an agent (the full contract would falsify the measurement) |

Invariants are appended by `withInvariants()` under the heading
`### NON-NEGOTIABLE INVARIANTS`, which is the marker the drift test greps for.

## Inventory

| id | kind | enforced by | file | purpose |
| --- | --- | --- | --- | --- |
| `agent.artemis` | system | L0/L1/L2/L3 | `src/bos/agents/common-agent.ts` | shared ARTEMIS identity |
| `agent.triz` | system | L1/L3 | `src/bos/infrastructure/ai/triz_ai_agent.ts` | TRIZ expert |
| `chat.autoresearch` | task | L1/L3 | `src/bos/worker.ts` | /auto iteration |
| `chat.compact.summary` | task | L1/L3 | `src/bos/worker.ts` | conversation compaction — BSH's checkpoint instruction, transcript first |
| `chat.goal` | task | L0/L1/L3 | `src/bos/worker.ts` | active-goal state machine |
| `chat.incremental.bootstrap` | writer | L0/L1/L3 | `src/chat/incremental_writer.ts` | first section |
| `chat.incremental.continue` | writer | L0/L1/L3 | `src/chat/incremental_writer.ts` | next section |
| `chat.methodology` | system | L1/L3 | `src/bos/worker.ts` | pipeline + rules contract, work modes (research/code/design), run budget rendered from the `[agent]` shape |
| `chat.paper.instructions` | writer | L1/L3 | `src/chat/write_paper.ts` | paper instruction block |
| `chat.paper.once` | writer | L1/L3 | `src/bos/worker.ts` | host-triggered paper workflow |
| `chat.persona.fallback` | system | L1/L3 | `src/bos/worker.ts` | default identity |
| `extractor.scurve.data` | extractor | L1/L2/L3 | `src/bos/infrastructure/s_curve/ai_data_extractor.ts` | S-curve data extraction |
| `extractor.scurve.estimate` | extractor | L1/L2/L3 | `src/bos/infrastructure/s_curve/ai_estimator.ts` | S-curve parameter fit |
| `extractor.summarizer` | extractor | L1/L3 | `src/bos/infrastructure/search/ai_summarizer.ts` | document summarisation |
| `extractor.trl` | extractor | L1/L2/L3 | `src/bos/infrastructure/triz/trl_assessor.ts` | TRL assessment |
| `planner.autoresearch.scope-eval` | planner | L0/L1/L2/L3 | `src/bos/slash-commands/auto.ts` | scope.md + eval.md |
| `probe.context.historian` | task | L1/L3 | `src/bos/slash-commands/ping.ts` | context-capacity self-test |
| `subagent.system` | system | L0/L1/L3 | `src/bos/infrastructure/subagent-manager.ts` | spawned subagents |
| `task.triz.contradiction` | task | L1/L3 | `src/bos/slash-commands/contradiction.ts` | /contradiction analysis |

## Compaction checkpoint

`chat.compact.summary` is BSH's summarizer contract, ported verbatim
(`crates/agent/src/agent/context.rs`, `COMPACTION_INSTRUCTION`): a fixed
eight-section checkpoint — Primary Request and Intent, Key Technical Concepts,
Files and Code, Errors and Fixes, Pending Jobs, Current Work, Next Step,
Critical Context — replacing the earlier free-form "7-phase markdown summary".
The request is composed the way BSH composes it: the digest of the folded span
(`renderCompactDigest`, one `[role] text` line per message), then `---`, then
the instruction, because the instruction condenses "the conversation ABOVE".

Two consequences worth knowing when editing this prompt:

- reasoning is not part of the digest. BSH keeps raw reasoning turn-local and
  never feeds it to the summarizer, so `buildCompactTranscript` sends words only.
- an inherited checkpoint goes *into* the digest, framed as BSH frames it
  (`COMPACT_CHECKPOINT_PREAMBLE` + `<compacted-summary>`), not into the system
  prompt: the instruction's last rule tells the model not to copy a prior
  `<compacted-summary>` forward verbatim, and that rule can only bind on text
  the summarizer can see.

## Runtime facts in prompts

A prompt must never assert a number the engine can change. `chat.methodology`
takes a `RunBudget` (`maxSteps`, `toolOutputCap`, `contextBudget`, `maxTokens`)
and generates its `## Run Budget (this turn)` block from it; `worker.ts` passes
the effective `[agent]` shape it hands to `AgentFactory.create()`, so the model
plans against the same limits the run is capped by. The builder defaults to
`DEFAULT_RUN_BUDGET` when no shape is given, and
`src/test/suite/prompt-contract.test.ts` renders two different shapes to prove
the block follows its input (and that the old hard-coded "100K chars" claim
cannot come back).

The same rule covers the tool offer: the request advertises a subset of the
registered tools, so the prompt says a missing tool is still callable by name and
`find_tool` finds one the model cannot name — instead of teaching it to report a
tool as unavailable.

## Work modes

`chat.methodology` routes every request to one of three modes before the first
tool call, and each mode carries its own loop, artifact and proof of done:

| Mode | Loop | Artifact | Proof |
| --- | --- | --- | --- |
| Research | scope → evidence → analysis → synthesis → deliverable | phase `.md`/`.typ` | cited sources, read back |
| Code | locate → read region and callers → smallest edit → run the repo's check | the diff | the command that ran and its output |
| Design | constraints → 2–3 options with trade-offs → one spec → prototype → review | spec + runnable prototype | the review rubric, line by line |

The research pipeline (`01_Discover` … `08_AutoResearch`) is unchanged and still
the mode research runs in; `## Coding` and `## Design` carry the rules the old
research-only text was missing — read before writing, smallest sufficient change,
file work through file tools rather than shell rewrites, the repo's own check
before "done", options with trade-offs rather than a single guess, a spec with
states and failure modes, and a self-review that names the weakest point.

## Code comment policy

The code-generation contract is shared across the main chat's `chat.methodology`
prompt and the ARTEMIS agent's `agent.artemis` prompt:

- Prefer self-explanatory code. Comments add value only when they explain
  non-obvious intent, design trade-offs, invariants, constraints, complex
  algorithm reasoning or safety contracts.
- Do not narrate code, restate identifiers or obvious operations, or add
  decorative / boilerplate comments.
- Preserve required public API documentation and accurate Rust-style
  `// SAFETY:` explanations where applicable.
- During review, inspect changed comments for narration, redundancy, stale
  claims and contradictions. Report only issues that materially harm clarity
  or correctness; preserve useful documentation and do not request unrelated
  cleanup.
- This is not a comment-count target or a blanket ban. A useful comment stays;
  an uninformative comment does not become mandatory just because a reviewer
  prefers more documentation.

The prompt drift suite asserts both generation and review rules, and rejects
the former blanket `No code comments unless asked` rule.

## Changing a prompt

1. Edit the builder in `src/bos/prompts/<area>.ts`; prefer `composePrompt({role, mission, body, outputContract})` so the skeleton stays fixed (role → `## Mission` → body → `## Output Contract` → invariants).
2. Keep the registry metadata honest: `requiredSections` (headings that must survive), `jsonKeys` (every key the caller parses), `namesTools` (every tool the prompt tells the model to call), `maxChars` (the budget), `sampleArgs` (so the test can render a parameterised prompt), `usedBy` (the call site).
3. Bump `PROMPT_VERSION` when prompt bodies change.
4. `npm run compile && npm run test:tools`.

## What the drift test enforces

- every id in `EXPECTED_IDS` is registered — a prompt cannot be deleted silently;
- every prompt declares an enforcement tier including `L3`, plus a `usedBy` and a budget;
- the declared invariant set is present verbatim;
- every `requiredSections` heading is present;
- every `jsonKeys` entry is named in the prompt;
- every `namesTools` entry exists as a real `defineTool()` name **and** is named in the prompt (this is how two prompts were caught telling the model to use TRIZ tools they never named);
- every fenced ```json``` example parses after interpolation;
- no `TODO`/`FIXME`/`XXX`/`lorem ipsum` placeholder ships;
- the rendered prompt fits `maxChars`;
- every registered id is documented in this file.

## Deliberate exclusions

- `getLanguagePrompt()` in `src/bos/domain/shared/i18n.ts` is a one-line locale
  directive appended by code to every localised agent call — it is L0 by
  construction, not a behaviour prompt.
- Webview UI strings in `src/chat/webview/` are user interface copy, not model
  input.
