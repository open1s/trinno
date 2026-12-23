import * as assert from 'assert';

import { describeToolOffer, formatToolOffer } from '../../bos/infrastructure/ai/tool-offer.js';
import { parseAgentRunOptions } from '../../bos/infrastructure/agent-run-options.js';
import { DEFAULT_CHAT_MAX_TOKENS, DEFAULT_CHAT_RUN_SHAPE } from '../../bos/infrastructure/agent-factory.js';

describe('describeToolOffer', () => {
  it('splits registered from advertised and reports what was withheld', () => {
    // The jsbos 4.1.36 shape captured from a live agent: the registered array is
    // complete, the advertised array is the per-request subset.
    const offer = describeToolOffer({
      toolDefinitions: () => [{ name: 'a', description: 'x' }, { name: 'b' }, { name: 'c' }],
      modelToolDefinitions: () => [{ name: 'a' }, { name: 'c' }],
      withheldTools: () => ['b'],
    });
    assert.deepStrictEqual(offer.registered, ['a', 'b', 'c']);
    assert.deepStrictEqual(offer.advertised, ['a', 'c']);
    assert.deepStrictEqual(offer.withheld, ['b']);
    assert.deepStrictEqual(offer.hosted, []);
    assert.ok(offer.advertisedBytes > 0);
  });

  it('reports engine-added entries separately instead of as Trinno tools', () => {
    // Captured after `deferTool('probe2')` on a live 2.2.0 agent: the engine
    // adds its own `find_tool` once the set is large.
    const offer = describeToolOffer({
      toolDefinitions: () => ['probe0', 'probe1', 'probe2', 'probe3'].map((name) => ({ name })),
      modelToolDefinitions: () => ['find_tool', 'probe0', 'probe1', 'probe3'].map((name) => ({ name })),
      withheldTools: () => ['probe2'],
    });
    assert.deepStrictEqual(offer.advertised, ['probe0', 'probe1', 'probe3']);
    assert.deepStrictEqual(offer.hosted, ['find_tool']);
    assert.deepStrictEqual(offer.withheld, ['probe2']);
  });

  it('derives withheld from the difference when the engine has no withheldTools()', () => {
    // An older ezbos exposes only the two definition arrays.
    const offer = describeToolOffer({
      toolDefinitions: () => [{ name: 'a' }, { name: 'b' }],
      modelToolDefinitions: () => [{ name: 'b' }],
    });
    assert.deepStrictEqual(offer.withheld, ['a']);
  });

  it('accepts a started agent whose accessors are plain data', () => {
    const junk = ['not-an-object', { name: 7 }, { name: 'ok' }] as any;
    const offer = describeToolOffer({ toolDefinitions: () => junk });
    assert.deepStrictEqual(offer.registered, ['ok']);
    assert.deepStrictEqual(offer.advertised, ['ok']);
    assert.deepStrictEqual(offer.withheld, []);
  });

  it('survives an agent that throws or is missing', () => {
    const throwing = describeToolOffer({
      toolDefinitions: () => {
        throw new Error('not started');
      },
    });
    assert.deepStrictEqual(throwing.registered, []);
    const missing = describeToolOffer(undefined);
    assert.deepStrictEqual(missing.registered, []);
    assert.deepStrictEqual(missing.withheld, []);
  });

  it('formats one line with the engine-added entries named', () => {
    const line = formatToolOffer({
      registered: ['a', 'b'],
      advertised: ['a'],
      hosted: ['find_tool'],
      withheld: ['b'],
      registeredBytes: 200,
      advertisedBytes: 120,
    });
    assert.match(line, /2 registered/);
    assert.match(line, /1 advertised/);
    assert.match(line, /1 withheld/);
    assert.match(line, /120 chars of schema/);
    assert.match(line, /engine adds `find_tool`/);
  });
});

