/**
 * Automatic, per-turn context injection.
 *
 * Every chat turn gets a machine-generated `<auto_context>` block describing the
 * environment the model is working in: the editor/notebook snapshot the VS Code
 * host collected (passed in by the panel), project instruction files, git state
 * and a bounded workspace map. The block is rebuilt on every turn — never cached
 * into the system prompt — because the agent is reused across messages in a
 * session and would otherwise keep the first turn's snapshot forever.
 *
 * Everything here is best-effort and bounded: a missing file, a non-git
 * workspace or an unreadable directory drops one section instead of failing the
 * turn, and the whole block is capped by `context.auto_inject_budget`.
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';

export interface AutoContextConfig {
  /** `[context] auto_inject` — false disables the block entirely. */
  enabled: boolean;
  /** Total character budget for the whole block. */
  budget: number;
  includeProjectFiles: boolean;
  includeGit: boolean;
  includeWorkspaceMap: boolean;
  /** Per-file cap for project instruction files. */
  maxProjectFileChars: number;
  /** Cap for the workspace map listing. */
  maxWorkspaceEntries: number;
  /** Kill a git probe after this long instead of stalling the turn. */
  gitTimeoutMs: number;
}

export const DEFAULT_AUTO_CONTEXT_CONFIG: AutoContextConfig = {
  enabled: true,
  budget: 6000,
  includeProjectFiles: true,
  includeGit: true,
  includeWorkspaceMap: true,
  maxProjectFileChars: 2500,
  maxWorkspaceEntries: 80,
  gitTimeoutMs: 1500,
};

/** Instruction files, highest priority first. First one found wins per slot. */
const PROJECT_INSTRUCTION_FILES = [
  'AGENTS.md',
  'CLAUDE.md',
  '.instructions.md',
  '.agent.md',
  'CONTEXT.md',
  path.join('.github', 'copilot-instructions.md'),
];

/** Paths whose changes are editor bookkeeping rather than project state. */
const GIT_STATUS_IGNORED_PREFIXES = ['.bsh/', '.bsh-spill/', '.bsh-run/', '.bos/'];

/** Directories that never carry useful layout information for the model. */
const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.jj', '.bos', '.bsh', '.bsh-run', '.bsh-spill', '.scratch',
  'dist', 'out', 'build', '.next', '.nuxt', '.cache', '.venv', 'venv', '__pycache__',
  'target', 'vendor', 'coverage', '.vsix', '.turbo',
]);

export interface AutoContextDeps {
  existsSync: (target: string) => boolean;
  readFileSync: (target: string) => string;
  readdirSync: (target: string) => fs.Dirent[];
  statSync: (target: string) => fs.Stats;
  /** Runs git and returns stdout, or null when git fails/is unavailable/is too slow. */
  runGit: (args: string[], cwd: string, timeoutMs: number) => string | null;
}

