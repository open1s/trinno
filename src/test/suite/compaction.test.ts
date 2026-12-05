import { describe, it } from 'mocha';
import { strict as assert } from 'assert';
import {
  DEFAULT_COMPACTION_CONFIG,
  buildContextWithSummary,
  compactMessages,
  estimateMessageTokens,
  shouldCompact,
} from '../../chat/compaction.js';
import type { ChatMessage, ToolCall } from '../../chat/messages.js';

let seq = 0;
type MsgInput = {
  role: ChatMessage['role'];
  content?: string;
  reasoning?: string;
  toolCalls?: ToolCall[];
};

function msg(input: MsgInput): ChatMessage {
  seq += 1;
  return {
    id: `msg_${seq}`,
    role: input.role,
    content: input.content ?? '',
    reasoning: input.reasoning ?? '',
    toolCalls: input.toolCalls ?? [],
    timestamp: 1_700_000_000_000 + seq,
    status: 'complete',
  };
}

function conversation(pairs: number, contentOf: (index: number) => string): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < pairs; i++) {
    out.push(msg({ role: 'user', content: contentOf(i) }));
    out.push(msg({ role: 'assistant', content: contentOf(i) }));
  }
  return out;
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe('compaction: trigger', () => {
  it('trips on the token budget, not just the message count', () => {
    const config = {
      ...DEFAULT_COMPACTION_CONFIG,
      maxMessages: 100,
      keepRecent: 2,
      maxContextTokens: 1_000,
    };
    // 12 messages of 4K chars ≈ 12K tokens: well under the message count, well
    // over the token budget. This is the shape of a long tool-heavy run.
    const messages = conversation(6, () => 'x'.repeat(4_000));

    assert.ok(messages.length <= config.maxMessages, 'count threshold alone must not trip');
    assert.ok(
      estimateMessageTokens(messages) > config.maxContextTokens,
      'token estimate should exceed the budget',
    );
    assert.equal(shouldCompact(messages, config), true);

    const result = compactMessages(messages, config);
    assert.equal(result.wasCompacted, true);
    assert.equal(result.messages.length, config.keepRecent);
  });

  it('stays quiet below both limits', () => {
    const messages = conversation(3, i => `Message ${i}`);
    assert.equal(shouldCompact(messages, DEFAULT_COMPACTION_CONFIG), false);
  });

  it('still trips on the message count with the shipped defaults', () => {
    const messages = conversation(25, i => `Message ${i}`);
    assert.equal(messages.length > DEFAULT_COMPACTION_CONFIG.maxMessages, true);
    assert.equal(shouldCompact(messages, DEFAULT_COMPACTION_CONFIG), true);
  });
});

describe('compaction: summary digest', () => {
  const config = {
    maxMessages: 2,
    keepRecent: 1,
    summaryMaxTokens: 2_000,
    maxContextTokens: 1_000_000,
  };

  it('keeps requests, artifact paths and tool failures', () => {
    const messages: ChatMessage[] = [
      msg({ role: 'user', content: 'Write 05_Deliver/paper.typ for the drone frame study' }),
      msg({
        role: 'assistant',
        content: 'Writing the paper now',
        toolCalls: [
          {
            name: 'write_file',
            args: { filePath: '05_Deliver/paper.typ', content: '…' },
            status: 'done',
            result: 'written',
          },
        ],
      }),
      msg({ role: 'user', content: 'Also download the key references' }),
      msg({
        role: 'assistant',
        content: 'Download failed',
        toolCalls: [
          {
            name: 'papers_download',
            args: { identifier: '10.1234/xyz' },
            status: 'error',
            result: 'openalex search unavailable (server): HTTP 503',
          },
        ],
      }),
      // Trailing message stays in the recent window; the failing pair above is
      // what compaction has to carry forward.
      msg({ role: 'assistant', content: 'Trying the next source' }),
    ];

    const result = compactMessages(messages, config);
    assert.equal(result.wasCompacted, true);
    assert.ok(result.summary.includes('### Requests'), 'requests section missing');
    assert.ok(result.summary.includes('drone frame study'), 'user request lost');
    assert.ok(result.summary.includes('### Artifacts written'), 'artifacts section missing');
    assert.ok(result.summary.includes('05_Deliver/paper.typ'), 'written file path lost');
    assert.ok(result.summary.includes('### Tool failures'), 'failures section missing');
    assert.ok(result.summary.includes('HTTP 503'), 'failure detail lost');
  });

  it('never exceeds its configured budget', () => {
    const tight = { ...config, maxMessages: 1, keepRecent: 1, summaryMaxTokens: 200 };
    const messages = conversation(30, i => `Request number ${i} ` + 'y'.repeat(120));
    const result = compactMessages(messages, tight);
    assert.equal(result.wasCompacted, true);
    assert.ok(
      result.summary.length <= tight.summaryMaxTokens * 4 + 120,
      `summary grew past its budget: ${result.summary.length} chars`,
    );
  });
});

describe('compaction: summary watermark', () => {
  it('summarises new history only once, never re-telling the same prefix', () => {
    const messages = conversation(25, i => `REQ-${i} plan the next phase`);
    const first = buildContextWithSummary(messages, undefined, DEFAULT_COMPACTION_CONFIG, 0);

    assert.equal(first.summarizedCount, messages.length - DEFAULT_COMPACTION_CONFIG.keepRecent);
    assert.equal(count(first.systemSummary, 'REQ-0 '), 1);

    // Grow the history by more than `keepRecent` so the new messages actually
    // become eligible for summarisation instead of staying recent.
    const extended = [...messages, ...conversation(8, i => `REQ-tail-${i}`)];
    const second = buildContextWithSummary(
      extended,
      first.systemSummary,
      DEFAULT_COMPACTION_CONFIG,
      first.summarizedCount,
    );

    assert.ok(second.summarizedCount > first.summarizedCount, 'watermark must advance');
    assert.equal(count(second.systemSummary, 'REQ-0 '), 1, 'early history was re-summarised');
    assert.ok(second.systemSummary.includes('REQ-tail-0'), 'new eligible history was skipped');
  });

  it('returns the summary unchanged when no new history is eligible', () => {
    const messages = conversation(25, i => `REQ-${i}`);
    const first = buildContextWithSummary(messages, undefined, DEFAULT_COMPACTION_CONFIG, 0);
    const again = buildContextWithSummary(
      messages,
      first.systemSummary,
      DEFAULT_COMPACTION_CONFIG,
      first.summarizedCount,
    );

    assert.equal(again.systemSummary, first.systemSummary);
    assert.equal(again.summarizedCount, first.summarizedCount);
  });
});
