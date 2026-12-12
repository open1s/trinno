import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { ensureBosIgnored, BOS_IGNORE_ENTRY } from '../../bos/infrastructure/gitignore';

/**
 * Trinno writes its per-project state to `<workspace>/.bos`. A project under git
 * must not see that folder — or anything below it — as untracked noise. The rule
 * is a single `*` line in `<workspace>/.bos/.gitignore`, so the helper is checked
 * against real git rather than against its own pattern logic.
 */
describe('workspace .gitignore keeps .bos out of git', () => {
  let root: string;

  const bosIgnore = (): string => path.join(root, '.bos', '.gitignore');
  const readBosIgnore = (): string => fs.readFileSync(bosIgnore(), 'utf-8');
  const git = (args: string[]): string =>
    execFileSync('git', args, { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'trinno-gitignore-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('writes one `*` line into .bos and git ignores every file below it', () => {
    fs.mkdirSync(path.join(root, '.bos', 'sessions', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(root, '.bos', 'search-cache.json'), '{}');
    fs.writeFileSync(path.join(root, '.bos', 'sessions', 'deep', 's1.json'), '{}');
    fs.writeFileSync(path.join(root, 'main.py'), 'print(1)\n');

    assert.strictEqual(ensureBosIgnored(root), 'created');
    assert.strictEqual(BOS_IGNORE_ENTRY, '*');
    assert.strictEqual(readBosIgnore(), '*\n');

    git(['init', '-q']);
    // exit status 0 means ignored; a non-ignored path throws out of execFileSync.
    assert.doesNotThrow(() => git(['check-ignore', '--quiet', '.bos/sessions/deep/s1.json']));
    assert.doesNotThrow(() => git(['check-ignore', '--quiet', '.bos/search-cache.json']));
    git(['add', '-A']);
    // Staging the whole tree picks up the source file and nothing from `.bos` —
    // no file, no sub folder, not even the ignore file itself.
    assert.deepStrictEqual(git(['ls-files']).trim().split('\n').sort(), ['main.py']);
    assert.strictEqual(git(['status', '--porcelain', '--untracked-files=all']).includes('.bos'), false);
  });

  it('leaves the project\'s own .gitignore untouched and does not create one', () => {
    const projectIgnore = 'node_modules/\ndist/\n';

    assert.strictEqual(ensureBosIgnored(root), 'created');
    assert.strictEqual(fs.existsSync(path.join(root, '.gitignore')), false);

    fs.writeFileSync(path.join(root, '.gitignore'), projectIgnore);
    fs.rmSync(bosIgnore());
    assert.strictEqual(ensureBosIgnored(root), 'created');
    assert.strictEqual(fs.readFileSync(path.join(root, '.gitignore'), 'utf-8'), projectIgnore);
  });

  it('is idempotent: a second run leaves the file byte-for-byte unchanged', () => {
    ensureBosIgnored(root);
    const once = readBosIgnore();
    const stat = fs.statSync(bosIgnore());

    assert.strictEqual(ensureBosIgnored(root), 'already-ignored');
    assert.strictEqual(readBosIgnore(), once);
    assert.strictEqual(fs.statSync(bosIgnore()).mtimeMs, stat.mtimeMs);
  });

  for (const body of ['*\n', '*', 'node_modules/\n*\n', '  *  \n', '*\r\n']) {
    it(`recognises ${JSON.stringify(body)} as already hiding the folder`, () => {
      fs.mkdirSync(path.join(root, '.bos'), { recursive: true });
      fs.writeFileSync(bosIgnore(), body);

      assert.strictEqual(ensureBosIgnored(root), 'already-ignored');
      assert.strictEqual(readBosIgnore(), body);
    });
  }

  it('replaces a .bos/.gitignore that does not hide everything with the single line', () => {
    fs.mkdirSync(path.join(root, '.bos'), { recursive: true });
    fs.writeFileSync(bosIgnore(), '.bos/sessions/\n');

    assert.strictEqual(ensureBosIgnored(root), 'created');
    assert.strictEqual(readBosIgnore(), '*\n');
  });

  it('creates the folder and its .gitignore when the project has no .bos yet', () => {
    assert.strictEqual(ensureBosIgnored(root), 'created');
    assert.strictEqual(readBosIgnore(), '*\n');
  });

  it('skips without throwing when no workspace folder is open', () => {
    assert.strictEqual(ensureBosIgnored(undefined), 'skipped');
    assert.strictEqual(fs.existsSync(path.join(root, '.bos')), false);
  });

  it('never writes outside a project: home and the filesystem root are skipped', () => {
    const homeBos = path.join(os.homedir(), '.bos', '.gitignore');
    const before = fs.existsSync(homeBos) ? fs.readFileSync(homeBos, 'utf-8') : null;

    assert.strictEqual(ensureBosIgnored(os.homedir()), 'skipped');
    assert.strictEqual(ensureBosIgnored(path.parse(process.cwd()).root), 'skipped');

    const after = fs.existsSync(homeBos) ? fs.readFileSync(homeBos, 'utf-8') : null;
    assert.strictEqual(after, before);
  });

  it('writes into the folder Trinno actually works on, not a parent', () => {
    const nested = path.join(root, 'hello');
    fs.mkdirSync(nested);

    assert.strictEqual(ensureBosIgnored(nested), 'created');
    assert.strictEqual(fs.readFileSync(path.join(nested, '.bos', '.gitignore'), 'utf-8'), '*\n');
    assert.strictEqual(fs.existsSync(path.join(root, '.bos')), false);
  });
});
