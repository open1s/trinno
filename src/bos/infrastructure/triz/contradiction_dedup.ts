/**
 * Duplicate detection and merging for recorded contradiction-matrix rows.
 *
 * Pure module: no vscode, no network, no logging, no filesystem, so it runs
 * under bare mocha. The only import is the canonical 39-parameter table, so
 * wording variants fold onto the spelling the matrix itself uses instead of a
 * second copy of that table living here.
 *
 * A recorded row is one engineering contradiction — improving A while
 * worsening B — plus the inventive principles applied:
 *
 *   { improving: '参数 9 - Speed', worsening: 'Loss of energy', principles: [35, 27], count: 2 }
 *
 * The same contradiction arrives repeatedly with trivially different wording;
 * every read path runs rows through dedupeContradictions() first, which merges
 * a wording variant into the first row it saw instead of dropping either one.
 */
import { TRIZ_PARAMETERS } from '../../domain/principle/parameters.js';

/** One recorded contradiction: improve `improving`, worsen `worsening`. */
export interface ContradictionRow {
  /** Free-text improving parameter, e.g. "Speed" or "参数 9 - Speed". */
  improving: string;
  /** Free-text worsening parameter. */
  worsening: string;
  /** Inventive principle indices or names; may be empty or absent. */
  principles?: ReadonlyArray<string | number> | undefined;
  /** How often the contradiction was recorded, when the store keeps a tally. */
  count?: number | undefined;
  /** Alias for `count`, used by stores that name the tally "frequency". */
  frequency?: number | undefined;
  /** Anything else the row carries is preserved untouched. */
  [extra: string]: unknown;
}

/** One set of rows that collapsed onto the same contradiction. */
export interface DuplicateGroup {
  /** Key shared by every row in the group, from contradictionKey(). */
  key: string;
  /** Index (in the input array) of the row that survived and absorbed the rest. */
  survivorIndex: number;
  /** Input indices merged into the survivor, in input order. Never includes the survivor. */
  mergedIndices: number[];
  /** Number of rows absorbed (== mergedIndices.length), for convenience. */
  mergedCount: number;
}

export interface DedupeResult {
  /** Survivors in first-appearance order, each with its duplicates folded in. */
  rows: ContradictionRow[];
  /** How many input rows were absorbed (input length - output length). */
  merged: number;
  /** One entry per contradiction that actually absorbed another row. */
  duplicates: DuplicateGroup[];
}

