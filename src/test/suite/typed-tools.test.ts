import { describe, it, before } from 'mocha';
import { strict as assert } from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { clipBashStream } from '../../bos/infrastructure/http/coding_tools.js';

interface AnyTool {
  name: string;
  description: string;
  schema: { type?: string; properties?: Record<string, unknown> };
  callback(args: Record<string, unknown>): Promise<string>;
}

/**
 * Guards the ezbos 2.x typed defineTool migration (all 39 sites across 9 files):
 * - every tool keeps the full ezbos Tool contract (name/description/schema/callback)
 * - no legacy builder (.param/.required/.handle) source remains in src/bos
 * - zod validation rejects bad args at the callback boundary with a returned
 *   'Error: ...' string (never throws) and enum params expose allowed values
 */
describe('typed defineTool contracts (ezbos 2.x)', () => {
  let tempRoot: string;
  const all: AnyTool[] = [];

  before(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trinno-typed-'));
    const factories: Array<() => AnyTool[]> = [
      () => require('../../bos/infrastructure/http/websearch_tools').createWebsearchTools(),
      () => require('../../bos/infrastructure/http/todo_tools').createTodoTools(tempRoot),
      () => require('../../bos/infrastructure/http/memory_tools').createMemoryTools(tempRoot),
      () => require('../../bos/infrastructure/http/remote_skill_tools').createRemoteSkillTools(tempRoot),
      () => require('../../bos/infrastructure/http/typst_tools').createTypstTools(tempRoot),
      () => require('../../bos/infrastructure/http/coding_tools').createCodingTools(tempRoot, false),
    ];
    for (const make of factories) all.push(...make());
  });

  it('every tool exposes the full ezbos Tool contract', () => {
    assert.equal(all.length, 23, 'expected 23 tools from the six factories');
    for (const t of all) {
      assert.ok(t.name && t.description, 'tool metadata missing');
      assert.equal(t.schema?.type, 'object', `${t.name}: schema is not an object`);
      assert.ok(t.schema.properties, `${t.name}: schema has no properties`);
      assert.equal(typeof t.callback, 'function', `${t.name}: no callback`);
    }
  });

  it('no legacy builder call sites remain in src/bos', () => {
    const httpDir = path.join(__dirname, '../../../src/bos/infrastructure/http');
    const files = fs.readdirSync(httpDir).filter(f => f.endsWith('_tools.ts'));
    assert.ok(files.length >= 9, `expected >=9 tool files, found ${files.length}`);
    for (const f of files) {
      const src = fs.readFileSync(path.join(httpDir, f), 'utf8');
      assert.ok(!/\.param\(/.test(src), `${f} still uses legacy .param(`);
      assert.ok(!/\.handle\(/.test(src), `${f} still uses legacy .handle(`);
      assert.ok(!/\.required\(/.test(src), `${f} still uses legacy .required(`);
    }
  });

  it('zod rejects invalid args with a returned Error string (no throw)', async () => {
    const websearch = all.find(t => t.name === 'websearch')!;
    const out = await websearch.callback({});
    assert.ok(out.startsWith('Error: tool "websearch" received invalid arguments'),
      `unexpected: ${out.slice(0, 120)}`);
  });

  it('enum params reject out-of-set values and accept valid ones', async () => {
    const mem = all.find(t => t.name === 'memory_store')!;
    const props = mem.schema.properties as Record<string, { enum?: string[] }>;
    assert.deepEqual(props.type?.enum, ['fact', 'decision', 'preference', 'insight', 'summary']);
    const bad = await mem.callback({ content: 'a valid memory entry', type: 'bogus' });
    assert.ok(bad.startsWith('Error: tool "memory_store" received invalid arguments'), bad.slice(0, 120));
    const good = await mem.callback({ content: 'a valid memory entry', type: 'fact' });
    assert.ok(!good.startsWith('Error:'), good.slice(0, 120));
  });

  it('bash schema stays minimal and end-to-end execution works', async () => {
    const bash = all.find(t => t.name === 'bash')!;
    assert.deepEqual(Object.keys(bash.schema.properties!).sort(), ['command', 'timeout']);
    const out = await bash.callback({ command: 'echo typed-ok', __call_id__: 't1' });
    assert.ok(out.includes('typed-ok'), `unexpected: ${out.slice(0, 200)}`);
  });

  /**
   * A failing test log is read from both ends: the command near the top, the
   * assertion summary at the bottom. The engine's tool-output cap would keep one
   * end and drop the other, so the bash tool clips first and says how much went
   * missing — this test pins that both ends survive.
   */
  it('clipBashStream keeps both ends of a long log and names the elision', () => {
    const head = 'HEAD-MARKER run started\n';
    const middle = 'x'.repeat(40_000);
    const tail = '\nTAIL-MARKER 3 failing\n';
    const clipped = clipBashStream(head + middle + tail);

    assert.ok(clipped.length < 11_200, `not clipped: ${clipped.length}`);
    assert.ok(clipped.startsWith('HEAD-MARKER'), 'head was dropped');
    assert.ok(clipped.endsWith('TAIL-MARKER 3 failing\n'), 'tail was dropped');
    assert.match(clipped, /characters elided/, 'elision marker missing');
    // A short stream is returned untouched — no marker, no re-slicing.
    assert.equal(clipBashStream('short output'), 'short output');
  });

  it('bash clips a long stdout end-to-end without losing the failure line', async () => {
    const bash = all.find(t => t.name === 'bash')!;
    const cmd = `node -e "process.stdout.write('A'.repeat(20000)+'LAST-LINE\\\\n')"`;
    const out = await bash.callback({ command: cmd, __call_id__: 't2' });
    assert.ok(out.includes('LAST-LINE'), 'tail of a long stdout was lost');
    assert.ok(out.includes('characters elided'), 'elision was not announced');
  });
});
