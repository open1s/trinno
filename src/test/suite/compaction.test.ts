import { describe, it } from 'mocha';
import { strict as assert } from 'assert';
import {
  BLOCK_OVERHEAD,
  DEFAULT_COMPACTION_CONFIG,
  OUTPUT_RESERVE_SLACK,
  RETAIN_RATIO,
  ROLE_OVERHEAD,
  autoRetain,
  buildCompactRequest,
  buildCompactTranscript,
  buildContextWithSummary,
  compactMessages,
  priceContext,
  pressureCeiling,
  renderCompactDigest,
  retainRecent,
  shouldCompact,
  type CompactionConfig,
  type ContextPressure,
} from '../../chat/compaction.js';
import { COMPACT_CHECKPOINT_PREAMBLE } from '../../bos/prompts/writing.js';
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

/** Alternating user/assistant turns; `pairs` counts both sides. */
function conversation(pairs: number, contentOf: (index: number) => string): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < pairs; i++) {
    out.push(msg({ role: 'user', content: contentOf(i) }));
    out.push(msg({ role: 'assistant', content: contentOf(i) }));
  }
  return out;
}

/** One message of `chars` characters, so a transcript's price is arithmetic. */
function filler(chars: number): string {
  return 'x'.repeat(chars);
}

function configOf(contextBudget: number, maxTokens = 4_096, summaryMaxTokens = 2_000): CompactionConfig {
  return { ...DEFAULT_COMPACTION_CONFIG, contextBudget, maxTokens, summaryMaxTokens };
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe('compaction: context pricing', () => {
  it('prices a block at four characters per token plus its JSON framing', () => {
    assert.equal(BLOCK_OVERHEAD, 4);
    assert.equal(ROLE_OVERHEAD, 4);
    const priced = priceContext({ messages: [msg({ role: 'user', content: filler(4_000) })] });
    assert.equal(priced.messages, 4 + (1_000 + BLOCK_OVERHEAD));
    assert.equal(priced.system, 0);
    assert.equal(priced.tools, 0);
    assert.equal(priced.total, priced.system + priced.tools + priced.messages);
  });

  it('prices the system prompt and the tool schemas as their own surfaces', () => {
    const bare = priceContext({ messages: [] });
    const dressed = priceContext({ messages: [], systemPromptChars: 4_000, toolsSchemaChars: 8_000 });
    assert.equal(dressed.system, 1_000 + ROLE_OVERHEAD);
    assert.equal(dressed.tools, 2_000 + BLOCK_OVERHEAD);
    assert.equal(dressed.total, bare.total + dressed.system + dressed.tools);
  });

  it('prices tool args and results, not just message text', () => {
    const call: ToolCall = {
      name: 'read_file',
      args: { filePath: '05_Deliver/paper.typ' },
      status: 'done',
      result: filler(2_000),
    };
    const withCall = priceContext({ messages: [msg({ role: 'assistant', toolCalls: [call] })] });
    const withoutCall = priceContext({ messages: [msg({ role: 'assistant' })] });
    assert.ok(withCall.total > withoutCall.total + 500, 'tool result must be priced');
  });
});

describe('compaction: pressure ceiling', () => {
  it('is the budget minus the answer reserve, never above 80% of the budget', () => {
    // 10 000 − (2 000 + 1 024) = 6 976 beats 80% (8 000).
    assert.equal(pressureCeiling(10_000, 2_000), 10_000 - (2_000 + OUTPUT_RESERVE_SLACK));
    // 32 000 − (4 096 + 1 024) = 26 880 loses to 80% (25 600).
    assert.equal(pressureCeiling(32_000, 4_096), Math.floor(32_000 / 5) * 4);
    assert.equal(pressureCeiling(32_000, 4_096), 25_600);
  });

  it('never goes below one token, and stays off for an unknown budget', () => {
    // A reserve larger than the whole window leaves no headroom at all.
    assert.equal(pressureCeiling(1_000, 4_096), 1);
    assert.equal(pressureCeiling(0, 4_096), 0);
    assert.equal(pressureCeiling(Number.NaN, 4_096), 0);
  });
});

describe('compaction: trigger', () => {
  it('trips on the priced request, not on a fixed message count', () => {
    // 160 messages of 808 characters ≈ 33 600 tokens: few enough that a count
    // trigger would let them through a 32K window.
    const pressure: ContextPressure = { messages: conversation(80, () => filler(808)) };
    const config = configOf(32_000);
    assert.ok(pressure.messages.length < 200);
    assert.equal(shouldCompact(pressure, config), true);
    assert.equal(autoRetain(pressure, config), Math.trunc(32_000 * RETAIN_RATIO));
  });

  it('stays quiet below the ceiling', () => {
    const pressure: ContextPressure = { messages: conversation(3, i => `Message ${i}`) };
    assert.equal(shouldCompact(pressure, configOf(32_000)), false);
    assert.equal(shouldCompact(pressure, DEFAULT_COMPACTION_CONFIG), false);
  });

  it('counts the system prompt and tool schemas the worker prices', () => {
    // Same transcript: it fits bare, and it does not fit once the rendered
    // prompt and the advertised tool schemas are added to it.
    const messages = conversation(50, () => filler(808)); // ≈ 21 000 tokens
    const bare: ContextPressure = { messages };
    const dressed: ContextPressure = { messages, systemPromptChars: 10_000, toolsSchemaChars: 10_000 };
    const config = configOf(32_000);
    const ceiling = pressureCeiling(32_000, 4_096);

    assert.ok(priceContext(bare).total < ceiling, 'transcript alone must fit');
    assert.ok(priceContext(dressed).total >= ceiling, 'prompt + schemas must push it over');
    assert.equal(shouldCompact(bare, config), false);
    assert.equal(shouldCompact(dressed, config), true);
  });

  it('folds earlier on a small window than on a large one', () => {
    const pressure: ContextPressure = { messages: conversation(80, () => filler(808)) };
    assert.equal(shouldCompact(pressure, configOf(32_000)), true);
    assert.equal(shouldCompact(pressure, configOf(1_000_000)), false);
    assert.equal(autoRetain(pressure, configOf(1_000_000)), null);
  });

  it('leaves the fold off when the budget is unknown', () => {
    const pressure: ContextPressure = { messages: conversation(200, () => filler(4_000)) };
    assert.equal(autoRetain(pressure, DEFAULT_COMPACTION_CONFIG), null);
    assert.equal(shouldCompact(pressure, configOf(0)), false);
  });
});

describe('compaction: retain window', () => {
  it('splits newest-first at the retain budget', () => {
    const messages = conversation(5, () => filler(4_000)); // ≈ 1 008 tokens each
    const { recent, folded } = retainRecent(messages, 2_100);
    assert.equal(recent.length, 2);
    assert.equal(folded.length, messages.length - 2);
    assert.deepEqual([...folded, ...recent], messages, 'the fold must not drop or reorder messages');
    assert.equal(recent[recent.length - 1], messages[messages.length - 1]);
  });

  it('always keeps the newest message, even when it alone is over budget', () => {
    const messages = conversation(1, () => filler(40_000));
    const { recent, folded } = retainRecent(messages, 10);
    assert.equal(recent.length, 1);
    assert.equal(recent[0], messages[messages.length - 1]);
    assert.equal(folded.length, messages.length - 1);
  });
});

describe('compaction: summary digest', () => {
  /** 1 000 tokens per message; the ceiling trips at 3 976 and 960 stays verbatim. */
  const config = configOf(6_000, 1_000);

  function padded(text: string): string {
    return text + ' ' + filler(4_000 - text.length - 1);
  }

  it('keeps requests, artifact paths and tool failures', () => {
    const messages: ChatMessage[] = [
      msg({ role: 'user', content: padded('Write 05_Deliver/paper.typ for the drone frame study') }),
      msg({
        role: 'assistant',
        content: padded('Writing the paper now'),
        toolCalls: [
          {
            name: 'write_file',
            args: { filePath: '05_Deliver/paper.typ', content: '…' },
            status: 'done',
            result: 'written',
          },
        ],
      }),
      msg({
        role: 'assistant',
        content: padded('Download failed'),
        toolCalls: [
          {
            name: 'papers_download',
            args: { identifier: '10.1234/xyz' },
            status: 'error',
            result: 'openalex search unavailable (server): HTTP 503',
          },
        ],
      }),
      msg({ role: 'user', content: padded('Also download the key references') }),
      // Trailing message stays in the recent window; everything above is what
      // the digest has to carry forward.
      msg({ role: 'assistant', content: 'Trying the next source' }),
    ];

    const result = compactMessages({ messages }, config);
    assert.equal(result.wasCompacted, true);
    assert.equal(result.messages.length, 1, 'only the newest message fits the retain window');
    assert.equal(result.messages[0]?.content, 'Trying the next source');
    assert.ok(result.summary.includes('### Requests'), 'requests section missing');
    assert.ok(result.summary.includes('drone frame study'), 'user request lost');
    assert.ok(result.summary.includes('### Artifacts written'), 'artifacts section missing');
    assert.ok(result.summary.includes('05_Deliver/paper.typ'), 'written file path lost');
    assert.ok(result.summary.includes('### Tool failures'), 'failures section missing');
    assert.ok(result.summary.includes('HTTP 503'), 'failure detail lost');
  });

  it('never exceeds its configured budget', () => {
    const tight = { ...configOf(2_000, 500), summaryMaxTokens: 200 };
    const messages = conversation(60, i => `Request number ${i} ` + 'y'.repeat(120));
    assert.equal(shouldCompact({ messages }, tight), true);
    const result = compactMessages({ messages }, tight);
    assert.equal(result.wasCompacted, true);
    assert.ok(
      result.summary.length <= tight.summaryMaxTokens * 4 + 120,
      `summary grew past its budget: ${result.summary.length} chars`,
    );
  });
});

describe('compaction: summary watermark', () => {
  const config = configOf(4_000, 1_000);
  const content = (i: number): string => `REQ-${i} plan the next phase ` + 'p'.repeat(160);

  it('summarises new history only once, never re-telling the same prefix', () => {
    const messages = conversation(25, content);
    const first = buildContextWithSummary({ messages }, undefined, config, 0);

    assert.ok(first.summarizedCount > 0, 'the fixture must trip the ceiling');
    assert.ok(first.summarizedCount < messages.length, 'the newest messages stay verbatim');
    assert.equal(count(first.systemSummary, 'REQ-0 '), 1);

    // Grow the history well past the retain window so new messages become
    // eligible for summarisation instead of staying recent.
    const extended = [...messages, ...conversation(8, i => `REQ-tail-${i} plan the next phase ` + 'p'.repeat(160))];
    const second = buildContextWithSummary({ messages: extended }, first.systemSummary, config, first.summarizedCount);

    assert.ok(second.summarizedCount > first.summarizedCount, 'watermark must advance');
    assert.equal(count(second.systemSummary, 'REQ-0 '), 1, 'early history was re-summarised');
    assert.ok(second.systemSummary.includes('REQ-tail-0'), 'new eligible history was skipped');
  });

  it('returns the summary unchanged when no new history is eligible', () => {
    const messages = conversation(25, content);
    const first = buildContextWithSummary({ messages }, undefined, config, 0);
    const again = buildContextWithSummary({ messages }, first.systemSummary, config, first.summarizedCount);

    assert.equal(again.systemSummary, first.systemSummary);
    assert.equal(again.summarizedCount, first.summarizedCount);
  });
});

describe('compaction: one prompt for every trigger', () => {
  function session(): ChatMessage[] {
    return [
      msg({ role: 'user', content: 'Draft the interface-stability section' }),
      msg({ role: 'assistant', content: 'Reading the notes', reasoning: 'locate the source notes' }),
      msg({ role: 'user', content: 'Use the 2024 data only' }),
      msg({ role: 'assistant', content: 'Section drafted' }),
    ];
  }

  it('sends the same transcript whether the fold was automatic or /compact', () => {
    const history = session();
    // Automatic path: the history as it stands.
    const auto = buildCompactRequest(history, undefined);

    // /compact pushes the command turn and its streaming bubble before folding,
    // then excludes both: the transcript must equal the automatic one.
    const command = msg({ role: 'user', content: '/compact' });
    const bubble = msg({ role: 'assistant', content: '' });
    const manual = buildCompactRequest([...history, command, bubble], undefined, {
      excludeIds: [command.id, bubble.id],
    });

    assert.deepEqual(manual.messages, auto.messages);
    assert.deepEqual(auto.messages.map(m => m.content), [
      'Draft the interface-stability section',
      'Reading the notes',
      'Use the 2024 data only',
      'Section drafted',
    ]);
  });

  it('sends words only: reasoning never reaches the summarizer', () => {
    // BSH keeps raw reasoning turn-local and never feeds it to the compaction
    // summarizer, so a transcript entry is role + content and nothing else.
    const transcript = buildCompactTranscript(session());
    assert.equal(transcript.length, 4);
    for (const entry of transcript) {
      assert.deepEqual(Object.keys(entry).sort(), ['content', 'role']);
    }
  });

  it('drops the errored turn a 400 leaves behind, as it carries no words', () => {
    const history = session();
    const errored: ChatMessage = { ...msg({ role: 'assistant', content: '' }), status: 'error', error: '400 context too long' };
    const retry = buildCompactRequest([...history, errored], undefined);
    const proactive = buildCompactRequest(history, undefined);
    assert.deepEqual(retry.messages, proactive.messages);
  });

  it('carries the inherited summary only when there is one', () => {
    assert.equal(buildCompactRequest(session(), undefined).systemSummary, undefined);
    assert.equal(buildCompactRequest(session(), '   ').systemSummary, undefined);
    assert.equal(buildCompactRequest(session(), ' earlier work ').systemSummary, 'earlier work');
  });

  it('never emits tool calls, ids or status — only what the model should read', () => {
    const withTools = msg({
      role: 'assistant',
      content: 'Writing the section',
      toolCalls: [{ name: 'write_file', args: { filePath: '05_Deliver/paper.typ' }, status: 'done', result: 'written' }],
    });
    const [entry] = buildCompactTranscript([withTools]);
    assert.deepEqual(entry, { role: 'assistant', content: 'Writing the section' });
    assert.deepEqual(Object.keys(entry!).sort(), ['content', 'role']);
  });
});

describe('compaction: the digest BSH renders for the summarizer', () => {
  function history(): ChatMessage[] {
    return [
      msg({ role: 'user', content: 'Draft the interface-stability section' }),
      msg({ role: 'assistant', content: 'Section drafted' }),
    ];
  }

  it('labels each message with its role, one line per message', () => {
    const digest = renderCompactDigest(buildCompactTranscript(history()));
    assert.equal(digest, ['[user] Draft the interface-stability section', '[assistant] Section drafted'].join('\n'));
  });

  it('reads a prior checkpoint as a framed <compacted-summary>, inside the transcript', () => {
    const digest = renderCompactDigest(buildCompactTranscript(history()), ' earlier work ');
    assert.ok(digest.startsWith('[user] ' + COMPACT_CHECKPOINT_PREAMBLE), 'checkpoint must carry BSH preamble');
    assert.ok(digest.includes('<compacted-summary>earlier work</compacted-summary>'), 'prior checkpoint not framed');
    assert.ok(
      digest.indexOf('</compacted-summary>') < digest.indexOf('[user] Draft the interface-stability section'),
      'the prior checkpoint comes before the live span',
    );
  });

  it('adds no checkpoint frame when there is no inherited summary', () => {
    const digest = renderCompactDigest(buildCompactTranscript(history()), '   ');
    assert.ok(!digest.includes('<compacted-summary>'), 'empty summary must not add a block');
  });
});