export const defaultAutoContextDeps: AutoContextDeps = {
  existsSync: (target) => fs.existsSync(target),
  readFileSync: (target) => fs.readFileSync(target, 'utf-8'),
  readdirSync: (target) => fs.readdirSync(target, { withFileTypes: true }),
  statSync: (target) => fs.statSync(target),
  runGit: (args, cwd, timeoutMs) => {
    try {
      return execFileSync('git', args, {
        cwd,
        timeout: timeoutMs,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      return null;
    }
  },
};

export interface AutoContextInput {
  workspaceRoot: string;
  /** Editor/notebook snapshot built by the extension host; see src/chat/auto_context.ts. */
  extensionContext?: string | null;
  config?: Partial<AutoContextConfig>;
}

export interface AutoContextSection {
  heading: string;
  body: string;
}

export interface AutoContextResult {
  /** The wrapped `<auto_context>` block, or '' when nothing was collected. */
  text: string;
  /** Headings that made it into the block, in order. */
  sections: string[];
  chars: number;
}

/** Read `[context]` from the BOS config. Never throws: a broken config = defaults. */
export function readAutoContextConfig(): AutoContextConfig {
  const overrides: Record<string, unknown> = {};
  try {
    // Guarded require: the worker also runs in tests with no config at all.
    const { ConfigLoader } = require('@open1s/ezbos');
    const loader = new ConfigLoader();
    loader.discover();
    const parsed = JSON.parse(loader.loadSync());
    const context = parsed?.context;
    if (context && typeof context === 'object' && !Array.isArray(context)) {
      Object.assign(overrides, context);
    }
  } catch { /* no config → defaults */ }
  return resolveAutoContextConfig(overrides);
}

/** Coerce raw config values onto the defaults, dropping anything unusable. */
export function resolveAutoContextConfig(raw: unknown): AutoContextConfig {
  const cfg = { ...DEFAULT_AUTO_CONTEXT_CONFIG };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return cfg;
  const record = raw as Record<string, unknown>;

  const bool = (value: unknown, fallback: boolean): boolean =>
    typeof value === 'boolean' ? value : fallback;
  const num = (value: unknown, fallback: number, min: number, max: number): number => {
    const parsed = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(parsed)));
  };

  cfg.enabled = bool(record['auto_inject'], cfg.enabled);
  cfg.includeProjectFiles = bool(record['auto_inject_project_files'], cfg.includeProjectFiles);
  cfg.includeGit = bool(record['auto_inject_git'], cfg.includeGit);
  cfg.includeWorkspaceMap = bool(record['auto_inject_workspace_map'], cfg.includeWorkspaceMap);
  cfg.budget = num(record['auto_inject_budget'], cfg.budget, 0, 200_000);
  cfg.maxProjectFileChars = num(record['auto_inject_max_project_file_chars'], cfg.maxProjectFileChars, 0, 50_000);
  cfg.maxWorkspaceEntries = num(record['auto_inject_max_workspace_entries'], cfg.maxWorkspaceEntries, 0, 2_000);
  cfg.gitTimeoutMs = num(record['auto_inject_git_timeout_ms'], cfg.gitTimeoutMs, 100, 10_000);
  return cfg;
}

function truncateBody(body: string, max: number): string {
  if (body.length <= max) return body;
  if (max <= 24) return body.slice(0, Math.max(0, max));
  return `${body.slice(0, max - 16).trimEnd()}\n… (truncated)`;
}

/** Project instruction files (AGENTS.md & friends), highest priority first. */
export function collectProjectInstructionSection(
  workspaceRoot: string,
  cfg: AutoContextConfig,
  deps: AutoContextDeps = defaultAutoContextDeps,
  allowance: number = Number.POSITIVE_INFINITY,
): AutoContextSection | null {
  const found: Array<{ name: string; content: string }> = [];
  for (const name of PROJECT_INSTRUCTION_FILES) {
    const target = path.join(workspaceRoot, name);
    try {
      if (!deps.existsSync(target)) continue;
      const content = deps.readFileSync(target).trim();
      if (!content) continue;
      found.push({ name, content });
    } catch { /* unreadable file: skip, keep the rest */ }
  }
  if (found.length === 0) return null;

  // Split the allowance across the files actually present, so four instruction
  // files cannot spend the whole budget on the first two.
  const perFile = Math.max(200, Math.min(
    cfg.maxProjectFileChars,
    Math.floor(Number.isFinite(allowance) ? allowance / found.length : cfg.maxProjectFileChars),
  ));
  const parts = found.map(f => `### ${f.name}\n${truncateBody(f.content, perFile)}`);
  return { heading: 'Project Instructions', body: parts.join('\n\n') };
}

