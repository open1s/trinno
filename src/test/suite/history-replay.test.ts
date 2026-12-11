import { describe, it } from 'mocha';
import { strict as assert } from 'assert';

import { historyReplayBurst } from '../../chat/history_replay.js';

/**
 * Reopening a session showed every turn twice: two questions came back as
 * four. The panel replayed the stored messages on top of the transcript that
 * was already on screen — once on a visibility change, and again on the
 * webview's readiness handshake. The replay is now a single burst that clears
 * the list before it lists the conversation, and it only goes to a fresh
 * webview.
 */
const turn = (id: string, role: 'user' | 'assistant', content: string): any => ({
  id,
  role,
  content,
  reasoning: '',
  toolCalls: [],
  timestamp: 0,
  status: 'complete',
});

const twoTurns = [
  turn('u1', 'user', 'hello'),
  turn('a1', 'assistant', 'Hi! I am your research assistant.'),
  turn('u2', 'user', '1+2'),
  turn('a2', 'assistant', '1 + 2 = 3'),
];

describe('chat history replay — one authoritative burst', () => {
  it('clears the transcript before the conversation', () => {
    const burst = historyReplayBurst({ messages: twoTurns });
    assert.equal(burst.length, twoTurns.length + 1);
    assert.deepEqual(burst[0], { type: 'clearHistory' });
  });

  it('carries each stored message exactly once, in order', () => {
    const burst = historyReplayBurst({ messages: twoTurns });
    const replayed = burst
      .filter((post: any) => post.type === 'history-message')
      .map((post: any) => post.message);

    assert.deepEqual(
      replayed.map((m: any) => m.id),
      ['u1', 'a1', 'u2', 'a2'],
      'a two-turn session replays two turns, not four'
    );
    assert.equal(
      new Set(replayed.map((m: any) => m.id)).size,
      replayed.length,
      'no message is replayed twice'
    );
  });

  it('has nothing to say about an empty session, so the welcome card survives', () => {
    assert.deepEqual(historyReplayBurst({ messages: [] }), []);
  });

  it('shows a compacted session through its summary', () => {
    const burst: any[] = historyReplayBurst({
      messages: [],
      isCompacted: true,
      compactedSummary: 'the reader asked two things',
    });

    assert.deepEqual(burst[0], { type: 'clearHistory' });
    assert.equal(burst.length, 2);
    assert.equal(burst[1].message.role, 'assistant');
    assert.match(burst[1].message.content, /Session Compaction Summary/);
    assert.match(burst[1].message.content, /the reader asked two things/);
    assert.equal(burst[1].message.status, 'complete', 'a restored summary is not streaming');
  });

  it('replayed twice still describes one transcript', () => {
    // Every burst starts from a cleared list, so replaying is idempotent: a
    // second burst replaces the first instead of doubling it.
    const applied: string[] = [];

    for (const burst of [historyReplayBurst({ messages: twoTurns }), historyReplayBurst({ messages: twoTurns })]) {
      for (const post of burst as any[]) {
        if (post.type === 'clearHistory') applied.length = 0;
        else if (post.type === 'history-message') applied.push(post.message.id);
      }
    }

    assert.deepEqual(applied, ['u1', 'a1', 'u2', 'a2']);
  });
});
