/**
 * Stream order of one assistant turn.
 *
 * A model interleaves thinking, writing and tool calls: it reasons, writes, calls
 * a tool, reasons again, writes again. The transcript has to keep those blocks in
 * the order they were produced, so every token records which block it belongs to
 * instead of piling all reasoning into one string and all text into another. This
 * module holds no VS Code dependency so tests can drive it directly.
 */

export type MessageSegmentKind = 'reasoning' | 'text' | 'tool';

/** One thinking, writing or tool block, in the order the model produced it. */
export interface MessageSegment {
  kind: MessageSegmentKind;
  /** Block text; for a tool block, the tool name. */
  text: string;
  /** For a tool block: the call id, so history renders its card in place. */
  toolId?: string;
}

/**
 * Record a streamed token in the message's ordered block list. Tokens of the
 * open block's kind extend it; a switch between thinking and writing opens a
 * new block.
 */
export function recordSegment(
  segments: MessageSegment[],
  kind: 'reasoning' | 'text',
  text: string
): MessageSegment[] {
  if (!text) return segments;
  const last = segments[segments.length - 1];
  if (last && last.kind === kind) last.text += text;
  else segments.push({ kind, text });
  return segments;
}

/**
 * Mark where a tool call sits in the turn. The marker splits the stream — text
 * written after the call opens a new block — so its card renders between the
 * blocks the model wrote either side of it instead of stacking at the bottom. A
 * call that announces itself twice (name, then args) keeps a single marker.
 */
export function recordToolSegment(
  segments: MessageSegment[],
  toolId: string,
  name: string
): MessageSegment[] {
  if (!toolId && !name) return segments;
  const last = segments[segments.length - 1];
  if (last && last.kind === 'tool' && (toolId ? last.toolId === toolId : last.text === name)) {
    return segments;
  }
  segments.push(toolId ? { kind: 'tool', text: name, toolId } : { kind: 'tool', text: name });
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
