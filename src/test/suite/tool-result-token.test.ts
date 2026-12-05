import * as assert from 'assert';

import { resolveToolResult } from '../../bos/infrastructure/ai/tool-result-token.js';

describe('resolveToolResult', () => {
  it('reads the jsbos 4 shape: name + output, no call id', () => {
    // Exactly what jsbos 4.1.27 emits (captured from a live worker stream).
    const token = { type: 'ToolResult', name: 'todowrite', output: '{"success":true}', ms: 1 };
    const resolved = resolveToolResult(token, () => undefined);
    assert.strictEqual(resolved.name, 'todowrite');
    assert.strictEqual(resolved.id, '');
    assert.strictEqual(resolved.payload, '{"success":true}');
  });

  it('reads the jsbos 3 shape: id + result', () => {
    const token = { type: 'ToolResult', id: 'call_1', name: 'bash', result: { ok: 'x' } };
    const resolved = resolveToolResult(token, () => undefined);
    assert.strictEqual(resolved.id, 'call_1');
    assert.strictEqual(resolved.name, 'bash');
    assert.deepStrictEqual(resolved.payload, { ok: 'x' });
  });

  it('falls back to the id→name map when the token has an id but no name', () => {
    const token = { type: 'ToolResult', id: 'call_7', text: 'done' };
    const resolved = resolveToolResult(token, (id) => (id === 'call_7' ? 'write_file' : undefined));
    assert.strictEqual(resolved.name, 'write_file');
    assert.strictEqual(resolved.payload, 'done');
  });

  it('prefers the token name over the map (jsbos 4 keeps name, drops id)', () => {
    const resolved = resolveToolResult({ name: 'todowrite', output: 'x' }, () => 'bash');
    assert.strictEqual(resolved.name, 'todowrite');
    assert.strictEqual(resolved.payload, 'x');
  });

  it('survives a token with no name, no id and no payload', () => {
    const resolved = resolveToolResult({}, () => undefined);
    assert.deepStrictEqual(resolved, { id: '', name: '', payload: undefined });
  });
});
