import type { ChatMessage, ToolCall } from './messages';

export interface CompactionConfig {
  maxMessages: number;
  keepRecent: number;
  summaryMaxTokens: number;
  /**
   * Token budget for the live context. Compaction trips on this as well as on
   * `maxMessages`: a message count alone misses the case that actually breaks
   * long research runs — a dozen messages carrying 100K-char tool output.
   */
  maxContextTokens: number;
}

export const DEFAULT_COMPACTION_CONFIG: CompactionConfig = {
  maxMessages: 40,
  keepRecent: 10,
  summaryMaxTokens: 2000,
  maxContextTokens: 60_000,
};

export interface CompactionResult {
  messages: ChatMessage[];
  summary: string;
  wasCompacted: boolean;
  /** How many leading messages `summary` now covers (0 when not compacted). */
  summarizedCount: number;
}

/** Tools whose `args` name a file the agent produced. */
const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'apply_patch', 'ast_edit', 'papers_download']);
const PATH_KEYS = ['filePath', 'path', 'targetPath', 'target_file', 'outputDir'];

/** ≈4 chars per token, matching bos/prompts/contract.estimateTokens. */
export function estimateMessageChars(msg: ChatMessage): number {
  const content = typeof msg.content === 'string' ? msg.content : '';
  const reasoning = typeof msg.reasoning === 'string' ? msg.reasoning : '';
  let toolChars = 0;
  for (const call of msg.toolCalls ?? []) {
    if (typeof call?.result === 'string') toolChars += call.result.length;
    if (call?.args !== undefined) {
      try {
        toolChars += JSON.stringify(call.args)?.length ?? 0;
      } catch {
        // Circular args never break the estimate.
      }
    }
  }
  return content.length + reasoning.length + toolChars;
}

export function estimateMessageTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const m of messages) chars += estimateMessageChars(m);
  return Math.ceil(chars / 4);
}

export function shouldCompact(messages: ChatMessage[], config: CompactionConfig): boolean {
  if (messages.length > config.maxMessages) return true;
  return estimateMessageTokens(messages) > config.maxContextTokens;
}

export function compactMessages(
  messages: ChatMessage[],
  config: CompactionConfig = DEFAULT_COMPACTION_CONFIG,
): CompactionResult {
  if (!shouldCompact(messages, config)) {
    return { messages, summary: '', wasCompacted: false, summarizedCount: 0 };
  }

  const keepCount = config.keepRecent;
  const toCompact = messages.slice(0, -keepCount);
  const recent = messages.slice(-keepCount);

  const summary = buildSummary(toCompact, config);

  return {
    messages: recent,
    summary,
    wasCompacted: true,
    summarizedCount: toCompact.length,
  };
}

/**
 * Compaction used to cut every message down to 200/300 chars, which dropped
 * the three things a resumed research run actually needs: what the user asked
 * for, which files were produced, and what failed. The digest keeps those
 * first and sheds chat prose first when the budget runs out.
 */
interface DigestSection {
  title: string;
  lines: string[];
  /** Lower = kept first when the budget is tight. */
  priority: number;
}

function oneLine(text: unknown, max: number): string {
  if (typeof text !== 'string') return '';
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}

function toolPath(args: unknown): string | null {
  if (!args || typeof args !== 'object') return null;
  const record = args as Record<string, unknown>;
  for (const key of PATH_KEYS) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function toolFailure(call: ToolCall): string | null {
  if (call?.status !== 'error') return null;
  const detail = oneLine(call.result, 200) || 'failed with no message';
  return `- ${call.name}: ${detail}`;
}

function summarizeMessages(messages: ChatMessage[]): DigestSection[] {
  const requests: string[] = [];
  const artifacts: string[] = [];
  const failures: string[] = [];
  const decisions: string[] = [];
  const toolCounts = new Map<string, number>();
  const seen = new Set<string>();

  const pushUnique = (bucket: string[], line: string, cap: number): void => {
    if (bucket.length >= cap || seen.has(line)) return;
    seen.add(line);
    bucket.push(line);
  };

  for (const msg of messages) {
    if (msg.role === 'user') {
      const text = oneLine(msg.content, 240);
      if (text) pushUnique(requests, '- ' + text, 40);
      continue;
    }
    for (const call of msg.toolCalls ?? []) {
      if (!call?.name) continue;
      toolCounts.set(call.name, (toolCounts.get(call.name) ?? 0) + 1);
      const failure = toolFailure(call);
      if (failure) pushUnique(failures, failure, 20);
      if (WRITE_TOOLS.has(call.name) && call.status !== 'error') {
        const p = toolPath(call.args);
        if (p) pushUnique(artifacts, '- ' + p, 30);
      }
    }
    if (msg.role === 'assistant') {
      const text = oneLine(msg.content, 200);
      if (text) pushUnique(decisions, '- ' + text, 6);
    }
  }

  const sections: DigestSection[] = [];
  if (requests.length) sections.push({ title: '### Requests', lines: requests, priority: 1 });
  if (artifacts.length) sections.push({ title: '### Artifacts written', lines: artifacts, priority: 2 });
  if (failures.length) sections.push({ title: '### Tool failures (do not repeat blindly)', lines: failures, priority: 3 });
  if (decisions.length) sections.push({ title: '### Recent assistant conclusions', lines: decisions, priority: 4 });
  if (toolCounts.size) {
    const usage = [...toolCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, n]) => `${name}×${n}`)
      .join(', ');
    sections.push({ title: '### Tools used', lines: [usage], priority: 5 });
  }
  return sections;
}

