/**
 * The Trinno agent host as a plain Node process.
 *
 * The Agents window only lists an agent host it can reach, and an extension host
 * dies with its window. Running the host here instead means Trinno stays in the
 * window's agent list whether or not an editor window is open — which is what a
 * *remote* agent host is supposed to be.
 *
 * What this file owns:
 *
 *   - the listening socket (port and token persisted in `~/.bos/agent-host.json`,
 *     so an entry written today still points at a live server tomorrow);
 *   - the `chat.remoteAgentHosts` entry the Agents window reads, refreshed on
 *     every start so it follows a port that had to move;
 *   - clean shutdown on SIGTERM/SIGINT.
 *
 * It is started by the login service (`service.ts`), and can be run by hand:
 *
 *     node dist/bos/infrastructure/ahp/standalone.js
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { AhpHost } from './host';
import { HOST_NAME, mergeAgentHostEntry, mergeSettingBoolean } from './settings-entry';
import { installVscodeShim } from './vscode-shim';
import { startAhpWebSocketServer, type RunningAhpWebSocketServer } from './websocket';

export const STATE_FILE = 'agent-host.json';
export const SETTING_ENABLED = 'chat.remoteAgentHostsEnabled';
export const DEFAULT_PORT = 8737;

/** What survives a restart: the address the Agents window should dial. */
export interface AgentHostState {
  readonly version: number;
  readonly token: string;
  readonly port?: number;
  readonly url?: string;
  /** `<userData>`, so the host can find `User/settings.json` on any install. */
  readonly userDataDir?: string;
  /** Working directories a new session starts in when the client names none. */
  readonly workingDirectories?: readonly string[];
}

export interface StandaloneOptions {
  /** Trinno's own home for state and logs; defaults to `~/.bos`. */
  readonly home?: string;
  /** VS Code's `User`-parent directory; defaults to the platform location. */
  readonly userDataDir?: string;
  /** Port to try first; falls back to the next free ports when taken. */
  readonly port?: number;
  /** Token to require; read from (and written to) the state file otherwise. */
  readonly token?: string;
  readonly workingDirectories?: readonly string[];
  /**
   * Write the host's address into `User/settings.json`. Off for a throwaway
   * host (a probe, a test): its port dies with the process, so publishing it
   * would point the Agents window at a socket nobody listens on any more.
   */
  readonly publishSettings?: boolean;
  readonly log?: (message: string, detail?: unknown) => void;
}

export interface StandaloneHost {
  readonly url: string;
  readonly port: number;
  readonly token: string;
  readonly statePath: string;
  /** The settings file that was updated, when it was safe to update one. */
  readonly settingsPath?: string;
  /** Everything the host could not do, in the order it happened. */
  readonly warnings: readonly string[];
  close(): Promise<void>;
}

function defaultHome(): string {
  return path.join(os.homedir(), '.bos');
}

function defaultUserDataDirs(): string[] {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return [
      path.join(home, 'Library', 'Application Support', 'Code'),
      path.join(home, 'Library', 'Application Support', 'Code - Insiders'),
    ];
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
    return [path.join(appData, 'Code'), path.join(appData, 'Code - Insiders')];
  }
  const config = process.env.XDG_CONFIG_HOME ?? path.join(home, '.config');
  return [path.join(config, 'Code'), path.join(config, 'Code - Insiders'), path.join(config, 'VSCodium')];
}

/** `User/settings.json` for the first install that actually has one. */
export function findSettingsFile(userDataDir?: string): string | undefined {
  const candidates = userDataDir ? [userDataDir, ...defaultUserDataDirs()] : defaultUserDataDirs();
  for (const dir of candidates) {
    const file = path.join(dir, 'User', 'settings.json');
    if (fs.existsSync(file)) return file;
  }
  return undefined;
}

export function readState(home = defaultHome()): AgentHostState | undefined {
  try {
    const raw = fs.readFileSync(path.join(home, STATE_FILE), 'utf8');
    const parsed = JSON.parse(raw) as Partial<AgentHostState>;
    if (typeof parsed.token !== 'string' || parsed.token.length < 16) return undefined;
    return {
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      token: parsed.token,
      ...(typeof parsed.port === 'number' ? { port: parsed.port } : {}),
      ...(typeof parsed.url === 'string' ? { url: parsed.url } : {}),
      ...(typeof parsed.userDataDir === 'string' ? { userDataDir: parsed.userDataDir } : {}),
      ...(Array.isArray(parsed.workingDirectories)
        ? { workingDirectories: parsed.workingDirectories.filter((item): item is string => typeof item === 'string') }
        : {}),
    };
  } catch {
    return undefined;
  }
}

export function writeState(home: string, state: AgentHostState): string {
  const file = path.join(home, STATE_FILE);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  return file;
}

/** Newer Trinno builds keep a token; the oldest acceptable one is 16 chars. */
export function ensureToken(existing?: string): string {
  if (existing && existing.length >= 16) return existing;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { randomBytes } = require('node:crypto') as typeof import('node:crypto');
  return randomBytes(24).toString('hex');
}

interface WritableSettings {
  readonly file: string;
  readonly changed: boolean;
}

