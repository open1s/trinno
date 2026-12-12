import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createModuleLogger } from './logging/logger';

const log = createModuleLogger('gitignore');

/** Trinno keeps per-project agent state under `<workspace>/.bos`. */
export const BOS_STATE_DIR = '.bos';

/**
 * The whole rule: one `*` inside `<workspace>/.bos/.gitignore`.
 *
 * A `.gitignore` inside the folder hides every file and sub folder of `.bos` —
 * present and future — without a recursive rule, and it never matches anything
 * outside the folder, so the project's own `.gitignore` stays exactly as the
 * user wrote it.
 */
export const BOS_IGNORE_ENTRY = '*';

const IGNORE_FILE = '.gitignore';

export type EnsureBosIgnoredResult = 'created' | 'already-ignored' | 'skipped';

/** Whether a `.bos/.gitignore` body already hides the folder's whole content. */
function ignoresEverything(current: string): boolean {
  return current.split(/\r?\n/).some((line) => line.trim() === BOS_IGNORE_ENTRY);
}

/**
 * Put `<workspaceRoot>/.bos/.gitignore` in place with a single `*` line, so a
 * project under git never sees Trinno's state as untracked noise.
 *
 * Idempotent: an existing file that already carries the rule is left
 * byte-for-byte untouched. `workspaceRoot` is optional so callers that only know
 * "no folder is open" can pass it through.
 */
export function ensureBosIgnored(workspaceRoot: string | undefined): EnsureBosIgnoredResult {
  if (!workspaceRoot) return 'skipped';

  // A project root, not the machine: `~/.bos` and a `.bos` at the filesystem
  // root are Trinno's own home, not a project to annotate.
  const resolved = path.resolve(workspaceRoot);
  if (resolved === os.homedir() || resolved === path.parse(resolved).root) return 'skipped';

  const dir = path.join(resolved, BOS_STATE_DIR);
  const file = path.join(dir, IGNORE_FILE);

  try {
    if (ignoresEverything(fs.readFileSync(file, 'utf-8'))) return 'already-ignored';
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      log.warn({ err: err?.message, file }, 'could not read .bos/.gitignore');
      return 'skipped';
    }
  }

  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${BOS_IGNORE_ENTRY}\n`, 'utf-8');
  } catch (err: any) {
    log.warn({ err: err?.message, file }, 'could not write .bos/.gitignore');
    return 'skipped';
  }

  return 'created';
}
