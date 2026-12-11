import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { describe, it } from 'mocha';

import { normalizeSegments, recordSegment, recordToolSegment, type MessageSegment } from '../../chat/segments.js';

/** A token kind that opens a block; tool calls are covered by their own suite. */
type TokenKind = 'reasoning' | 'text';

/** Tokens as the agent emits them: alternating thinking and writing blocks. */
function feed(tokens: Array<[TokenKind, string]>): MessageSegment[] {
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
    const tokens: Array<[TokenKind, string]> = [];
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

describe('chat.segments — a tool call sits between the blocks around it', () => {
  it('a call splits the block being written', () => {
    const segments: MessageSegment[] = [];
    recordSegment(segments, 'text', 'before the call');
    recordToolSegment(segments, 'call-1', 'bash');
    recordSegment(segments, 'text', 'after the call');
    assert.deepStrictEqual(
      segments.map(s => s.kind),
      ['text', 'tool', 'text']
    );
    assert.strictEqual(segments[1]?.toolId, 'call-1');
  });

  it('a call announced twice keeps one marker', () => {
    const segments: MessageSegment[] = [];
    recordToolSegment(segments, 'call-1', 'bash');
    recordToolSegment(segments, 'call-1', 'bash');
    assert.strictEqual(segments.length, 1);
  });

  it('a call with no id is deduplicated by name', () => {
    const segments: MessageSegment[] = [];
    recordToolSegment(segments, '', 'read_file');
    recordToolSegment(segments, '', 'read_file');
    recordToolSegment(segments, '', 'grep');
    assert.deepStrictEqual(segments.map(s => s.text), ['read_file', 'grep']);
    assert.strictEqual(segments[0]?.toolId, undefined);
  });

  it('two different calls keep two markers', () => {
    const segments: MessageSegment[] = [];
    recordToolSegment(segments, 'a', 'bash');
    recordToolSegment(segments, 'b', 'bash');
    assert.deepStrictEqual(segments.map(s => s.toolId), ['a', 'b']);
  });

  it('a marker never lands without a call to name', () => {
    const segments: MessageSegment[] = [];
    recordToolSegment(segments, '', '');
    assert.strictEqual(segments.length, 0);
  });
});

/**
 * The message helpers pull in 'vscode' for their storage functions; the ordering
 * path touches no editor API, so a bare stub lets the suite drive it.
 */
describe('chat.segments — the flat strings stay in step with the blocks', () => {
  let messages: typeof import('../../chat/messages.js');

  before(() => {
    const Module = require('module') as { _load: (request: string, ...rest: unknown[]) => unknown };
    const load = Module._load;
    Module._load = function (request: string, ...rest: unknown[]) {
      if (request === 'vscode') return {};
      return load.apply(this, [request, ...rest]);
    };
    try {
      messages = require('../../chat/messages.js');
    } finally {
      Module._load = load;
    }
  });

  it('content and reasoning carry everything the blocks hold', () => {
    const msg = messages.createAssistantMessage();
    messages.recordSegment(msg, 'reasoning', 'think ');
    messages.recordSegment(msg, 'text', 'answer ');
    messages.recordSegment(msg, 'reasoning', 'more thought');
    assert.strictEqual(msg.reasoning, 'think more thought');
    assert.strictEqual(msg.content, 'answer ');
    assert.deepStrictEqual(
      msg.segments?.map(s => s.kind),
      ['reasoning', 'text', 'reasoning']
    );
  });

  it('a tool call marks its place without adding text', () => {
    const msg = messages.createAssistantMessage();
    messages.recordSegment(msg, 'text', 'before ');
    messages.recordToolCall(msg, 'call-1', 'bash');
    messages.recordSegment(msg, 'text', 'after');
    assert.strictEqual(msg.content, 'before after');
    assert.deepStrictEqual(
      msg.segments?.map(s => s.kind),
      ['text', 'tool', 'text']
    );
  });

  it('a call recorded twice marks one place', () => {
    const msg = messages.createAssistantMessage();
    messages.recordToolCall(msg, 'call-1', 'bash');
    messages.recordToolCall(msg, 'call-1', 'bash');
    assert.strictEqual(msg.segments?.length, 1);
  });

  it('an empty token leaves the flat strings and the blocks alone', () => {
    const msg = messages.createAssistantMessage();
    messages.recordSegment(msg, 'text', '');
    assert.strictEqual(msg.content, '');
    assert.deepStrictEqual(msg.segments, []);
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
      'messageState.toolsSectionEl = null;',
      'cancelAnimationFrame(textRafId);',
    ]) {
      assert.ok(body.includes(reset), `clearHistory must reset ${reset}`);
    }
  });
});

describe('chat.segments — tool cards keep the place the turn reached', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '../../../src/chat/webview/chat.js'),
    'utf-8'
  );

  it('a streamed call marks its place in the block list', () => {
    const body = region(source, "case 'ToolCall':", "case 'ToolResult':");
    assert.ok(body.includes('recordToolMarker(msgToolId, toolName)'));
  });

  it('the marker closes the block being written', () => {
    const body = region(source, 'function recordToolMarker(toolId, name)', 'function lastTextBlockEl');
    assert.ok(body.includes('flushDirtyText();'), 'text written before the call is painted before the card');
    assert.ok(body.includes("kind: 'tool'"));
    assert.ok(body.includes('messageState.toolsSectionEl = null;'), 'the card opens a section of its own');
  });

  it('a new block closes the card section left above it', () => {
    const body = region(source, 'function streamBlock(kind)', 'function createReasoningBlock');
    assert.ok(
      body.includes('messageState.toolsSectionEl = null;'),
      'reusing the section above a newer block would put a late card out of order'
    );
  });

  it('a card opens a section below the blocks already written', () => {
    const body = region(source, 'function showToolApproval', 'toolsSection.appendChild(approvalEl)');
    assert.ok(body.includes('let toolsSection = messageState.toolsSectionEl;'));
    assert.ok(body.includes('currentMessageEl.appendChild(toolsSection);'));
    assert.ok(
      !body.includes("querySelector('.tool-section')"),
      'the first section of the message is not where a later card belongs'
    );
  });

  it('history renders a card at its marker and keeps the rest after the blocks', () => {
    const body = region(source, 'function renderHistoryBlocks(message)', 'function appendHistoryMessage');
    assert.ok(body.includes('seg.toolId'), 'a marker finds its call by id');
    assert.ok(body.includes('calls.splice('), 'a marker takes its call out of the tail list');
    assert.ok(
      body.includes('if (calls.length > 0) blocks.push(renderToolLog(calls));'),
      'calls with no marker still render after the blocks'
    );
  });

  it('history draws stored blocks through the marker-aware renderer', () => {
    const body = region(source, 'function appendHistoryMessage(message)', 'let goalBlockEl');
    assert.ok(body.includes('renderHistoryBlocks(message)'));
    assert.ok(
      !body.includes('renderToolLog(message.toolCalls)'),
      'one log after every block is the order this replaces'
    );
  });
});