describe('parseAgentRunOptions', () => {
  it('forwards the keys [agent] sets', () => {
    const options = parseAgentRunOptions({
      max_iterations: 60, tool_output_cap: 4000, context_budget: 120_000,
    });
    assert.deepStrictEqual(options, { maxSteps: 60, toolOutputCap: 4000, contextBudget: 120_000 });
  });

  it('forwards nothing when the block is absent, leaving the worker defaults in charge', () => {
    assert.deepStrictEqual(parseAgentRunOptions(undefined), {});
    assert.deepStrictEqual(parseAgentRunOptions({}), {});
  });

  it('reads 0 as "not set" for the ceilings where 0 has no documented meaning', () => {
    const options = parseAgentRunOptions({ max_iterations: 0, tool_output_cap: 0 });
    // max_iterations = 0 would stop a run before its first step, and ezbos
    // documents no meaning for a 0 tool-output cap, so both read as "not set"
    // and Trinno's own defaults (100 steps, 16 000 chars) stay in force.
    assert.strictEqual(options.maxSteps, undefined);
    assert.strictEqual(options.toolOutputCap, undefined);
  });

  it('keeps 0 for the ceiling ezbos documents as "off"', () => {
    assert.strictEqual(parseAgentRunOptions({ context_budget: 0 }).contextBudget, 0);
  });

  it('clamps out-of-range values and ignores junk', () => {
    const options = parseAgentRunOptions({
      max_iterations: 999_999, tool_output_cap: -5, context_budget: 'nope',
    });
    assert.strictEqual(options.maxSteps, 1000);
    assert.strictEqual(options.toolOutputCap, undefined);
    assert.strictEqual(options.contextBudget, undefined);
  });

  it('only overrides the output ceiling for a positive value', () => {
    assert.strictEqual(parseAgentRunOptions({ max_output_tokens: 8192 }).maxTokens, 8192);
    // 0 would cap every answer at nothing; it must read as "leave it alone".
    assert.strictEqual(parseAgentRunOptions({ max_output_tokens: 0 }).maxTokens, undefined);
    assert.strictEqual(parseAgentRunOptions({}).maxTokens, undefined);
  });

  it('forwards max_retries, keeping 0 as "no retries"', () => {
    assert.strictEqual(parseAgentRunOptions({ max_retries: 3 }).maxRetries, 3);
    // 0 is meaningful here — "do not retry" — so it is forwarded, not dropped.
    assert.strictEqual(parseAgentRunOptions({ max_retries: 0 }).maxRetries, 0);
    assert.strictEqual(parseAgentRunOptions({}).maxRetries, undefined);
  });

  it('clamps max_retries and ignores junk', () => {
    assert.strictEqual(parseAgentRunOptions({ max_retries: 999 }).maxRetries, 10);
    assert.strictEqual(parseAgentRunOptions({ max_retries: -1 }).maxRetries, 0);
    assert.strictEqual(parseAgentRunOptions({ max_retries: 'nope' }).maxRetries, undefined);
  });

  it('parses [[agent.fallback]] entries, dropping incomplete ones', () => {
    const options = parseAgentRunOptions({
      fallback: [
        { base_url: 'http://a/v1', model: 'm-a', api_key: 'ka' },
        { base_url: 'http://b/v1', model: 'm-b' },
        { base_url: 'http://c/v1' }, // no model → dropped
        { model: 'm-d' }, // no base_url → dropped
        'junk', // not an object → dropped
      ],
    });
    assert.deepStrictEqual(options.fallbacks, [
      { baseUrl: 'http://a/v1', model: 'm-a', apiKey: 'ka' },
      { baseUrl: 'http://b/v1', model: 'm-b' },
    ]);
  });

  it('leaves fallbacks unset when the block is absent or empty', () => {
    assert.strictEqual(parseAgentRunOptions({}).fallbacks, undefined);
    assert.strictEqual(parseAgentRunOptions({ fallback: [] }).fallbacks, undefined);
  });

  it('parses a single [agent.fallback] table as one entry', () => {
    const options = parseAgentRunOptions({ fallback: { base_url: 'http://a/v1', model: 'm-a' } });
    assert.deepStrictEqual(options.fallbacks, [{ baseUrl: 'http://a/v1', model: 'm-a' }]);
  });
});

describe('DEFAULT_CHAT_RUN_SHAPE', () => {
  it('carries the answer ceiling the factory actually sends', () => {
    // The prompt and `/context` state these numbers, so the shape the worker
    // spreads must already hold the effective value rather than leaving the
    // ceiling implicit while `buildAgent` fills in 16 384.
    assert.strictEqual(DEFAULT_CHAT_RUN_SHAPE.maxTokens, DEFAULT_CHAT_MAX_TOKENS);
    const effective = { ...DEFAULT_CHAT_RUN_SHAPE, ...parseAgentRunOptions({}) };
    assert.strictEqual(effective.maxTokens, DEFAULT_CHAT_MAX_TOKENS);
    assert.strictEqual(effective.maxSteps, 100);
    assert.strictEqual(effective.toolOutputCap, 16_000);
    assert.strictEqual(effective.contextBudget, 0);
  });
});
