/**
 * The `[agent]` run-shape keys, parsed without touching VS Code or the worker.
 *
 * Kept beside the factory (which is what consumes the values) so the parsing
 * rules — which key, which direction, which clamp — stay testable in plain
 * node, and so the extension's settings module has one place to read them.
 */

export interface AgentRunOptions {
  /** ReAct steps one run may take. */
  maxSteps?: number;
  /** Characters one tool result may add to the model context. */
  toolOutputCap?: number;
  /** Send-side history ceiling in tokens; 0 disables ageing and mid-turn compaction. */
  contextBudget?: number;
  /** Output-token ceiling for one model response; unset keeps the engine's. */
  maxTokens?: number;
  /** Retries after the first attempt on a transient provider failure; unset keeps the engine's. */
  maxRetries?: number;
  /** Alternate endpoints tried in order when the primary model call fails. */
  fallbacks?: FallbackEndpoint[];
}

/** One alternate endpoint the engine tries when the primary model call fails. */
export interface FallbackEndpoint {
  baseUrl: string;
  model: string;
  /** API key for the fallback endpoint; empty when it needs none. */
  apiKey?: string;
}

/**
 * Output tokens one chat answer may produce when `[agent] max_output_tokens` is
 * unset. The engine stops a response at 4096, which truncates a paper section or
 * a long document mid-sentence; Trinno raises it and lets the config change it.
 *
 * It lives here, beside the parser, because both sides need the number: the
 * worker's `DEFAULT_CHAT_RUN_SHAPE` and the extension host's compaction ceiling,
 * which must reserve the same answer budget without importing the engine.
 */
export const DEFAULT_OUTPUT_TOKENS = 16_384;

interface LimitRule {
  option: Exclude<keyof AgentRunOptions, 'fallbacks'>;
  key: string;
  min: number;
  max: number;
}

/**
 * Only the keys the block actually sets survive, so an absent `[agent]` leaves
 * `DEFAULT_CHAT_RUN_SHAPE` in charge rather than pinning a duplicate default
 * here. Values are truncated and clamped; junk is dropped, never thrown on —
 * this reads a hand-edited TOML file.
 */
const RULES: LimitRule[] = [
  { option: 'maxSteps', key: 'max_iterations', min: 1, max: 1000 },
  // 0 is not forwarded to `withToolOutputCap`: ezbos documents no meaning for it
  // there, so a hand-edited 0 would either cap every result at nothing or drop
  // the cap the config block is meant to set. It reads as "not set" instead, and
  // Trinno's own 16 000-character cap stays in force.
  { option: 'toolOutputCap', key: 'tool_output_cap', min: 1, max: 1_000_000 },
  // 0 is meaningful here: ezbos documents 0 as "ageing off".
  { option: 'contextBudget', key: 'context_budget', min: 0, max: 4_000_000 },
  // Unset keeps the engine's 4096; only a positive value overrides it, because
  // 0 means "engine default" to nobody and would cap every answer at nothing.
  { option: 'maxTokens', key: 'max_output_tokens', min: 1, max: 1_000_000 },
  // Retries after the first attempt on a transient provider failure. 0 is
  // meaningful here — "no retries" — so it is forwarded, not dropped.
  { option: 'maxRetries', key: 'max_retries', min: 0, max: 10 },
];

function readLimit(raw: unknown, min: number, max: number): number | undefined {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return undefined;
  // A key whose floor is 1 treats 0 and negatives as "not set" rather than as a
  // value to clamp: a 1-step run and a 1-token answer are never what was meant.
  if (min > 0 && n <= 0) return undefined;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/**
 * Parse `[[agent.fallback]]` entries into the shape the engine's `withFallback`
 * wants. An entry needs a `base_url` and a `model`; anything else is dropped
 * rather than throwing, matching the hand-edited-TOML tolerance of the rest of
 * this parser. `api_key` is optional (a local endpoint may need none).
 */
export function parseFallbacks(agentBlock: unknown): FallbackEndpoint[] {
  const block = (agentBlock && typeof agentBlock === 'object' ? agentBlock : {}) as Record<string, unknown>;
  const raw = block.fallback;
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  const out: FallbackEndpoint[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const baseUrl = typeof e.base_url === 'string' ? e.base_url.trim() : '';
    const model = typeof e.model === 'string' ? e.model.trim() : '';
    if (!baseUrl || !model) continue;
    const apiKey = typeof e.api_key === 'string' && e.api_key.trim() ? e.api_key.trim() : undefined;
    out.push(apiKey ? { baseUrl, model, apiKey } : { baseUrl, model });
  }
  return out;
}

export function parseAgentRunOptions(agentBlock: unknown): AgentRunOptions {
  const block = (agentBlock && typeof agentBlock === 'object' ? agentBlock : {}) as Record<string, unknown>;
  const options: AgentRunOptions = {};
  for (const { option, key, min, max } of RULES) {
    const value = readLimit(block[key], min, max);
    if (value === undefined) continue;
    options[option] = value;
  }
  const fallbacks = parseFallbacks(agentBlock);
  if (fallbacks.length > 0) options.fallbacks = fallbacks;
  return options;
}
