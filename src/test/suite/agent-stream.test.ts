import * as assert from 'assert';

import { conversationSessionId, createTurnStream, type StreamStep } from '../../chat/agent_stream.js';

type TextToken = { tokenType: 'Text'; text: string };
const text = (s: string): TextToken => ({ tokenType: 'Text', text: s });

/** Steps are flat data; one accessor keeps the assertions readable. */
function step(steps: readonly StreamStep[], index = 0): StreamStep {
  const found = steps[index];
  assert.ok(found, `expected a step at index ${index}, got ${steps.length}`);
  return found;
}

function joined(steps: readonly StreamStep[]): string {
  return steps.map(s => s.text).join('');
}

describe('agent turn stream', () => {
  it('streams text deltas through unchanged', () => {
    const turn = createTurnStream();
    assert.deepStrictEqual(turn.push(text('Hello')), [{ kind: 'markdown', text: 'Hello' }]);
    assert.deepStrictEqual(turn.push(text(' world')), [{ kind: 'markdown', text: ' world' }]);
    assert.deepStrictEqual(turn.end(), []);
  });

  it('buffers reasoning and emits one collapsible block before the answer', () => {
    const turn = createTurnStream();
    assert.deepStrictEqual(turn.push({ tokenType: 'ReasoningContent', text: 'check ' }), []);
    assert.deepStrictEqual(turn.push({ tokenType: 'ReasoningContent', text: 'the data' }), []);
    const steps = turn.push(text('Answer'));
    assert.strictEqual(steps.length, 2);
    assert.strictEqual(step(steps, 0).kind, 'markdown');
    assert.ok(joined(steps).includes('<details><summary>Reasoning</summary>'));
    assert.ok(joined(steps).includes('check the data'));
    assert.strictEqual(step(steps, 1).text, 'Answer');
  });

  it('flushes reasoning that never got an answer', () => {
    const turn = createTurnStream();
    turn.push({ tokenType: 'ReasoningContent', text: 'thinking only' });
    const steps = turn.end();
    assert.strictEqual(steps.length, 1);
    assert.ok(joined(steps).includes('thinking only'));
  });

  it('drops empty reasoning instead of emitting an empty block', () => {
    const turn = createTurnStream();
    turn.push({ tokenType: 'ReasoningContent', text: '   ' });
    assert.deepStrictEqual(turn.end(), []);
  });

  it('renders tool activity as progress, not markdown', () => {
    const turn = createTurnStream();
    const call = turn.push({ tokenType: 'ToolCall', text: 'search_literature', toolId: 't1' });
    assert.strictEqual(call.length, 1);
    assert.strictEqual(step(call).kind, 'progress');
    assert.ok(step(call).text.includes('search_literature'));

    const result = turn.push({ tokenType: 'ToolResult', text: '12 papers found', toolId: 't1' });
    assert.strictEqual(result.length, 1);
    assert.strictEqual(step(result).kind, 'progress');
    assert.ok(step(result).text.includes('12 papers found'));
  });

  it('flattens and truncates a long tool result', () => {
    const turn = createTurnStream();
    const steps = turn.push({ tokenType: 'ToolResult', text: 'line one\nline two ' + 'x'.repeat(400), toolId: 't1' });
    assert.ok(!step(steps).text.includes('\n'));
    assert.ok(step(steps).text.length < 200, step(steps).text);
  });

  it('labels a tool call that carries no text', () => {
    const turn = createTurnStream();
    const steps = turn.push({ tokenType: 'ToolCall', text: '', toolId: 't1' });
    assert.strictEqual(step(steps).kind, 'progress');
    assert.ok(step(steps).text.includes('tool'));
  });

  it('reports the turn usage footer once, at the end', () => {
    const turn = createTurnStream();
    turn.push(text('done'));
    turn.push({ tokenType: 'Usage', text: '', promptTokens: 120, completionTokens: 34 });
    const end = turn.end();
    assert.strictEqual(end.length, 1);
    assert.ok(step(end).text.includes('120 in / 34 out'));
    assert.deepStrictEqual(turn.end(), []);
  });

  it('omits the usage footer when no usage arrived', () => {
    const turn = createTurnStream();
    turn.push(text('done'));
    assert.deepStrictEqual(turn.end(), []);
  });
});

describe('agent conversation session id', () => {
  it('is stable across turns of the same thread', () => {
    const first = conversationSessionId([], 'Find papers on SOFC degradation');
    const second = conversationSessionId(
      ['Find papers on SOFC degradation', 'Now the 2023 ones'],
      'Summarise them',
    );
    assert.strictEqual(first, second);
  });

  it('separates different threads', () => {
    const a = conversationSessionId([], 'Find papers on SOFC degradation');
    const b = conversationSessionId([], 'Draft a patent on heat pumps');
    assert.notStrictEqual(a, b);
  });

  it('skips empty history entries when picking the first prompt', () => {
    const first = conversationSessionId([], 'Find papers on SOFC degradation');
    assert.strictEqual(conversationSessionId(['', '   ', 'Find papers on SOFC degradation'], 'x'), first);
  });

  it('produces a worker-safe id', () => {
    const id = conversationSessionId([], 'unicode 研究 problem');
    assert.match(id, /^agent-[0-9a-f]{8}$/);
  });
});