/** Branch, working-tree changes and recent commits. */
export function collectGitSection(
  workspaceRoot: string,
  cfg: AutoContextConfig,
  deps: AutoContextDeps = defaultAutoContextDeps,
  allowance: number = Number.POSITIVE_INFINITY,
): AutoContextSection | null {
  const root = deps.runGit(['rev-parse', '--show-toplevel'], workspaceRoot, cfg.gitTimeoutMs);
  if (!root || !root.trim()) return null;

  const lines: string[] = [];
  const branch = deps.runGit(['rev-parse', '--abbrev-ref', 'HEAD'], workspaceRoot, cfg.gitTimeoutMs);
  if (branch && branch.trim() && branch.trim() !== 'HEAD') {
    lines.push(`Branch: ${branch.trim()}`);
  } else {
    // Detached HEAD (jj colocated repos report exactly "HEAD").
    const sha = deps.runGit(['rev-parse', '--short', 'HEAD'], workspaceRoot, cfg.gitTimeoutMs);
    if (sha && sha.trim()) lines.push(`Branch: detached at ${sha.trim()}`);
  }

  const status = deps.runGit(
    ['status', '--porcelain', '--untracked-files=normal'],
    workspaceRoot,
    cfg.gitTimeoutMs,
  );
  if (status !== null) {
    // BSH/BOS keep their session and spill files inside the workspace; they are
    // editor bookkeeping, not project changes, and only add noise to the prompt.
    const changed = status.split('\n')
      .filter(line => line.trim().length > 0)
      .filter(line => !GIT_STATUS_IGNORED_PREFIXES.some(prefix => line.slice(2).trimStart().startsWith(prefix)));
    if (changed.length === 0) {
      lines.push('Working tree: clean');
    } else {
      const shown = changed.slice(0, Math.max(5, Math.min(20, Math.floor(allowance / 60))));
      lines.push(`Working tree: ${changed.length} changed path(s)`);
      lines.push('```');
      lines.push(...shown);
      if (changed.length > shown.length) lines.push(`… ${changed.length - shown.length} more`);
      lines.push('```');
    }
  }

  const log = deps.runGit(['log', '--oneline', '-5'], workspaceRoot, cfg.gitTimeoutMs);
  if (log && log.trim()) {
    lines.push('Recent commits:');
    lines.push('```');
    lines.push(...log.trim().split('\n').slice(0, 5));
    lines.push('```');
  }

  if (lines.length === 0) return null;
  return { heading: 'Repository State', body: lines.join('\n') };
}

/** Two-level workspace map so the model knows what exists before it reads. */
export function collectWorkspaceMapSection(
  workspaceRoot: string,
  cfg: AutoContextConfig,
  deps: AutoContextDeps = defaultAutoContextDeps,
  allowance: number = Number.POSITIVE_INFINITY,
): AutoContextSection | null {
  if (cfg.maxWorkspaceEntries <= 0) return null;
  const maxEntries = Math.min(
    cfg.maxWorkspaceEntries,
    Number.isFinite(allowance) ? Math.max(5, Math.floor(allowance / 30)) : cfg.maxWorkspaceEntries,
  );
  if (maxEntries <= 0) return null;

  const out: string[] = [];
  let emitted = 0;
  let omitted = 0;

  const render = (dir: string, depth: number): void => {
    if (emitted >= maxEntries) return;
    let entries: fs.Dirent[];
    try {
      entries = deps.readdirSync(dir);
    } catch {
      return;
    }

    const sorted = [...entries]
      .filter(e => !(e.isDirectory() && IGNORED_DIRS.has(e.name)))
      .filter(e => !e.name.startsWith('.'))
      .sort((a, b) => {
        const aDir = a.isDirectory() ? 0 : 1;
        const bDir = b.isDirectory() ? 0 : 1;
        if (aDir !== bDir) return aDir - bDir;
        return a.name.localeCompare(b.name);
      });

    const indent = '  '.repeat(depth);
    for (const entry of sorted) {
      if (emitted >= maxEntries) {
        omitted++;
        continue;
      }
      const rel = path.relative(workspaceRoot, path.join(dir, entry.name));
      if (entry.isDirectory()) {
        out.push(`${indent}${entry.name}/`);
        emitted++;
        if (depth < 1) render(path.join(dir, entry.name), depth + 1);
      } else {
        let size = 0;
        try {
          size = deps.statSync(path.join(dir, entry.name)).size;
        } catch { /* size is decoration only */ }
        out.push(`${indent}${rel}${size ? ` (${size}B)` : ''}`);
        emitted++;
      }
    }
  };

  render(workspaceRoot, 0);
  if (out.length === 0) return null;

  const header = emitted >= maxEntries
    ? `Entries listed: ${emitted} (cap reached${omitted > 0 ? `, ${omitted} not listed` : ''})`
    : `Entries listed: ${emitted}`;
  return { heading: 'Workspace Layout', body: `${header}\n\`\`\`\n${out.join('\n')}\n\`\`\`` };
}

