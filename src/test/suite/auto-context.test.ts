import * as assert from 'assert';
import * as path from 'path';

import {
  AutoContextDeps,
  DEFAULT_AUTO_CONTEXT_CONFIG,
  collectAutoContext,
  collectGitSection,
  collectProjectInstructionSection,
  collectRuntimeSection,
  collectTimeSection,
  collectWorkspaceMapSection,
  resolveAutoContextConfig,
} from '../../bos/infrastructure/context/auto_context.js';

/**
 * In-memory stand-in for the filesystem + git so these tests never touch the
 * real workspace, a real repository or a real clock.
 */
interface FakeFs {
  files: Record<string, string>;
  dirs: Record<string, Array<{ name: string; dir: boolean; size?: number }>>;
  git: Record<string, string | null>;
}

/** Pinned clock: 2025-06-05T12:34:56Z. */
const FIXED_NOW = new Date('2025-06-05T12:34:56.000Z');

function makeDeps(fake: FakeFs): AutoContextDeps {
  return {
    existsSync: (target) => Object.prototype.hasOwnProperty.call(fake.files, target)
      || Object.prototype.hasOwnProperty.call(fake.dirs, target),
    readFileSync: (target) => {
      const content = fake.files[target];
      if (content === undefined) throw new Error(`ENOENT ${target}`);
      return content;
    },
    readdirSync: (target) => {
      const entries = fake.dirs[target];
      if (!entries) throw new Error(`ENOTDIR ${target}`);
      return entries.map(e => ({
        name: e.name,
        isDirectory: () => e.dir,
        isFile: () => !e.dir,
      })) as unknown as import('fs').Dirent[];
    },
    statSync: (target) => {
      const size = fake.files[target]?.length ?? 0;
      return { size } as unknown as import('fs').Stats;
    },
    runGit: (args, _cwd) => {
      const key = args.join(' ');
      return Object.prototype.hasOwnProperty.call(fake.git, key) ? fake.git[key]! : null;
    },
    now: () => FIXED_NOW,
  };
}

const ROOT = '/ws';

function baseFake(): FakeFs {
  return {
    files: {
      [path.join(ROOT, 'AGENTS.md')]: '# Agents\nUse the plan tool.',
      [path.join(ROOT, 'CLAUDE.md')]: '# Claude rules',
    },
    dirs: {
      [ROOT]: [
        { name: 'src', dir: true },
        { name: 'node_modules', dir: true },
        { name: '.git', dir: true },
        { name: 'README.md', dir: false, size: 120 },
      ],
      [path.join(ROOT, 'src')]: [
        { name: 'index.ts', dir: false, size: 40 },
        { name: 'util.ts', dir: false, size: 20 },
      ],
      [path.join(ROOT, 'node_modules')]: [{ name: 'left-pad', dir: true }],
      [path.join(ROOT, '.git')]: [{ name: 'HEAD', dir: false }],
    },
    git: {
      'rev-parse --show-toplevel': `${ROOT}\n`,
      'rev-parse --abbrev-ref HEAD': 'main\n',
      'status --porcelain --untracked-files=normal': ' M src/index.ts\n?? notes.md\n',
      'log --oneline -5': 'abc123 first\nabc124 second\n',
    },
  };
}

