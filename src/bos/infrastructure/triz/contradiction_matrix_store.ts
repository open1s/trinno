/**
 * File-backed store for recorded contradiction-matrix rows.
 *
 * The rows live in `<workspace>/.trinno/contradictions-matrix.json` and are
 * only ever *read* through the dedup path: a wording variant is merged into the
 * first row that named the same contradiction, but the user's file on disk is
 * left exactly as written. Appending a row rewrites the array (nothing is
 * dropped); reading never does.
 *
 * No vscode dependency, no logging: the HTTP tool wraps any error it needs.
 */
import * as fs from 'fs';
import * as path from 'path';
import { dedupeContradictions, formatDedupeSummary, type ContradictionRow, type DuplicateGroup } from './contradiction_dedup.js';

/** Workspace-relative location of the recorded matrix. */
export const MATRIX_FILE_REL_PATH = path.join('.trinno', 'contradictions-matrix.json');

export interface MatrixLoadResult {
  /** Rows after merging duplicates. */
  rows: ContradictionRow[];
  /** Rows as stored on disk, before dedup. */
  storedRowCount: number;
  /** How many duplicate rows were merged away. */
  merged: number;
  /** Groups that absorbed at least one duplicate row. */
  duplicates: DuplicateGroup[];
  /** Human-readable summary, e.g. "3 duplicate contradictions merged". */
  message: string;
  /** Absolute path that was read. */
  source: string;
  /** False when the file does not exist yet (the matrix is simply empty). */
  exists: boolean;
}

export function matrixFilePath(workspaceRoot: string): string {
  return path.join(workspaceRoot, MATRIX_FILE_REL_PATH);
}

/** Coerce one stored entry into a row, or `null` when it is not a row at all. */
function toRow(entry: unknown): ContradictionRow | null {
  if (!entry || typeof entry !== 'object') return null;
  const source = entry as Record<string, unknown>;
  const improving = typeof source['improving'] === 'string'
    ? source['improving']
    : typeof source['improving'] === 'number' ? String(source['improving']) : undefined;
  const worsening = typeof source['worsening'] === 'string'
    ? source['worsening']
    : typeof source['worsening'] === 'number' ? String(source['worsening']) : undefined;
  if (improving === undefined || worsening === undefined) return null;

  const row: ContradictionRow = { ...source, improving, worsening };

  const rawPrinciples = source['principles'];
  if (Array.isArray(rawPrinciples)) {
    row.principles = rawPrinciples.filter(
      (p): p is string | number => typeof p === 'string' || (typeof p === 'number' && Number.isFinite(p)),
    );
  } else {
    delete row.principles;
  }
  for (const key of ['count', 'frequency'] as const) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) row[key] = value;
    else if (value !== undefined) delete row[key];
  }
  return row;
}

/**
 * Read stored rows, tolerating a missing file, a corrupt file and both the
 * bare-array and `{ rows: [...] }` shapes. An unreadable matrix is an empty
 * matrix, never an exception that hides the rest of the tool result.
 */
export function readMatrixRows(workspaceRoot: string): { rows: ContradictionRow[]; exists: boolean; source: string } {
  const source = matrixFilePath(workspaceRoot);
  let raw: string;
  try {
    raw = fs.readFileSync(source, 'utf-8');
  } catch {
    return { rows: [], exists: false, source };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { rows: [], exists: true, source };
  }
  const entries = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>)['rows'])
      ? ((parsed as Record<string, unknown>)['rows'] as unknown[])
      : [];
  const rows: ContradictionRow[] = [];
  for (const entry of entries) {
    const row = toRow(entry);
    if (row) rows.push(row);
  }
  return { rows, exists: true, source };
}

/** The deduped matrix: what every read path returns to the model. */
export function loadDedupedMatrix(workspaceRoot: string): MatrixLoadResult {
  const stored = readMatrixRows(workspaceRoot);
  const deduped = dedupeContradictions(stored.rows);
  return {
    rows: deduped.rows,
    storedRowCount: stored.rows.length,
    merged: deduped.merged,
    duplicates: deduped.duplicates,
    message: formatDedupeSummary(deduped.merged),
    source: stored.source,
    exists: stored.exists,
  };
}

export interface MatrixAppendResult {
  /** Rows appended (before any merge). */
  appended: number;
  /** Rows stored on disk after the append. */
  total: number;
  source: string;
}

/**
 * Append rows to the stored matrix. Existing entries are preserved verbatim —
 * this is a write path, not a compaction, so nothing already recorded is lost.
 */
export function appendMatrixRows(workspaceRoot: string, rows: ReadonlyArray<ContradictionRow>): MatrixAppendResult {
  const source = matrixFilePath(workspaceRoot);
  const existing = readMatrixRows(workspaceRoot);
  const stored = Array.isArray(existing.rows) ? existing.rows : [];
  const next = [...stored, ...rows.map(row => ({ ...row, ...(row.principles ? { principles: [...row.principles] } : {}) }))];
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, `${JSON.stringify({ rows: next }, null, 2)}\n`, 'utf-8');
  return { appended: rows.length, total: next.length, source };
}
