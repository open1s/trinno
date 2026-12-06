/**
 * Text-level editing of `chat.remoteAgentHosts` in the user's `settings.json`.
 *
 * A plain editor window has no `chat.remoteAgentHosts` setting registered — only
 * the Agents window does — so `WorkspaceConfiguration.update` throws there and
 * writing the user settings file is the only way to register Trinno for the
 * Agents window. That file is JSONC and hand-formatted, so nothing here
 * re-serialises it: only the elements Trinno owns are rewritten, and comments,
 * ordering and indentation of everything else survive byte for byte.
 *
 * Everything here is pure text in, text out, so it is unit-testable without a
 * VS Code instance.
 */

/** One entry of `chat.remoteAgentHosts`, as VS Code validates it. */
export interface AgentHostEntry {
  address: string;
  name: string;
  connectionToken?: string;
}

export const SETTING_KEY = 'chat.remoteAgentHosts';

/** The name Trinno registers under, and the marker used to replace its own entry. */
export const HOST_NAME = 'Trinno';

/** Thrown when the settings text is not parseable, so callers can refuse to write. */
export class SettingsParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsParseError';
  }
}

interface Span {
  start: number;
  end: number;
}

const at = (text: string, index: number): string => text[index] ?? '';

/**
 * Blank out comments and trailing commas so `JSON.parse` accepts JSONC.
 *
 * Characters are replaced by spaces rather than removed so every offset keeps
 * pointing at the same place in the original text.
 */
