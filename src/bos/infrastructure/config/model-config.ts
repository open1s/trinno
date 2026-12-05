export interface ModelConfig {
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  apiMode?: string;
  reasoningEffort?: string;
  /**
   * Per-role overrides of the fields above. Optional: with no routes the whole
   * routing feature is inert and every call reads the global config unchanged.
   */
  routes?: ModelRouteOverrides;
}

/** The call shapes that may be routed to a different model. */
export type ModelRole = 'default' | 'reasoning' | 'extract';

/**
 * Route table keyed by role. Each entry has the ModelConfig shape; only the
 * fields it actually sets are applied, so a route can change just `model` and
 * inherit the endpoint and credentials from the global config.
 */
export type ModelRouteOverrides = Partial<Record<Exclude<ModelRole, 'default'>, ModelConfig>>;

/** Env var that carries a route: TRINNO_MODEL_ROUTE_REASONING, ..._EXTRACT. */
const ENV_PREFIX = 'TRINNO_MODEL_ROUTE_';

/** Field order of the compact `model|baseUrl|apiKey|apiMode|reasoningEffort` form. */
const COMPACT_FIELD_ORDER = ['model', 'baseUrl', 'apiKey', 'apiMode', 'reasoningEffort'] as const;

/**
 * Copy the recognised ModelConfig fields of `raw`, dropping anything that is
 * not a non-empty string. Undefined fields are omitted rather than set to
 * undefined, so merging the result over the base keeps the base value.
 */
function pickModelFields(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const record = raw as Record<string, unknown>;
  for (const field of COMPACT_FIELD_ORDER) {
    const value = record[field];
    if (typeof value === 'string' && value.length > 0) out[field] = value;
  }
  return out;
}

/** Parse `model|baseUrl|apiKey|apiMode|reasoningEffort`; empty segments are skipped. */
function parseCompactRoute(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const segments = text.split('|');
  for (let i = 0; i < segments.length && i < COMPACT_FIELD_ORDER.length; i++) {
    const field = COMPACT_FIELD_ORDER[i];
    const segment = (segments[i] ?? '').trim();
    if (field && segment.length > 0) out[field] = segment;
  }
  return out;
}

/**
 * Read the env override for one role. Never throws: an unset, empty, malformed
 * or non-object value yields null, and the caller falls through to the base.
 */
function readEnvRoute(role: ModelRole): Record<string, string> | null {
  if (typeof process === 'undefined' || !process.env) return null;

  const raw = process.env[ENV_PREFIX + role.toUpperCase()];
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.length === 0) return null;

  // Anything that looks like a JSON value is parsed as one, so a JSON string,
  // array or literal (a non-object) is rejected instead of being read as a
  // model name by the compact parser below.
  const first = text.charAt(0);
  const looksJson = first === '{' || first === '[' || first === '"'
    || text === 'null' || text === 'true' || text === 'false';
  if (looksJson) {
    try {
      const fields = pickModelFields(JSON.parse(text));
      return Object.keys(fields).length > 0 ? fields : null;
    } catch {
      return null;
    }
  }

  const fields = parseCompactRoute(text);
  return Object.keys(fields).length > 0 ? fields : null;
}

/**
 * The model settings a call should use.
 *
 * Routing is opt-in and inert until configured: without a role, or for the
 * 'default' role, this returns the global config object exactly as stored, so
 * existing callers see no behaviour change. Resolution order for a specific
 * role:
 *
 * 1. the global config `(globalThis as any).__TRP_MODEL_CONFIG` as the base;
 * 2. `base.routes[role]` — per-role overrides of the same shape as ModelConfig;
 * 3. `process.env.TRINNO_MODEL_ROUTE_<ROLE>`, either a JSON object or the
 *    compact `model|baseUrl|apiKey|apiMode|reasoningEffort` string (empty
 *    segments skipped);
 * 4. otherwise the base untouched.
 *
 * An override is merged into a new object, never into the base itself, and
 * omitted override fields leave the base value in place. Malformed env values
 * are ignored silently — this runs on every model call, so it must never throw.
 */
export function getModelConfig(role?: ModelRole): ModelConfig {
  const base = ((globalThis as any).__TRP_MODEL_CONFIG || {}) as ModelConfig;
  if (!role || role === 'default') return base;

  try {
    const routes = base.routes;
    const fromRoutes = routes ? routes[role as Exclude<ModelRole, 'default'>] : undefined;
    const routeFields = pickModelFields(fromRoutes);
    if (Object.keys(routeFields).length > 0) return { ...base, ...routeFields };

    const envFields = readEnvRoute(role);
    if (envFields) return { ...base, ...envFields };
  } catch {
    // A hostile global config must not break the call path.
  }

  return base;
}
