/**
 * Shape of a stream `ToolResult` token across jsbos majors.
 *
 * jsbos 3 emitted `{ type, id, name, result }` (sometimes `text`), so the call id
 * could be matched against the id→name map built from `ToolCall` tokens.
 * jsbos 4 — the one ezbos 2.1.0 ships — emits `{ type, name, output, ms }`: the
 * call id is gone and the payload moved to `output`.
 *
 * Both shapes are accepted here so the worker's progress gate and the panel's
 * tool cards keep working; the id→name lookup stays as a fallback for tokens
 * that carry an id but no name.
 */
export interface ToolResultTokenLike {
  id?: string;
  name?: string;
  result?: unknown;
  text?: unknown;
  output?: unknown;
}

export interface ResolvedToolResult {
  /** Call id, or '' when the token carries none (jsbos 4). */
  id: string;
  /** Tool name, or '' when neither the token nor the lookup knows it. */
  name: string;
  /** Raw tool payload, undefined when the token carried none. */
  payload: unknown;
}

export function resolveToolResult(
  token: ToolResultTokenLike | null | undefined,
  lookup: (id: string) => string | undefined,
): ResolvedToolResult {
  const id = token?.id ?? '';
  const name = token?.name || lookup(id) || '';
  const payload = token?.result ?? token?.text ?? token?.output;
  return { id, name, payload };
}
