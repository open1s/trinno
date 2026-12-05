/**
 * A marker for a value the model failed to produce.
 *
 * Fallback paths (unparsable reply, no reply at all) used to return a plausible
 * number or object, and every caller then treated it as model output. A marked
 * value instead carries the fact that it is unavailable, so a caller can say so
 * rather than present a guess as a measurement.
 *
 * Dependency-free on purpose (no vscode, no network, no logger) so it can be
 * unit-tested in plain mocha.
 */
export interface DegradedValue {
  degraded: true;
  reason: string;
}

/** Mark a value as unavailable because the model failed, with the cause. */
export function degraded(reason: string): DegradedValue {
  return { degraded: true, reason };
}

/** True only for a well-formed marker: `degraded: true` plus a string reason. */
export function isDegraded(value: unknown): value is DegradedValue {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { degraded?: unknown; reason?: unknown };
  return candidate.degraded === true && typeof candidate.reason === 'string';
}