function buildSummary(messages: ChatMessage[], config: CompactionConfig): string {
  const header = `## Compacted history (${messages.length} earlier messages)`;
  const budget = config.summaryMaxTokens * 4;

  const kept: DigestSection[] = [];
  let used = header.length;
  let dropped = 0;
  for (const section of summarizeMessages(messages).sort((a, b) => a.priority - b.priority)) {
    const cost = section.title.length + 1 + section.lines.join('\n').length + 1;
    if (used + cost > budget) {
      dropped += 1;
      continue;
    }
    kept.push(section);
    used += cost;
  }

  const body = kept.map(s => `${s.title}\n${s.lines.join('\n')}`).join('\n\n');
  const note = dropped > 0 ? `\n\n[${dropped} lower-priority section(s) omitted to fit the summary budget]` : '';
  return `${header}\n\n${body}${note}`.trimEnd();
}

/**
 * Cap a summary while keeping both anchors: the opening (the original goal)
 * and the newest chunks. A plain head-slice loses the goal as soon as the
 * first compaction overflows, which is exactly what a long run cannot afford.
 */
function fitWithAnchors(text: string, maxChars: number): string {
  const chunks = text.split('\n\n');
  const marker = '[intermediate history dropped to fit the summary budget]';
  if (chunks.length <= 2) {
    return text.slice(0, maxChars) + '\n...[truncated]';
  }
  const head = chunks[0]!;
  const tail: string[] = [];
  let used = head.length + marker.length + 4;
  for (let i = chunks.length - 1; i >= 1; i--) {
    const chunk = chunks[i]!;
    if (used + chunk.length + 2 > maxChars) break;
    tail.unshift(chunk);
    used += chunk.length + 2;
  }
  if (tail.length === 0) return (head + '\n\n' + marker).slice(0, maxChars);
  return [head, marker, ...tail].join('\n\n');
}

/**
 * Build the system summary for the next call.
 *
 * `summarizedCount` is the watermark: how many leading messages an earlier
 * summary already covers. Without it every turn re-summarised the same history
 * and appended it again, so the "summary" grew every message and re-told the
 * same work. Pass the returned `summarizedCount` back on the next turn.
 */
export function buildContextWithSummary(
  messages: ChatMessage[],
  existingSummary: string | undefined,
  config: CompactionConfig = DEFAULT_COMPACTION_CONFIG,
  summarizedCount = 0,
): { systemSummary: string; summarizedCount: number } {
  const maxChars = config.summaryMaxTokens * 4;
  let systemSummary = existingSummary ?? '';
  let nextSummarized = Math.min(Math.max(summarizedCount, 0), messages.length);

  const compaction = compactMessages(messages, config);
  if (compaction.wasCompacted) {
    const end = Math.max(0, messages.length - config.keepRecent);
    const pending = messages.slice(Math.min(nextSummarized, end), end);
    if (pending.length > 0) {
      const part = buildSummary(pending, config);
      systemSummary = systemSummary
        ? `${systemSummary}\n\n[Earlier conversation continued...]\n\n${part}`
        : part;
      nextSummarized = end;
    }
  }

  if (systemSummary.length > maxChars) {
    systemSummary = fitWithAnchors(systemSummary, maxChars);
  }

  return { systemSummary, summarizedCount: nextSummarized };
}