/** Prefixes people put in front of a parameter name: "参数", "Parameter #", "TRIZ param". */
const KEYWORD_PREFIX = /^(?:triz\s+)?(?:engineering\s+)?(?:parameter|param(?:eter)?|工程参数|参数)\s*[:#.\-–—、]*\s*/iu;

/** A leading "#7 ", "2 - ", "3." or "4: " index prefix, stripped so variants collapse. */
const NUMBER_PREFIX = /^#?\s*(\d{1,2})(?:\s*[-–—:.)、]\s*|\s+)/u;

/** A bare index with no name at all: "7", "#7", "参数 7". */
const BARE_NUMBER = /^#?\s*(\d{1,2})\s*$/u;

/** Index -> canonical normalized name, so a bare index resolves to its parameter. */
const CANONICAL_BY_INDEX: ReadonlyMap<number, string> = new Map(
  TRIZ_PARAMETERS.map(p => [p.index, normalizeWording(p.name)] as const),
);

/** Case, punctuation and whitespace all disappear; letters, digits and CJK stay. */
function normalizeWording(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Lowercase, strip a "parameter"/"参数" prefix and a leading index, then
 * collapse punctuation and whitespace, and finally fold a known classic TRIZ
 * parameter name onto its canonical spelling.
 *
 * The name always wins over the index: "参数 2 - Weight of moving object" is
 * about the weight of a moving object, so the stray "2" only makes it collapse
 * with "weight of moving object" instead of being trusted as parameter 2.
 */
export function normalizeParamName(raw: string): string {
  if (typeof raw !== 'string') return '';

  let text = raw.normalize('NFKC').toLowerCase().trim();
  text = text.replace(KEYWORD_PREFIX, '');

  let index: number | undefined;
  const numbered = text.match(NUMBER_PREFIX);
  if (numbered) {
    index = Number(numbered[1]);
    text = text.slice(numbered[0].length);
  } else {
    const bare = text.match(BARE_NUMBER);
    if (bare) {
      index = Number(bare[1]);
      text = '';
    }
  }

  text = normalizeWording(text);
  // "the weight of moving object" and "weight of moving object" are one name.
  text = text.replace(/^the\s+/u, '');

  if (text.length === 0) {
    // A bare index is unambiguous once it is in range: resolve it to its name.
    // Out of range, keep the number rather than inventing a parameter.
    if (index !== undefined) return CANONICAL_BY_INDEX.get(index) ?? String(index);
    return '';
  }

  // Wording that already matches a canonical name normalizes to that same
  // string, so folding needs no extra table here; an unknown synonym
  // ("7 - mass") keeps its own wording instead of being guessed onto a
  // different parameter.
  return text;
}

/**
 * Stable key for a contradiction. Ordered on purpose: (A improves, B worsens)
 * and (B improves, A worsens) are different contradictions, so they must not
 * collide; (A, B) and a wording variant of B must collide.
 */
export function contradictionKey(improving: string, worsening: string): string {
  return `${normalizeParamName(improving)} -> ${normalizeParamName(worsening)}`;
}

/** Principle identity: 27 and "27" are the same principle. */
function principleId(principle: string | number): string {
  return typeof principle === 'number' ? `#${principle}` : `#${String(principle).trim()}`;
}

/** Union that keeps the first row's order and never drops a principle. */
function unionPrinciples(
  first: ReadonlyArray<string | number> | undefined,
  second: ReadonlyArray<string | number> | undefined,
): Array<string | number> | undefined {
  if (first === undefined && second === undefined) return undefined;
  const merged: Array<string | number> = [];
  const seen = new Set<string>();
  for (const principle of [...(first ?? []), ...(second ?? [])]) {
    const id = principleId(principle);
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(principle);
  }
  return merged;
}

/** Sum a tally field, keeping `undefined` when neither row had one. */
function sumTally(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  return (a ?? 0) + (b ?? 0);
}

function asRows(value: unknown): ContradictionRow[] {
  if (!Array.isArray(value)) return [];
  return value.filter((row): row is ContradictionRow => Boolean(row) && typeof row === 'object');
}

/**
 * Collapse rows that name the same contradiction with different wording.
 *
 * For every duplicate: principles are unioned (deduped, never dropped), `count`
 * and `frequency` are summed, and the surviving row keeps the wording of the
 * first occurrence. Order of survivors is the input order of their first
 * occurrence, so repeated runs are stable — deduping already-deduped rows
 * changes nothing and reports `merged: 0`.
 */
export function dedupeContradictions(rows: ContradictionRow[]): DedupeResult {
  const input = asRows(rows);
  const survivors: ContradictionRow[] = [];
  // key -> the group plus the slot of its surviving row in `survivors`.
  const groups = new Map<string, { group: DuplicateGroup; survivorSlot: number }>();

  for (let i = 0; i < input.length; i++) {
    const row = input[i]!;
    const key = contradictionKey(row.improving, row.worsening);
    const existing = groups.get(key);

    if (!existing) {
      // Shallow copy: callers keep their array and row objects untouched.
      const copy: ContradictionRow = { ...row, principles: row.principles ? [...row.principles] : row.principles };
      survivors.push(copy);
      groups.set(key, {
        group: { key, survivorIndex: i, mergedIndices: [], mergedCount: 0 },
        survivorSlot: survivors.length - 1,
      });
      continue;
    }

    const target = survivors[existing.survivorSlot]!;
    target.principles = unionPrinciples(target.principles, row.principles);
    const count = sumTally(target.count, row.count);
    if (count !== undefined) target.count = count;
    const frequency = sumTally(target.frequency, row.frequency);
    if (frequency !== undefined) target.frequency = frequency;

    existing.group.mergedIndices.push(i);
    existing.group.mergedCount = existing.group.mergedIndices.length;
  }

  const duplicates = [...groups.values()].map(g => g.group).filter(g => g.mergedCount > 0);
  return { rows: survivors, merged: input.length - survivors.length, duplicates };
}

/**
 * Human-readable one-liner for tool output: "3 duplicate contradictions merged".
 * Zero still reports explicitly, so a reader can tell "nothing to merge" from
 * "dedup did not run".
 */
export function formatDedupeSummary(merged: number): string {
  return `${merged} duplicate contradictions merged`;
}
