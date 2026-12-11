import { COMPACT_CHECKPOINT_PREAMBLE } from '../bos/prompts/writing';
import type { ChatMessage, ToolCall } from './messages';

/**
 * The compaction trigger, ported from BSH's context-pressure reference
 * (`crates/bsh/src/runtime/compaction.rs`, priced by `crates/bsh/src/model.rs`).
 *
 * One request is priced — the rendered system prompt, the serialized tool
 * schemas, and every model-visible message — and the fold trips at one ceiling:
 * `min(budget − (maxTokens + 1024), 80% of budget)`. A fold retains 16% of the
 * budget verbatim. That is the point of the port: a small model window folds
 * earlier and a large one later, instead of every session tripping at the same
 * fixed 60 000-token / 40-message number that a 32K model blows past and a 1M
 * model never reaches.
 */

/** Four characters to a token, the fixed-density heuristic `bos/prompts/contract` uses. */
export const CHARS_PER_TOKEN = 4;
/** JSON framing around one content block. */
export const BLOCK_OVERHEAD = 4;
/** Role-field framing added to every priced message. */
export const ROLE_OVERHEAD = 4;
/** Headroom kept on top of the answer ceiling, so a fold never lands at the wall. */
export const OUTPUT_RESERVE_SLACK = 1_024;
/** Fraction of the context budget retained verbatim after an automatic fold. */
export const RETAIN_RATIO = 0.16;

export interface CompactionConfig {
  /**
   * Context window of the model, in tokens. 0 (or unknown) leaves the automatic
   * fold off: the reference triggers on a budget it knows, and a guessed budget
   * is what the fixed ceilings got wrong in both directions.
   */
  contextBudget: number;
  /** Output-token ceiling one answer may use; reserved out of `contextBudget`. */
  maxTokens: number;
  /** Token budget for the digest that replaces the folded span. */
  summaryMaxTokens: number;
}

export const DEFAULT_COMPACTION_CONFIG: CompactionConfig = {
  contextBudget: 0,
  maxTokens: 0,
  summaryMaxTokens: 2000,
};

/** What one request would send: the three surfaces the reference prices. */
export interface ContextPressure {
  messages: ChatMessage[];
  /** Characters of the rendered system prompt; 0 when the caller cannot see it. */
  systemPromptChars?: number;
  /** Characters of the serialized tool schemas the request carries. */
  toolsSchemaChars?: number;
}

/** The priced composition of one request, in estimated tokens. */
export interface ContextPrice {
  system: number;
  tools: number;
  messages: number;
  total: number;
}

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

/** One block's price: its density plus the JSON framing around it. */
export function priceBlock(chars: number): number {
  return chars > 0 ? Math.ceil(chars / CHARS_PER_TOKEN) + BLOCK_OVERHEAD : 0;
}

/** The system prompt's price: density plus role framing, zero when there is none. */
export function priceSystemPrompt(chars: number): number {
  return chars > 0 ? Math.ceil(chars / CHARS_PER_TOKEN) + ROLE_OVERHEAD : 0;
}

/** The tool schemas' price, from the serialized length the request carries. */
export function priceTools(jsonChars: number): number {
  return jsonChars > 0 ? Math.ceil(jsonChars / CHARS_PER_TOKEN) + BLOCK_OVERHEAD : 0;
}

/** One message's price: role framing, text, reasoning, and each tool call's args and result. */
export function priceMessage(msg: ChatMessage): number {
  let tokens = ROLE_OVERHEAD;
  const content = typeof msg.content === 'string' ? msg.content : '';
  if (content) tokens += priceBlock(content.length);
  const reasoning = typeof msg.reasoning === 'string' ? msg.reasoning : '';
  if (reasoning) tokens += priceBlock(reasoning.length);
  for (const call of msg.toolCalls ?? []) {
    tokens += priceBlock(typeof call?.name === 'string' ? call.name.length : 0);
    if (call?.args !== undefined) {
      let argsChars = 0;
      try {
        argsChars = JSON.stringify(call.args)?.length ?? 0;
      } catch {
        // Circular args never break the estimate.
      }
      tokens += priceBlock(argsChars);
    }
    if (typeof call?.result === 'string') tokens += priceBlock(call.result.length);
  }
  return tokens;
}

export function estimateMessageTokens(messages: ChatMessage[]): number {
  let tokens = 0;
  for (const m of messages) tokens += priceMessage(m);
  return tokens;
}

/** Price one request the way the reference's `contextBreakdown` does. */
export function priceContext(pressure: ContextPressure): ContextPrice {
  const system = priceSystemPrompt(pressure.systemPromptChars ?? 0);
  const tools = priceTools(pressure.toolsSchemaChars ?? 0);
  const messages = estimateMessageTokens(pressure.messages);
  return { system, tools, messages, total: system + tools + messages };
}

/** One message as a compact request sends it: no ids, no tool calls, no status. */
export interface CompactTranscriptMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** A message as the session holds it, reduced to what a compact request reads. */
export interface CompactSourceMessage {
  id?: string;
  role: string;
  content?: string;
  reasoning?: string;
}

/** What one compact request carries: the transcript and the summary it inherits. */
export interface CompactRequest {
  messages: CompactTranscriptMessage[];
  systemSummary?: string;
}

/**
 * The transcript a compact request sends, built in one place for every trigger:
 * `/compact`, the priced auto-fold and the 400 recovery.
 *
 * The three call sites each mapped the session by hand and drifted apart —
 * `/compact` sent the literal command turn and an empty assistant placeholder,
 * the automatic paths dropped reasoning — so the same session state produced
 * different prompts. One builder makes the prompt depend on the history alone,
 * never on which trigger asked for it.
 *
 * Only words travel. Reasoning is turn-local and never replayed across turns,
 * so BSH does not feed it to the compaction summarizer either, and the
 * checkpoint must not be written from it.
 *
 * `excludeIds` keeps a caller's own scaffolding (the `/compact` turn, its
 * streaming bubble) out of the transcript, so a manual fold sends exactly the
 * history an automatic one would.
 */
