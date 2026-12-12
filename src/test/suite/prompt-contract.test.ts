import { describe, it } from 'mocha';
import * as fs from 'fs';
import * as path from 'path';
import { strict as assert } from 'assert';
import {
  INVARIANT_MARKER,
  INVARIANT_SETS,
  PROMPT_VERSION,
  estimateTokens,
} from '../../bos/prompts/contract.js';
import { listPrompts, promptIds } from '../../bos/prompts/registry.js';
import '../../bos/prompts/index.js';
import { buildMethodologyPrompt, type RunBudget } from '../../bos/prompts/system.js';
import { buildCommonAgentContent } from '../../bos/prompts/agents.js';
import { COMPACT_INSTRUCTION, buildCompactSummaryPrompt } from '../../bos/prompts/writing.js';

/**
 * Every prompt surface that must exist. If a prompt is deleted or renamed
 * without updating this list the suite fails — that is the anti-drift tripwire.
 */
const EXPECTED_IDS = [
  'chat.persona.fallback',
  'chat.methodology',
  'chat.goal',
  'chat.autoresearch',
  'chat.paper.once',
  'subagent.system',
  'agent.artemis',
  'agent.triz',
  'task.triz.contradiction',
  'extractor.scurve.data',
  'extractor.scurve.estimate',
  'extractor.summarizer',
  'extractor.trl',
  'chat.paper.instructions',
  'chat.incremental.continue',
  'chat.incremental.bootstrap',
  'chat.compact.summary',
  'planner.autoresearch.scope-eval',
  'probe.context.historian',
];

describe('prompt contract (drift guards)', () => {
  const entries = listPrompts();

  it('registers every expected prompt id (no silent removal)', () => {
    assert.ok(PROMPT_VERSION.length > 0, 'PROMPT_VERSION must be set');
    for (const id of EXPECTED_IDS) {
      assert.ok(promptIds().includes(id), 'prompt not registered: ' + id);
    }
  });

  it('documents every registered prompt in docs/prompts.md', () => {
    const doc = fs.readFileSync(path.join(__dirname, '../../../docs/prompts.md'), 'utf-8');
    for (const id of promptIds()) {
      assert.ok(doc.includes(id), 'prompt missing from docs/prompts.md: ' + id);
    }
  });
  it('declares an enforcement tier and a call site for every prompt', () => {
    for (const { meta } of entries) {
      assert.ok(meta.enforcedBy.length > 0, meta.id + ': no enforcement mechanism declared');
      assert.ok(meta.enforcedBy.includes('L3'), meta.id + ': not covered by a drift test');
      assert.ok(meta.usedBy.trim().length > 0, meta.id + ': usedBy is empty');
      assert.ok(meta.maxChars > 0, meta.id + ': missing char budget');
      assert.ok(meta.requiredSections.length > 0, meta.id + ': no anti-drift anchors');
    }
  });

  /** Real tool names straight from the defineTool() definitions. */
  function realToolNames(): Set<string> {
    const dir = path.join(__dirname, '../../../src/bos/infrastructure/http');
    const names = new Set<string>();
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('_tools.ts')) continue;
      const source = fs.readFileSync(path.join(dir, file), 'utf-8');
      for (const m of source.matchAll(/name:\s*'([a-z_0-9]+)'/g)) names.add(m[1]!);
    }
    return names;
  }

  it('only names tools that actually exist', () => {
    const defined = realToolNames();
    assert.ok(defined.size > 20, 'expected to discover the tool definitions, found ' + defined.size);
    for (const { meta, build } of entries) {
      const text = build(...((meta.sampleArgs ?? []) as any[]));
      for (const tool of meta.namesTools ?? []) {
        assert.ok(defined.has(tool), meta.id + ' names a tool that does not exist: ' + tool);
        assert.ok(text.includes(tool), meta.id + ' declares ' + tool + ' but never names it in the prompt');
      }
    }
  });
  for (const { meta, build } of entries) {
    it(meta.id + ' — invariants, sections, budget, contracts', () => {
      const text = build(...((meta.sampleArgs ?? []) as any[]));
      assert.ok(text.trim().length > 0, 'rendered prompt is empty');

      // L1 — the declared invariant block must survive verbatim.
      assert.ok(text.includes(INVARIANT_MARKER), 'missing the ' + INVARIANT_MARKER + ' block');
      for (const line of INVARIANT_SETS[meta.invariants].split('\n')) {
        assert.ok(
          text.includes(line.slice(0, 48)),
          'invariant dropped: ' + line.slice(0, 48) + '…',
        );
      }

      // Anti-drift anchors — the headings that carry the contract.
      for (const section of meta.requiredSections) {
        assert.ok(text.includes(section), 'missing required section: ' + section);
      }

      // L0/L2 — every key the caller parses must be named in the prompt.
      for (const key of meta.jsonKeys ?? []) {
        assert.ok(text.includes(key), 'missing declared json key: ' + key);
      }

      // Every fenced JSON example must actually parse once interpolated.
      const fenced = /```json\n([\s\S]*?)```/g;
      let match: RegExpExecArray | null;
      while ((match = fenced.exec(text)) !== null) {
        try {
          JSON.parse(match[1]!);
        } catch (e) {
          assert.fail('json example in ' + meta.id + ' does not parse: ' + (e as Error).message);
        }
      }

      // Placeholder text must never ship.
      assert.ok(!/\b(TODO|FIXME|XXX|lorem ipsum)\b/i.test(text), 'placeholder text left in prompt');

      // Budget — stops prompt bloat from sneaking in unnoticed.
      assert.ok(
        text.length <= meta.maxChars,
        meta.id + ' is ' + text.length + ' chars (' + estimateTokens(text) + ' tokens), budget ' + meta.maxChars,
      );
    });
  }
});

