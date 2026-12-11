import type { ChatMessage, ExtToWebViewMessage } from './messages.js';

/** The part of a session the transcript replay needs. */
export interface TranscriptSource {
  messages: ReadonlyArray<ChatMessage>;
  isCompacted?: boolean;
  compactedSummary?: string;
}

function summaryMessage(summary: string): ChatMessage {
  return {
    id: `compaction_summary_${Date.now()}`,
    role: 'assistant',
    content: `## Session Compaction Summary\n\n${summary}`,
    reasoning: '',
    segments: [],
    toolCalls: [],
    timestamp: Date.now(),
    status: 'complete',
  };
}

/**
 * The message burst that shows a restored conversation: `clearHistory` first,
 * then one `history-message` per message.
 *
 * The clear travels with the messages so every replay is authoritative — the
 * burst describes the *whole* transcript. Posting the messages on their own,
 * which is what re-showing the chat view used to do, appended a second copy of
 * the history underneath the copy that was already on screen: two turns showed
 * up as four.
 *
 * A session with nothing to show yields no burst at all, so the caller keeps
 * the welcome card instead of wiping the transcript for an empty replay.
 */
export function historyReplayBurst(transcript: TranscriptSource): ExtToWebViewMessage[] {
  const messages = transcript.messages ?? [];
  if (messages.length > 0) {
    return [
      { type: 'clearHistory' },
      ...messages.map((message) => ({ type: 'history-message', message } as ExtToWebViewMessage)),
    ];
  }
  if (transcript.isCompacted && transcript.compactedSummary) {
    return [
      { type: 'clearHistory' },
      { type: 'history-message', message: summaryMessage(transcript.compactedSummary) },
    ];
  }
  return [];
}