describe('auto_context', () => {
  describe('collectProjectInstructionSection', () => {
    it('reads the instruction files it finds and skips the missing ones', () => {
      const section = collectProjectInstructionSection(ROOT, DEFAULT_AUTO_CONTEXT_CONFIG, makeDeps(baseFake()));
      assert.ok(section);
      assert.strictEqual(section.heading, 'Project Instructions');
      assert.ok(section.body.includes('### AGENTS.md'));
      assert.ok(section.body.includes('Use the plan tool.'));
      // CLAUDE.md is on the list too, so both end up in the same section.
      assert.ok(section.body.includes('### CLAUDE.md'));
      assert.ok(!section.body.includes('CONTEXT.md'));
    });

    it('returns null when no instruction file exists', () => {
      const fake = baseFake();
      fake.files = {};
      assert.strictEqual(collectProjectInstructionSection(ROOT, DEFAULT_AUTO_CONTEXT_CONFIG, makeDeps(fake)), null);
    });

    it('caps each file at maxProjectFileChars', () => {
      const fake = baseFake();
      fake.files[path.join(ROOT, 'AGENTS.md')] = 'x'.repeat(500);
      const section = collectProjectInstructionSection(
        ROOT,
        { ...DEFAULT_AUTO_CONTEXT_CONFIG, maxProjectFileChars: 100 },
        makeDeps(fake),
      );
      assert.ok(section);
      assert.ok(section.body.includes('(truncated)'));
      assert.ok(section.body.length < 400);
    });
  });

  describe('collectGitSection', () => {
    it('summarises branch, dirty paths and recent commits', () => {
      const section = collectGitSection(ROOT, DEFAULT_AUTO_CONTEXT_CONFIG, makeDeps(baseFake()));
      assert.ok(section);
      assert.ok(section.body.includes('Branch: main'));
      assert.ok(section.body.includes('2 changed path(s)'));
      assert.ok(section.body.includes('src/index.ts'));
      assert.ok(section.body.includes('abc123 first'));
    });

    it('reports a clean tree', () => {
      const fake = baseFake();
      fake.git['status --porcelain --untracked-files=normal'] = '';
      const section = collectGitSection(ROOT, DEFAULT_AUTO_CONTEXT_CONFIG, makeDeps(fake));
      assert.ok(section);
      assert.ok(section.body.includes('Working tree: clean'));
    });

    it('hides editor bookkeeping (.bsh/, .bos/) from the changed list', () => {
      const fake = baseFake();
      fake.git['status --porcelain --untracked-files=normal'] = ' M .bsh/sessions/a.json\n M src/index.ts\n';
      const section = collectGitSection(ROOT, DEFAULT_AUTO_CONTEXT_CONFIG, makeDeps(fake));
      assert.ok(section);
      assert.ok(!section.body.includes('.bsh'));
      assert.ok(section.body.includes('1 changed path(s)'));
    });

    it('reports a detached HEAD by commit instead of the literal "HEAD"', () => {
      const fake = baseFake();
      fake.git['rev-parse --abbrev-ref HEAD'] = 'HEAD\n';
      fake.git['rev-parse --short HEAD'] = 'a65c381\n';
      const section = collectGitSection(ROOT, DEFAULT_AUTO_CONTEXT_CONFIG, makeDeps(fake));
      assert.ok(section);
      assert.ok(section.body.includes('Branch: detached at a65c381'), section.body);
    });

    it('returns null outside a git repository', () => {
      const fake = baseFake();
      fake.git = {};
      assert.strictEqual(collectGitSection(ROOT, DEFAULT_AUTO_CONTEXT_CONFIG, makeDeps(fake)), null);
    });
  });

  describe('collectWorkspaceMapSection', () => {
    it('lists a two-level map and skips vendored directories', () => {
      const section = collectWorkspaceMapSection(ROOT, DEFAULT_AUTO_CONTEXT_CONFIG, makeDeps(baseFake()));
      assert.ok(section);
      assert.ok(section.body.includes('src/'));
      assert.ok(section.body.includes(path.join('src', 'index.ts')));
      assert.ok(!section.body.includes('node_modules'));
      assert.ok(!section.body.includes('.git'));
    });

    it('honours maxWorkspaceEntries', () => {
      const section = collectWorkspaceMapSection(
        ROOT,
        { ...DEFAULT_AUTO_CONTEXT_CONFIG, maxWorkspaceEntries: 2 },
        makeDeps(baseFake()),
      );
      assert.ok(section);
      assert.ok(section.body.includes('cap reached'));
    });
  });

  describe('collectTimeSection', () => {
    it('reports the UTC clock, the local clock and the offset', () => {
      const section = collectTimeSection(FIXED_NOW);
      assert.strictEqual(section.heading, 'Current Time');
      assert.ok(section.body.includes('Now (UTC): 2025-06-05T12:34:56.000Z'), section.body);
      assert.ok(section.body.includes('Day: Thursday'), section.body);
      // Local time is derived from the same instant, so it must be a real timestamp.
      assert.ok(/Local: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC[+-]\d{2}:\d{2}/.test(section.body), section.body);
      assert.ok(section.body.includes('clock advances between turns'), section.body);
    });

    it('describes the same instant for two dates in different months', () => {
      const a = collectTimeSection(new Date('2025-01-01T00:00:00.000Z'));
      const b = collectTimeSection(new Date('2025-12-31T23:59:59.000Z'));
      assert.ok(a.body.includes('2025-01-01T00:00:00.000Z'));
      assert.ok(b.body.includes('2025-12-31T23:59:59.000Z'));
      assert.notStrictEqual(a.body, b.body);
    });
  });

  describe('collectRuntimeSection', () => {
    it('names the persona, model, session, workspace and platform', () => {
      const section = collectRuntimeSection(ROOT, {
        personaName: 'Research Assistant',
        personaPrompt: 'You are a careful patent researcher.\nNever fabricate prior art.',
        model: 'nvidia/minimaxai/minimax-m3.1-flash',
        baseUrl: 'http://127.0.0.1:11436/v1',
        apiMode: 'chat',
        reasoningEffort: 'high',
        sessionId: 'sess-42',
        sandboxEnabled: true,
        mcpServers: ['codel', 'memory'],
        platform: 'darwin arm64 · Node v22.0.0',
      });
      assert.ok(section);
      assert.strictEqual(section.heading, 'Runtime');
      assert.ok(section.body.includes('Persona: Research Assistant'));
      // The brief is collapsed to one line — the full prompt lives in the system prompt.
      assert.ok(section.body.includes('Persona brief: You are a careful patent researcher. Never fabricate prior art.'));
      assert.ok(section.body.includes('Model: nvidia/minimaxai/minimax-m3.1-flash · API chat · reasoning high'));
      // Only the origin survives, so a key or path in base_url can never leak.
      assert.ok(section.body.includes('Endpoint: http://127.0.0.1:11436'));
      assert.ok(!section.body.includes('/v1'));
      assert.ok(section.body.includes('Session: sess-42'));
      assert.ok(section.body.includes(`Workspace root: ${ROOT}`));
      assert.ok(section.body.includes('Platform: darwin arm64 · Node v22.0.0'));
      assert.ok(section.body.includes('Sandbox: enabled'));
      assert.ok(section.body.includes('MCP servers: codel, memory'));
    });

    it('truncates a long persona prompt instead of inlining it', () => {
      const section = collectRuntimeSection(ROOT, {
        personaName: 'P',
        personaPrompt: 'x'.repeat(2000),
        platform: 'test',
      });
      assert.ok(section);
      assert.ok(section.body.includes('…'));
      assert.ok(!section.body.includes('x'.repeat(300)));
    });

    it('falls back to the default persona and stays readable with no runtime facts', () => {
      const section = collectRuntimeSection(ROOT, {}, Number.POSITIVE_INFINITY);
      assert.ok(section);
      assert.ok(section.body.includes('Persona: default'));
      assert.ok(section.body.includes(`Workspace root: ${ROOT}`));
    });

    it('refuses to print a malformed endpoint', () => {
      const section = collectRuntimeSection(ROOT, { baseUrl: 'not a url', platform: null });
      assert.ok(section);
      assert.ok(!section.body.includes('Endpoint:'));
    });
  });

  describe('collectAutoContext', () => {
    it('wraps every section in one auto_context block', () => {
      const result = collectAutoContext(
        { workspaceRoot: ROOT, extensionContext: 'Active editor: src/index.ts', config: {} },
        makeDeps(baseFake()),
      );
      assert.deepStrictEqual(result.sections, [
        'Current Time',
        'Runtime',
        'Editor & Notebook',
        'Project Instructions',
        'Repository State',
        'Workspace Layout',
      ]);
      assert.ok(result.text.startsWith('<auto_context>'));
      assert.ok(result.text.trimEnd().endsWith('</auto_context>'));
      assert.strictEqual(result.chars, result.text.length);
    });

    it('carries the persona and the clock to the model', () => {
      const result = collectAutoContext(
        {
          workspaceRoot: ROOT,
          runtime: { personaName: 'Research Assistant', model: 'm-1', platform: 'test' },
          config: {},
        },
        makeDeps(baseFake()),
      );
      assert.ok(result.text.includes('Persona: Research Assistant'));
      assert.ok(result.text.includes('Model: m-1'));
      assert.ok(result.text.includes('Now (UTC): 2025-06-05T12:34:56.000Z'));
    });

    it('drops the time and runtime sections when their flags are off', () => {
      const result = collectAutoContext(
        { workspaceRoot: ROOT, extensionContext: 'Active editor: src/index.ts', config: { includeTime: false, includeRuntime: false } },
        makeDeps(baseFake()),
      );
      assert.deepStrictEqual(result.sections, ['Editor & Notebook', 'Project Instructions', 'Repository State', 'Workspace Layout']);
      assert.ok(!result.text.includes('## Current Time'));
      assert.ok(!result.text.includes('Now (UTC):'));
      assert.ok(!result.text.includes('Persona:'));
    });

    it('injects nothing when disabled or when no section is collectable', () => {
      const deps = makeDeps(baseFake());
      assert.strictEqual(collectAutoContext({ workspaceRoot: ROOT, config: { enabled: false } }, deps).text, '');
      assert.strictEqual(collectAutoContext({ workspaceRoot: ROOT, config: { budget: 0 } }, deps).text, '');

      const empty = makeDeps({ files: {}, dirs: {}, git: {} });
      assert.strictEqual(
        collectAutoContext(
          { workspaceRoot: ROOT, config: { includeTime: false, includeRuntime: false } },
          empty,
        ).text,
        '',
      );
    });

    it('never exceeds the budget and keeps the editor snapshot ahead of workspace-derived sections', () => {
      const fake = baseFake();
      fake.files[path.join(ROOT, 'AGENTS.md')] = 'a'.repeat(4000);
      const result = collectAutoContext(
        { workspaceRoot: ROOT, extensionContext: 'Active editor: src/index.ts', config: { budget: 1200 } },
        makeDeps(fake),
      );
      assert.ok(result.chars <= 1200, `budget respected: ${result.chars}`);
      // Cheap, always-useful sections come first; each is fully rendered.
      assert.strictEqual(result.sections[0], 'Current Time');
      assert.ok(result.text.includes('Now (UTC): 2025-06-05T12:34:56.000Z'));
      const editorAt = result.sections.indexOf('Editor & Notebook');
      const projectAt = result.sections.indexOf('Project Instructions');
      assert.ok(editorAt >= 0, result.sections.join(','));
      if (projectAt >= 0) assert.ok(editorAt < projectAt, `${editorAt} < ${projectAt}`);
    });

    it('gives every section a share, so bulky instruction files cannot starve git or the layout', () => {
      const fake = baseFake();
      fake.files[path.join(ROOT, 'AGENTS.md')] = 'a'.repeat(20_000);
      fake.files[path.join(ROOT, 'CLAUDE.md')] = 'b'.repeat(20_000);
      const result = collectAutoContext(
        { workspaceRoot: ROOT, extensionContext: 'Active editor: src/index.ts', config: {} },
        makeDeps(fake),
      );
      assert.deepStrictEqual(result.sections, [
        'Current Time',
        'Runtime',
        'Editor & Notebook',
        'Project Instructions',
        'Repository State',
        'Workspace Layout',
      ]);
      assert.ok(result.chars <= DEFAULT_AUTO_CONTEXT_CONFIG.budget, `budget respected: ${result.chars}`);
      assert.ok(result.text.includes('Branch: main'));
      assert.ok(result.text.includes(path.join('src', 'index.ts')));
    });

    it('injects nothing when the budget cannot even hold the wrapper', () => {
      const result = collectAutoContext(
        { workspaceRoot: ROOT, extensionContext: 'Active editor: src/index.ts', config: { budget: 120 } },
        makeDeps(baseFake()),
      );
      assert.strictEqual(result.text, '');
    });

    it('keeps the extension snapshot when everything else fails', () => {
      const result = collectAutoContext(
        { workspaceRoot: ROOT, extensionContext: 'Active editor: notes.md', config: {} },
        makeDeps({ files: {}, dirs: {}, git: {} }),
      );
      assert.deepStrictEqual(result.sections, ['Current Time', 'Runtime', 'Editor & Notebook']);
      assert.ok(result.text.includes('notes.md'));
    });
  });

  describe('resolveAutoContextConfig', () => {
    it('falls back to defaults for garbage input', () => {
      assert.deepStrictEqual(resolveAutoContextConfig(null), DEFAULT_AUTO_CONTEXT_CONFIG);
      assert.deepStrictEqual(resolveAutoContextConfig([1, 2]), DEFAULT_AUTO_CONTEXT_CONFIG);
      assert.deepStrictEqual(resolveAutoContextConfig({ auto_inject: 'yes please' }).enabled, true);
    });

    it('applies the documented keys and clamps numbers', () => {
      const cfg = resolveAutoContextConfig({
        auto_inject: false,
        auto_inject_budget: '1500',
        auto_inject_time: false,
        auto_inject_runtime: false,
        auto_inject_git: false,
        auto_inject_workspace_map: false,
        auto_inject_max_workspace_entries: 99999,
        auto_inject_git_timeout_ms: -5,
      });
      assert.strictEqual(cfg.enabled, false);
      assert.strictEqual(cfg.budget, 1500);
      assert.strictEqual(cfg.includeTime, false);
      assert.strictEqual(cfg.includeRuntime, false);
      assert.strictEqual(cfg.includeGit, false);
      assert.strictEqual(cfg.includeWorkspaceMap, false);
      assert.strictEqual(cfg.maxWorkspaceEntries, 2000);
      assert.strictEqual(cfg.gitTimeoutMs, 100);
      // Untouched keys keep their defaults.
      assert.strictEqual(cfg.includeProjectFiles, true);
      assert.strictEqual(DEFAULT_AUTO_CONTEXT_CONFIG.includeTime, true);
      assert.strictEqual(DEFAULT_AUTO_CONTEXT_CONFIG.includeRuntime, true);
    });
  });
});