describe('code comment policy — generation and review', () => {
  const methodology = buildMethodologyPrompt('');
  const artemis = buildCommonAgentContent();

  it('requires self-explanatory code and comments with information value', () => {
    for (const prompt of [methodology, artemis]) {
      for (const rule of [
        'self-explanatory code',
        'non-obvious intent',
        'complex algorithm reasoning',
        'do not narrate code',
        'decorative/boilerplate comments',
        'public API docs',
        '`// SAFETY:` explanations',
      ]) {
        // The sentence opens with the rule, so the prompt capitalises it while the
        // rule here is written the way the policy reads mid-sentence — and the
        // prompt writes `API` and `SAFETY` in caps. The claim is what the test is
        // about, not the case it is printed in.
        assert.ok(
          prompt.toLowerCase().includes(rule.toLowerCase()),
          'comment policy missing: ' + rule,
        );
      }
    }
  });

  it('checks changed comments during review without demanding unrelated cleanup', () => {
    for (const prompt of [methodology, artemis]) {
      assert.ok(prompt.includes('stale claims or contradictions'), 'review must catch stale or contradictory comments');
      assert.ok(prompt.includes('materially harm clarity or correctness'), 'only material comment issues should be reported');
      assert.ok(prompt.includes('do not request unrelated comment cleanup'), 'review must preserve scope');
    }
  });

  it('does not retain the blanket ban on comments', () => {
    assert.ok(!artemis.includes('No code comments unless asked'));
  });
});

/**
 * The methodology prompt is the one place that tells the model what one run may
 * spend. It used to hard-code "100K chars per call" long after the engine's real
 * cap had become a configurable 16 000, so these tests pin the rendering to the
 * shape the worker actually passes in.
 */
describe('chat.methodology — run budget is rendered, not hard-coded', () => {
  const render = (b: RunBudget) => buildMethodologyPrompt('', b);

  it('states the steps, tool-result cap and answer ceiling it was given', () => {
    const text = render({ maxSteps: 42, toolOutputCap: 12_345, contextBudget: 0, maxTokens: 8_192 });
    assert.ok(text.includes('Steps: 42 ReAct steps'), 'step budget not rendered');
    assert.ok(text.includes('at most 12345 characters'), 'tool-result cap not rendered');
    assert.ok(text.includes('at most 8192 output tokens'), 'answer ceiling not rendered');
  });

  it('describes history ageing according to the context budget', () => {
    const on = render({ maxSteps: 100, toolOutputCap: 16_000, contextBudget: 60_000 });
    assert.ok(on.includes('aged at ~60000 tokens'), 'ageing budget not rendered');
    const off = render({ maxSteps: 100, toolOutputCap: 16_000, contextBudget: 0 });
    assert.ok(off.includes('not aged by the engine'), 'disabled ageing not described');
  });

  it('falls back to the engine answer ceiling when max_output_tokens is unset', () => {
    const text = render({ maxSteps: 100, toolOutputCap: 16_000, contextBudget: 0 });
    assert.ok(text.includes("the engine's own output ceiling"), 'unset ceiling not described');
  });

  it('carries no stale hard-coded cap', () => {
    const text = render({ maxSteps: 100, toolOutputCap: 16_000, contextBudget: 0 });
    assert.ok(!/100K chars/.test(text), 'the removed 100K claim is back');
    assert.ok(!/10 ReAct steps/.test(text), 'the engine default leaked back in');
  });
});

/**
 * `chat.compact.summary` is BSH's summarizer contract
 * (`crates/agent/src/agent/context.rs`, `COMPACTION_INSTRUCTION`). The request
 * shape matters as much as the text: the instruction condenses "the
 * conversation ABOVE", so the transcript has to precede it, with `---` between
 * the two exactly as BSH's `compact_now` builds the prompt.
 */
describe('chat.compact.summary — BSH checkpoint contract', () => {
  const digest = '[user] 分析固态电池界面稳定性\n[assistant] 已提取 12 个 S 曲线数据点';

  it('sends the transcript first, then the separator, then the instruction', () => {
    const text = buildCompactSummaryPrompt(digest);
    assert.ok(text.startsWith(digest), 'the transcript must come first');
    assert.ok(text.includes('\n\n---\n\n' + COMPACT_INSTRUCTION), 'the instruction must close the request');
  });

  it('asks for a fixed eight-section checkpoint, every section named', () => {
    const text = buildCompactSummaryPrompt(digest);
    for (const section of [
      '## Primary Request and Intent',
      '## Key Technical Concepts',
      '## Files and Code',
      '## Errors and Fixes',
      '## Pending Jobs',
      '## Current Work',
      '## Next Step',
      '## Critical Context',
    ]) {
      assert.ok(text.includes(section), 'checkpoint section missing: ' + section);
    }
    assert.ok(text.includes('never drop a section'), 'the no-dropped-section rule is gone');
    assert.ok(text.includes('"(none)"'), 'the empty-section marker is gone');
  });

  it('tells the summarizer how to merge a prior checkpoint it can actually see', () => {
    // The rule only binds on text in the digest, which is why an inherited
    // summary travels inside it (`renderCompactDigest`) and not in the system
    // prompt.
    const text = buildCompactSummaryPrompt('[user] <compacted-summary>earlier work</compacted-summary>');
    assert.ok(text.includes('If the conversation already contains a <compacted-summary> block'));
    assert.ok(text.includes('merge newer information into a single consolidated summary'));
  });
});