function stripJsonc(text: string): string {
  const out = text.split('');
  let i = 0;
  while (i < text.length) {
    const ch = at(text, i);
    if (ch === '"') {
      i++;
      while (i < text.length) {
        if (at(text, i) === '\\') {
          i += 2;
          continue;
        }
        if (at(text, i) === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '/' && at(text, i + 1) === '/') {
      while (i < text.length && at(text, i) !== '\n') {
        out[i] = ' ';
        i++;
      }
      continue;
    }
    if (ch === '/' && at(text, i + 1) === '*') {
      while (i < text.length && !(at(text, i) === '*' && at(text, i + 1) === '/')) {
        if (at(text, i) !== '\n') out[i] = ' ';
        i++;
      }
      if (i < text.length) {
        out[i] = ' ';
        out[i + 1] = ' ';
        i += 2;
      }
      continue;
    }
    if (ch === ',') {
      // A comma is trailing when the next meaningful character closes a scope.
      let j = i + 1;
      while (j < text.length && /\s/.test(at(text, j))) j++;
      if (at(text, j) === '}' || at(text, j) === ']') out[i] = ' ';
    }
    i++;
  }
  return out.join('');
}

/** Parse JSONC text. An empty or comment-only file is an empty settings object. */
export function parseSettings(text: string): Record<string, unknown> {
  const stripped = stripJsonc(text);
  if (stripped.trim().length === 0) return {};
  let value: unknown;
  try {
    value = JSON.parse(stripped);
  } catch (error) {
    throw new SettingsParseError(error instanceof Error ? error.message : String(error));
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SettingsParseError('the settings file does not contain a JSON object');
  }
  return value as Record<string, unknown>;
}

function skipTrivia(text: string, index: number, end = text.length): number {
  let i = index;
  while (i < end) {
    const ch = at(text, i);
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '/' && at(text, i + 1) === '/') {
      while (i < end && at(text, i) !== '\n') i++;
      continue;
    }
    if (ch === '/' && at(text, i + 1) === '*') {
      i += 2;
      while (i < end && !(at(text, i) === '*' && at(text, i + 1) === '/')) i++;
      i += 2;
      continue;
    }
    return i;
  }
  return i;
}

/** End offset of the value that starts at `start`, excluding a following comma. */
function scanValueEnd(text: string, start: number): number {
  let i = start;
  let depth = 0;
  while (i < text.length) {
    const ch = at(text, i);
    if (ch === '"') {
      i++;
      while (i < text.length) {
        if (at(text, i) === '\\') {
          i += 2;
          continue;
        }
        if (at(text, i) === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '/' && at(text, i + 1) === '/') {
      while (i < text.length && at(text, i) !== '\n') i++;
      continue;
    }
    if (ch === '/' && at(text, i + 1) === '*') {
      i += 2;
      while (i < text.length && !(at(text, i) === '*' && at(text, i + 1) === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      if (depth === 0) return i;
      depth--;
    } else if (ch === ',' && depth === 0) {
      return i;
    }
    i++;
  }
  return i;
}

interface PropertySpan {
  /** Offset of the opening quote of the key. */
  keyStart: number;
  valueStart: number;
  valueEnd: number;
}

/** The span of a top-level property, or undefined when it is absent. */
function findTopLevelProperty(text: string, key: string): PropertySpan | undefined {
  let i = 0;
  let depth = 0;
  while (i < text.length) {
    const ch = at(text, i);
    if (ch === '/' && (at(text, i + 1) === '/' || at(text, i + 1) === '*')) {
      i = skipTrivia(text, i);
      continue;
    }
    if (ch === '"') {
      const keyStart = i;
      i++;
      while (i < text.length) {
        if (at(text, i) === '\\') {
          i += 2;
          continue;
        }
        if (at(text, i) === '"') {
          i++;
          break;
        }
        i++;
      }
      const afterKey = skipTrivia(text, i);
      if (depth === 1 && at(text, afterKey) === ':') {
        const valueStart = skipTrivia(text, afterKey + 1);
        const valueEnd = scanValueEnd(text, valueStart);
        let name: string | undefined;
        try {
          name = JSON.parse(text.slice(keyStart, i)) as string;
        } catch {
          name = undefined;
        }
        if (name === key) return { keyStart, valueStart, valueEnd };
        i = valueEnd;
        continue;
      }
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    i++;
  }
  return undefined;
}

/** Spans of the elements inside an array body, whitespace and comments excluded. */
function elementSpans(text: string, bodyStart: number, bodyEnd: number): Span[] {
  const spans: Span[] = [];
  let i = bodyStart;
  while (i < bodyEnd) {
    i = skipTrivia(text, i, bodyEnd);
    if (i >= bodyEnd) break;
    const end = Math.min(scanValueEnd(text, i), bodyEnd);
    if (end <= i) break;
    spans.push({ start: i, end });
    i = skipTrivia(text, end, bodyEnd);
    if (at(text, i) === ',') i++;
  }
  return spans;
}

function entryName(raw: string): string | undefined {
  try {
    const parsed = JSON.parse(stripJsonc(raw)) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const name = (parsed as { name?: unknown }).name;
    return typeof name === 'string' ? name : undefined;
  } catch {
    return undefined;
  }
}

/** The hosts already listed, ignoring anything that is not a host entry. */
export function readEntries(value: unknown): AgentHostEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is AgentHostEntry =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as { address?: unknown }).address === 'string' &&
      typeof (item as { name?: unknown }).name === 'string',
  );
}

function sameEntry(a: AgentHostEntry, b: AgentHostEntry): boolean {
  return (
    a.address === b.address &&
    a.name === b.name &&
    (a.connectionToken ?? '') === (b.connectionToken ?? '')
  );
}

function serializeEntry(entry: AgentHostEntry, indent: string): string {
  return JSON.stringify(entry, null, 2)
    .split('\n')
    .map((line, index) => (index === 0 ? line : indent + line))
    .join('\n');
}

/** The leading whitespace of the line that `offset` sits on. */
function lineIndent(text: string, offset: number): string {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const match = /^[ \t]*/.exec(text.slice(lineStart, offset));
  return match ? match[0] : '';
}

/**
 * Remove the elements `remove` covers, then (optionally) put one new element
 * first. Other elements keep their own text, so their comments survive.
 */
function rewriteArrayBody(body: string, remove: Span[], entryText?: string): string {
  let kept = body;
  for (const span of [...remove].sort((a, b) => b.start - a.start)) {
    let start = span.start;
    let end = span.end;
    // Take the separating comma with the element, so no dangling comma is left.
    let after = end;
    while (after < kept.length && /\s/.test(at(kept, after))) after++;
    if (at(kept, after) === ',') {
      end = after + 1;
    } else {
      let before = start - 1;
      while (before >= 0 && /\s/.test(at(kept, before))) before--;
      if (at(kept, before) === ',') start = before;
    }
    kept = kept.slice(0, start) + kept.slice(end);
  }
  if (!entryText) return kept;

  const core = kept.trim();
  if (core.length === 0) {
    const indent = lineIndent(kept, kept.length - 1) || '  ';
    return `\n${indent}${entryText}\n${lineIndent(body, body.length - 1)}`;
  }
  const lead = kept.slice(0, kept.length - kept.trimStart().length);
  const indent = lead.includes('\n') ? lead.slice(lead.lastIndexOf('\n') + 1) : '  ';
  const trail = kept.slice(kept.trimEnd().length);
  const prefix = lead.includes('\n') ? lead : `\n${indent}`;
  const suffix = trail.includes('\n') ? trail : `\n${indent.slice(0, Math.max(0, indent.length - 2))}`;
  return `${prefix}${entryText},\n${indent}${core}${suffix}`;
}

/**
 * Insert, refresh or drop Trinno's entry in `chat.remoteAgentHosts`.
 *
 * Passing `null` removes the entry (and the property, if it was the only one),
 * which is how a disabled host cleans up after itself. The text is returned
 * unchanged when the merge would not change anything, so callers can skip the
 * write and the Agents window does not see a spurious settings change.
 */
export function mergeAgentHostEntry(text: string, entry: AgentHostEntry | null): string {
  const parsed = parseSettings(text);
  const current = readEntries(parsed[SETTING_KEY]);
  const kept = current.filter((item) => item.name !== HOST_NAME);
  const next = entry ? [...kept, entry] : kept;

  const unchanged =
    next.length === current.length &&
    next.every((item, index) => sameEntry(item, current[index] ?? item));
  if (unchanged) return text;

  const span = findTopLevelProperty(text, SETTING_KEY);
  const isArray = span !== undefined && at(text, span.valueStart) === '[';

  if (!span || !isArray) {
    if (!entry) return text;
    const indent = '  ';
    const property = `"${SETTING_KEY}": [\n${indent}  ${serializeEntry(entry, `${indent}  `)}\n${indent}]`;
    const firstBrace = text.indexOf('{');
    if (firstBrace < 0) return `{\n${indent}${property}\n}\n`;
    const rest = text.slice(firstBrace + 1);
    const hasContent = rest.trim().length > 0 && at(rest.trimStart(), 0) !== '}';
    if (!hasContent) return `${text.slice(0, firstBrace + 1)}\n${indent}${property}\n${rest.trimStart()}`;
    // `rest` already starts with the newline before the first existing setting.
    return `${text.slice(0, firstBrace + 1)}\n${indent}${property},${rest}`;
  }

  const bodyStart = span.valueStart + 1;
  const bodyEnd = span.valueEnd - 1;
  const elements = elementSpans(text, bodyStart, bodyEnd);
  const remove = elements
    .filter((item) => entryName(text.slice(item.start, item.end)) === HOST_NAME)
    .map((item) => ({ start: item.start - bodyStart, end: item.end - bodyStart }));

  const body = text.slice(bodyStart, bodyEnd);
  const first = elements[0];
  // List elements sit one level deeper than the key; an empty array has no
  // element to measure, so fall back to two spaces past the key.
  const entryIndent = first
    ? lineIndent(text, first.start)
    : `${lineIndent(text, span.keyStart)}  `;
  const rewritten = rewriteArrayBody(
    body,
    remove,
    entry ? serializeEntry(entry, `${entryIndent}  `) : undefined,
  );

  const droppedEverything = !entry && kept.length === 0;
  if (droppedEverything && rewritten.trim().length === 0) {
    // Nothing left to list: take the whole property out, comma and all, from
    // the start of its line so no indentation is left behind.
    const lineStart = text.lastIndexOf('\n', span.keyStart - 1) + 1;
    let start = /^[ \t]*$/.test(text.slice(lineStart, span.keyStart)) ? lineStart : span.keyStart;
    let end = span.valueEnd;
    let after = end;
    while (after < text.length && /\s/.test(at(text, after))) after++;
    if (at(text, after) === ',') {
      end = after + 1;
    } else {
      let before = start - 1;
      while (before >= 0 && /\s/.test(at(text, before))) before--;
      if (at(text, before) === ',') start = before;
    }
    if (start === lineStart) {
      // The property owned a whole line, so take the rest of that line too.
      while (end < text.length && at(text, end) !== '\n') end++;
      if (at(text, end) === '\n') end++;
    }
    return `${text.slice(0, start)}${text.slice(end)}`;
  }

  return `${text.slice(0, bodyStart)}${rewritten}${text.slice(bodyEnd)}`;
}

/**
 * Force a top-level boolean setting to `value`.
 *
 * `chat.remoteAgentHostsEnabled` has to be `true` before the Agents window dials
 * anything, and it is not a settable configuration outside that window either, so
 * it is written here the same way the host list is. The text comes back unchanged
 * when the setting already holds the wanted value.
 */
export function mergeSettingBoolean(text: string, key: string, value: boolean): string {
  const parsed = parseSettings(text);
  if (parsed[key] === value) return text;

  const span = findTopLevelProperty(text, key);
  if (span) {
    return `${text.slice(0, span.valueStart)}${JSON.stringify(value)}${text.slice(span.valueEnd)}`;
  }

  const indent = '  ';
  const property = `"${key}": ${JSON.stringify(value)}`;
  const firstBrace = text.indexOf('{');
  if (firstBrace < 0) return `{\n${indent}${property}\n}\n`;
  const rest = text.slice(firstBrace + 1);
  const hasContent = rest.trim().length > 0 && at(rest.trimStart(), 0) !== '}';
  if (!hasContent) return `${text.slice(0, firstBrace + 1)}\n${indent}${property}\n${rest.trimStart()}`;
  return `${text.slice(0, firstBrace + 1)}\n${indent}${property},${rest}`;
}
