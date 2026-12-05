import * as assert from 'assert';
import * as path from 'path';

import {
  AutoContextDeps,
  DEFAULT_AUTO_CONTEXT_CONFIG,
  collectAutoContext,
  collectGitSection,
  collectProjectInstructionSection,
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

  describe('collectAutoContext', () => {
    it('wraps every section in one auto_context block', () => {
      const result = collectAutoContext(
        { workspaceRoot: ROOT, extensionContext: 'Active editor: src/index.ts', config: {} },
        makeDeps(baseFake()),
      );
      assert.deepStrictEqual(result.sections, ['Editor & Notebook', 'Project Instructions', 'Repository State', 'Workspace Layout']);
      assert.ok(result.text.startsWith('<auto_context>'));
      assert.ok(result.text.trimEnd().endsWith('</auto_context>'));
      assert.strictEqual(result.chars, result.text.length);
    });

    it('injects nothing when disabled or when no section is collectable', () => {
      const deps = makeDeps(baseFake());
      assert.strictEqual(collectAutoContext({ workspaceRoot: ROOT, config: { enabled: false } }, deps).text, '');
      assert.strictEqual(collectAutoContext({ workspaceRoot: ROOT, config: { budget: 0 } }, deps).text, '');

      const empty = makeDeps({ files: {}, dirs: {}, git: {} });
      assert.strictEqual(collectAutoContext({ workspaceRoot: ROOT, config: {} }, empty).text, '');
    });

    it('never exceeds the budget and keeps the editor snapshot first', () => {
      const fake = baseFake();
      fake.files[path.join(ROOT, 'AGENTS.md')] = 'a'.repeat(4000);
      const result = collectAutoContext(
        { workspaceRoot: ROOT, extensionContext: 'Active editor: src/index.ts', config: { budget: 1200 } },
        makeDeps(fake),
      );
      assert.ok(result.chars <= 1200, `budget respected: ${result.chars}`);
      // The editor snapshot outranks every workspace-derived section.
      assert.strictEqual(result.sections[0], 'Editor & Notebook');
    });

    it('gives every section a share, so bulky instruction files cannot starve git or the layout', () => {
      const fake = baseFake();
      fake.files[path.join(ROOT, 'AGENTS.md')] = 'a'.repeat(20_000);
      fake.files[path.join(ROOT, 'CLAUDE.md')] = 'b'.repeat(20_000);
      const result = collectAutoContext(
        { workspaceRoot: ROOT, extensionContext: 'Active editor: src/index.ts', config: {} },
        makeDeps(fake),
      );
      assert.deepStrictEqual(result.sections, ['Editor & Notebook', 'Project Instructions', 'Repository State', 'Workspace Layout']);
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
      assert.deepStrictEqual(result.sections, ['Editor & Notebook']);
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
        auto_inject_git: false,
        auto_inject_workspace_map: false,
        auto_inject_max_workspace_entries: 99999,
        auto_inject_git_timeout_ms: -5,
      });
      assert.strictEqual(cfg.enabled, false);
      assert.strictEqual(cfg.budget, 1500);
      assert.strictEqual(cfg.includeGit, false);
      assert.strictEqual(cfg.includeWorkspaceMap, false);
      assert.strictEqual(cfg.maxWorkspaceEntries, 2000);
      assert.strictEqual(cfg.gitTimeoutMs, 100);
      // Untouched keys keep their defaults.
      assert.strictEqual(cfg.includeProjectFiles, true);
    });
  });
});