/**
 * Put Trinno's address into the Agents window's host list.
 *
 * Returns `undefined` when there is no settings file to edit: creating a VS Code
 * user directory from here would be worse than telling the user to launch the
 * editor once.
 */
export function publishSettingsEntry(
  settingsFile: string | undefined,
  url: string,
  token: string,
): WritableSettings | undefined {
  if (!settingsFile) return undefined;
  const before = fs.readFileSync(settingsFile, 'utf8');
  let after: string;
  try {
    after = mergeAgentHostEntry(before, {
      address: url.replace(/^wss?:\/\//, ''),
      name: HOST_NAME,
      connectionToken: token,
    });
    after = mergeSettingBoolean(after, SETTING_ENABLED, true);
  } catch (error) {
    // A settings file this host cannot parse is left exactly as it is: a
    // corrupted settings.json costs the user every setting they have.
    throw new Error(
      `${settingsFile} could not be parsed (${error instanceof Error ? error.message : String(error)}); left unchanged`,
    );
  }
  if (after === before) return { file: settingsFile, changed: false };
  fs.writeFileSync(settingsFile, after, 'utf8');
  return { file: settingsFile, changed: true };
}

/**
 * Start the host and keep the Agents window pointed at it.
 *
 * The returned host is live until `close()`; nothing else is left listening.
 */
export async function startStandaloneHost(options: StandaloneOptions = {}): Promise<StandaloneHost> {
  const log = options.log ?? ((message: string, detail?: unknown) => console.log(message, detail ?? ''));
  const home = options.home ?? defaultHome();
  const previous = readState(home);
  const token = ensureToken(options.token ?? process.env.TRINNO_AHP_TOKEN ?? previous?.token);
  const userDataDir = options.userDataDir ?? process.env.TRINNO_AHP_USER_DATA ?? previous?.userDataDir;
  const workingDirectories = options.workingDirectories ?? previous?.workingDirectories ?? [];
  const preferred = options.port ?? (Number(process.env.TRINNO_AHP_PORT) || previous?.port) ?? DEFAULT_PORT;

  // The shim has to be in place before `chat/agent` is loaded, which is why the
  // runner is required here and not imported at the top of the file.
  installVscodeShim({ workspaceFolders: workingDirectories, log: (message) => log(message) });
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const runnerModule = require('./runner') as typeof import('./runner');
  const runner = process.env.TRINNO_AHP_STUB_RUNNER === '1'
    ? echoRunner()
    : runnerModule.createTrinnoRunner({ log: (message, detail) => log(message, detail) });

  const host = new AhpHost({
    runner,
    defaultWorkingDirectories: () => [...workingDirectories],
    log: (message, detail) => log(message, detail),
  });

  const warnings: string[] = [];
  const ports: number[] = [];
  for (let attempt = 0; attempt < 10; attempt++) ports.push(preferred + attempt);
  ports.push(0);

  let server: RunningAhpWebSocketServer | undefined;
  let lastError: unknown;
  for (const port of ports) {
    try {
      server = await startAhpWebSocketServer(host, {
        port,
        token,
        requireToken: true,
        log: (message, detail) => log(message, detail),
      });
      break;
    } catch (error) {
      lastError = error;
      if ((error as { code?: string } | undefined)?.code !== 'EADDRINUSE') throw error;
      log(`port ${port} is busy, trying the next one`);
    }
  }
  if (!server) {
    host.dispose();
    throw lastError instanceof Error ? lastError : new Error('could not bind an agent host port');
  }

  let published: WritableSettings | undefined;
  if (options.publishSettings !== false) {
    const settingsFile = findSettingsFile(userDataDir);
    try {
      published = publishSettingsEntry(settingsFile, server.url, token);
      if (!published) {
        warnings.push('no VS Code settings.json found; run the editor once, then restart this host');
      }
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : String(error));
    }
  }
  for (const warning of warnings) log(`warning: ${warning}`);

  const statePath = writeState(home, {
    version: 1,
    token,
    port: server.port,
    url: server.url,
    ...(userDataDir ? { userDataDir } : {}),
    ...(workingDirectories.length > 0 ? { workingDirectories } : {}),
  });

  log(`Trinno agent host listening on ${server.url}`, { settings: published?.file, state: statePath });

  return {
    url: server.url,
    port: server.port,
    token,
    statePath,
    ...(published ? { settingsPath: published.file } : {}),
    warnings,
    async close() {
      host.dispose();
      await server?.close();
    },
  };
}

/** A runner that answers without a model, for tests and smoke checks. */
function echoRunner(): import('./host').AgentRunner {
  return {
    provider: 'trinno',
    displayName: 'Trinno Research Assist',
    description: 'Headless echo runner',
    models: () => [{ id: 'echo', provider: 'trinno', name: 'echo' }],
    startTurn(request, emit) {
      emit({ kind: 'text', text: `echo: ${request.text}` });
      return { done: Promise.resolve({ status: 'complete' as const }), cancel: () => undefined };
    },
  };
}

/** Entry point used by the login service. */
export async function main(): Promise<void> {
  const host = await startStandaloneHost();
  const stop = (signal: string): void => {
    console.log(`received ${signal}, closing the Trinno agent host`);
    void host.close().then(() => process.exit(0));
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error('Trinno agent host failed to start:', error instanceof Error ? error.stack : String(error));
    process.exit(1);
  });
}
