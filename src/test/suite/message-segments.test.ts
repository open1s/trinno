import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { describe, it } from 'mocha';

import { normalizeSegments, recordSegment, type MessageSegment } from '../../chat/segments.js';

/** Tokens as the agent emits them: alternating thinking and writing blocks. */
function feed(tokens: Array<[MessageSegment['kind'], string]>): MessageSegment[] {
  const segments: MessageSegment[] = [];
  for (const [kind, text] of tokens) recordSegment(segments, kind, text);
  return segments;
}

describe('chat.segments — thinking and content keep stream order', () => {
  it('a switch from thinking to writing opens a new block', () => {
    const segments = feed([
      ['reasoning', 'first I'],
      ['reasoning', ' look'],
      ['text', 'Answer'],
      ['text', ' part'],
    ]);
    assert.deepStrictEqual(segments, [
      { kind: 'reasoning', text: 'first I look' },
      { kind: 'text', text: 'Answer part' },
    ]);
  });

  it('thinking that resumes after content does not merge into the first block', () => {
    const segments = feed([
      ['reasoning', 'plan a'],
      ['text', 'step one'],
      ['reasoning', 'reconsider'],
      ['text', 'step two'],
      ['reasoning', 'close out'],
    ]);
    assert.deepStrictEqual(
      segments.map(s => [s.kind, s.text]),
      [
        ['reasoning', 'plan a'],
        ['text', 'step one'],
        ['reasoning', 'reconsider'],
        ['text', 'step two'],
        ['reasoning', 'close out'],
      ]
    );
  });

  it('repeated switches produce strictly alternating blocks', () => {
    const tokens: Array<[MessageSegment['kind'], string]> = [];
    for (let i = 0; i < 6; i++) {
      tokens.push(['reasoning', `r${i} `]);
      tokens.push(['text', `t${i} `]);
    }
    const segments = feed(tokens);
    assert.strictEqual(segments.length, 12);
    for (let i = 0; i < segments.length; i++) {
      assert.strictEqual(segments[i]?.kind, i % 2 === 0 ? 'reasoning' : 'text');
    }
  });

  it('empty tokens never open a block', () => {
    const segments = feed([
      ['reasoning', ''],
      ['reasoning', 'kept'],
      ['text', ''],
    ]);
    assert.deepStrictEqual(segments, [{ kind: 'reasoning', text: 'kept' }]);
  });

  it('a message with no segments falls back to thinking-then-content', () => {
    assert.deepStrictEqual(normalizeSegments({ content: 'answer', reasoning: 'thought' }), [
      { kind: 'reasoning', text: 'thought' },
      { kind: 'text', text: 'answer' },
    ]);
  });

  it('stored segments are used as recorded', () => {
    const segments: MessageSegment[] = [
      { kind: 'text', text: 'answer' },
      { kind: 'reasoning', text: 'thought' },
    ];
    assert.strictEqual(normalizeSegments({ content: 'answer', reasoning: 'thought', segments }), segments);
  });

  it('content with no reasoning stays a single text block', () => {
    assert.deepStrictEqual(normalizeSegments({ content: 'only text' }), [
      { kind: 'text', text: 'only text' },
    ]);
  });
});

/**
 * One function or switch case of the webview source, so an assertion cannot
 * pass on a look-alike elsewhere in the file.
 */
function region(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `missing marker: ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, `missing end marker: ${end}`);
  return source.slice(from, to);
}

/**
 * The webview keeps its own copy of the interleaving rule (it cannot import
 * TypeScript), so pin the wiring that would silently regress to a single
 * "Thinking" lump above a single content block.
 */
describe('chat.segments — webview renders blocks in stream order', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '../../../src/chat/webview/chat.js'),
    'utf-8'
  );

  it('streams thinking and text through the block factory', () => {
    assert.ok(source.includes("streamBlock('reasoning')"), 'thinking tokens open their own block');
    assert.ok(source.includes("streamBlock('text')"), 'text tokens open their own block');
  });

  it('does not dump every thinking token into one element', () => {
    assert.ok(
      !source.includes('textContent = messageState.reasoning'),
      'reasoning must paint into the block that received it'
    );
    assert.ok(
      !source.includes('innerHTML = formatContent(messageState.content)'),
      'content must paint into the block that received it'
    );
  });

  it('renders stored history from segments, with a fallback for old sessions', () => {
    assert.ok(source.includes('messageSegments(message)'));
    assert.ok(source.includes('Array.isArray(message.segments)'));
  });

  it('opens a block at the end of the message, never above blocks already written', () => {
    const body = region(source, "function streamBlock(kind)", 'function createReasoningBlock');
    assert.ok(body.includes('flushDirtyText();'), 'the block being left is painted before the switch');
    assert.ok(
      body.includes('currentMessageEl.appendChild(el)'),
      'a new block appends after the blocks already rendered'
    );
    assert.ok(
      !body.includes('insertBefore'),
      'inserting a block earlier would break production order'
    );
  });

  it('renders tool cards where the turn reached them', () => {
    assert.ok(
      !source.includes('insertBefore(toolsSection, currentContentEl)'),
      'a tool card must not jump above text the model wrote before the call'
    );
    assert.ok(source.includes('currentMessageEl.appendChild(toolsSection)'));
  });

  it('clearing history drops the streaming target and its blocks', () => {
    const body = region(source, "case 'clearHistory':", "case 'context-update':");
    for (const reset of [
      'currentMessageEl = null;',
      'messageState.segments = [];',
      'messageState.segmentKind = null;',
      'messageState.dirtyTextSeg = null;',
      'cancelAnimationFrame(textRafId);',
    ]) {
      assert.ok(body.includes(reset), `clearHistory must reset ${reset}`);
    }
  });
});