export function buildCompactTranscript(
  messages: readonly CompactSourceMessage[],
  options: { excludeIds?: readonly string[] } = {},
): CompactTranscriptMessage[] {
  const skip = new Set(options.excludeIds ?? []);
  const transcript: CompactTranscriptMessage[] = [];
  for (const message of messages) {
    if (message.id !== undefined && skip.has(message.id)) continue;
    const content = typeof message.content === 'string' ? message.content : '';
    const reasoning = typeof message.reasoning === 'string' ? message.reasoning.trim() : '';
    // A bubble with no words is UI state, not history: the placeholder
    // `/compact` opens, and the errored assistant turn a 400 leaves behind.
    if (!content.trim() && !reasoning) continue;
    transcript.push({ role: message.role === 'user' ? 'user' : 'assistant', content });
  }
  return transcript;
}

/** The whole request: the shared transcript plus the summary it carries forward. */
export function buildCompactRequest(
  messages: readonly CompactSourceMessage[],
  existingSummary?: string,
  options: { excludeIds?: readonly string[] } = {},
): CompactRequest {
  const transcript = buildCompactTranscript(messages, options);
  const summary = (existingSummary ?? '').trim();
  return summary
    ? { messages: transcript, systemSummary: summary }
    : { messages: transcript };
}

/**
 * The digest the summarizer reads, rendered the way BSH renders a folded span
 * (`render_for_summary`): one `[role] text` line per message, so the model can
 * tell a request from an answer.
 *
 * A prior checkpoint goes first, framed as BSH frames a replayed checkpoint
 * (`render_checkpoint`): the preamble plus one `<compacted-summary>` block. That
 * block is exactly what the instruction tells the summarizer not to copy
 * forward verbatim, so it travels in the transcript rather than in the system
 * prompt, where the instruction could not see it.
 */
export function renderCompactDigest(
  messages: readonly CompactTranscriptMessage[],
  priorSummary?: string,
): string {
  const lines: string[] = [];
  const prior = (priorSummary ?? '').trim();
  if (prior) {
    lines.push(`[user] ${COMPACT_CHECKPOINT_PREAMBLE}\n\n<compacted-summary>${prior}</compacted-summary>`);
  }
  for (const message of messages) lines.push(`[${message.role}] ${message.content}`);
  return lines.join('\n');
}

/**
 * The one ceiling both automatic triggers decide at: the budget minus the
 * answer's own reserve, never above 80% of the budget, never below 1 token.
 */
export function pressureCeiling(budget: number, maxTokens: number): number {
  if (!Number.isFinite(budget) || budget <= 0) return 0;
  const reserve = Math.max(0, Math.trunc(maxTokens)) + OUTPUT_RESERVE_SLACK;
  const headroom = Math.max(0, Math.trunc(budget) - reserve);
  return Math.max(1, Math.min(headroom, Math.floor(budget / 5) * 4));
}

/**
 * The verbatim budget one turn should retain, when it is over the pressure
 * ceiling; `null` when the request still fits (or when no budget is known).
 */
export function autoRetain(
  pressure: ContextPressure,
  config: CompactionConfig = DEFAULT_COMPACTION_CONFIG,
): number | null {
  const budget = Math.trunc(config.contextBudget);
  if (!Number.isFinite(budget) || budget <= 0) return null;
  if (priceContext(pressure).total < pressureCeiling(budget, config.maxTokens)) return null;
  return Math.trunc(budget * RETAIN_RATIO);
}

export function shouldCompact(
  pressure: ContextPressure,
  config: CompactionConfig = DEFAULT_COMPACTION_CONFIG,
): boolean {
  return autoRetain(pressure, config) !== null;
}

/**
 * Split history at the retain budget, newest first. The newest message is
 * always retained, even when it alone is over the budget: a fold that drops the
 * turn the model is answering is worse than one that overshoots.
 */
export function retainRecent(
  messages: ChatMessage[],
  retainTokens: number,
): { recent: ChatMessage[]; folded: ChatMessage[] } {
  const budget = Math.max(0, Math.trunc(retainTokens));
  let used = 0;
  let cut = messages.length;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const price = priceMessage(messages[i]!);
    if (cut < messages.length && used + price > budget) break;
    used += price;
    cut = i;
  }
  return { recent: messages.slice(cut), folded: messages.slice(0, cut) };
}

export function compactMessages(
  pressure: ContextPressure,
  config: CompactionConfig = DEFAULT_COMPACTION_CONFIG,
): CompactionResult {
  const retain = autoRetain(pressure, config);
  if (retain === null) {
    return { messages: pressure.messages, summary: '', wasCompacted: false, summarizedCount: 0 };
  }

  const { recent, folded } = retainRecent(pressure.messages, retain);
  return {
    messages: recent,
    summary: buildSummary(folded, config),
    wasCompacted: true,
    summarizedCount: folded.length,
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
  pressure: ContextPressure,
  existingSummary: string | undefined,
  config: CompactionConfig = DEFAULT_COMPACTION_CONFIG,
  summarizedCount = 0,
): { systemSummary: string; summarizedCount: number } {
  const messages = pressure.messages;
  const maxChars = config.summaryMaxTokens * 4;
  let systemSummary = existingSummary ?? '';
  let nextSummarized = Math.min(Math.max(summarizedCount, 0), messages.length);

  const compaction = compactMessages(pressure, config);
  if (compaction.wasCompacted) {
    const end = compaction.summarizedCount;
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