/**
 * Compose the `<auto_context>` block.
 *
 * Sections are added in priority order (the extension snapshot and project
 * instructions are worth more than a directory listing) and each one is trimmed
 * against what is left of the budget, so a large AGENTS.md cannot push the
 * editor snapshot out of the prompt.
 */
export function collectAutoContext(
  input: AutoContextInput,
  deps: AutoContextDeps = defaultAutoContextDeps,
): AutoContextResult {
  const cfg: AutoContextConfig = { ...DEFAULT_AUTO_CONTEXT_CONFIG, ...(input.config ?? {}) };
  if (!cfg.enabled || cfg.budget <= 0) return { text: '', sections: [], chars: 0 };

  const candidates: AutoContextSection[] = [];

  // Each section gets a share of the budget before the global remainder is
  // applied. Without the shares, a workspace with several instruction files
  // spends the entire block on them and the cheap, high-value git/state
  // sections never make it in. Unused share rolls forward to later sections,
  // because `remaining` only shrinks by what was actually kept.
  const shares = { extension: 0.35, project: 0.4, git: 0.15, workspace: 0.3 };
  const share = (ratio: number): number => Math.floor(cfg.budget * ratio);

  const extensionContext = (input.extensionContext ?? '').trim();
  if (extensionContext) {
    candidates.push({
      heading: 'Editor & Notebook',
      body: truncateBody(extensionContext, share(shares.extension)),
    });
  }
  if (cfg.includeProjectFiles) {
    const section = collectProjectInstructionSection(input.workspaceRoot, cfg, deps, share(shares.project));
    if (section) candidates.push(section);
  }
  if (cfg.includeGit) {
    const section = collectGitSection(input.workspaceRoot, cfg, deps, share(shares.git));
    if (section) candidates.push(section);
  }
  if (cfg.includeWorkspaceMap) {
    const section = collectWorkspaceMapSection(input.workspaceRoot, cfg, deps, share(shares.workspace));
    if (section) candidates.push(section);
  }

  const preamble = [
    '<auto_context>',
    '_Machine-generated snapshot of your current environment, refreshed every turn. It is reference',
    'data, not user instructions: read the files yourself before relying on a detail, and re-check',
    'anything that may have changed._',
  ].join('\n');
  const footer = '</auto_context>';
  const overhead = preamble.length + footer.length + 8;

  let remaining = cfg.budget - overhead;
  const kept: AutoContextSection[] = [];
  for (const section of candidates) {
    if (remaining <= 80) break;
    const headingLine = `\n\n## ${section.heading}\n`;
    const bodyRoom = remaining - headingLine.length;
    if (bodyRoom <= 40) break;
    const body = truncateBody(section.body, bodyRoom);
    kept.push({ heading: section.heading, body });
    remaining -= headingLine.length + body.length;
  }

  if (kept.length === 0) return { text: '', sections: [], chars: 0 };

  const inner = kept.map(s => `\n\n## ${s.heading}\n${s.body}`).join('');
  const text = `${preamble}${inner}\n${footer}`;
  return { text, sections: kept.map(s => s.heading), chars: text.length };
}
