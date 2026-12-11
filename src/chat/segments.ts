/**
 * Stream order of one assistant turn.
 *
 * A model interleaves thinking and writing: it reasons, writes, reasons again,
 * writes again. The transcript has to keep those blocks in the order they were
 * produced, so every token records which block it belongs to instead of piling
 * all reasoning into one string and all text into another. This module holds no
 * VS Code dependency so tests can drive it directly.
 */

export type MessageSegmentKind = 'reasoning' | 'text';

/** One thinking or writing block, in the order the model produced it. */
export interface MessageSegment {
  kind: MessageSegmentKind;
  text: string;
}

/**
 * Record a streamed token in the message's ordered block list. Tokens of the
 * open block's kind extend it; a switch between thinking and writing opens a
 * new block.
 */
export function recordSegment(
  segments: MessageSegment[],
  kind: MessageSegmentKind,
  text: string
): MessageSegment[] {
  if (!text) return segments;
  const last = segments[segments.length - 1];
  if (last && last.kind === kind) last.text += text;
  else segments.push({ kind, text });
  return segments;
}

/**
 * Blocks to render for a message. Stored messages carry `segments`; ones written
 * before segments existed only carry the two flat strings, for which the only
 * honest order is thinking-then-content.
 */
export function normalizeSegments(message: {
  content?: string;
  reasoning?: string;
  segments?: MessageSegment[];
}): MessageSegment[] {
  const segments = message.segments;
  if (Array.isArray(segments) && segments.length > 0) return segments;
  const out: MessageSegment[] = [];
  if (message.reasoning) out.push({ kind: 'reasoning', text: message.reasoning });
  if (message.content) out.push({ kind: 'text', text: message.content });
  return out;
}
