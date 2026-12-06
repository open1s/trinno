/**
 * VS Code glue for Trinno's AHP agent host.
 *
 * The Agents window only lists agent hosts that speak AHP, so Trinno has to be
 * one: a loopback WebSocket server ({@link startAhpWebSocketServer}) driven by
 * {@link AhpHost} and a Trinno turn runner. This module starts that server with
 * the extension, tells the workbench where it is, and stops it again on
 * deactivation. Nothing here parses frames — that stays in `host.ts`.
 *
 * The address is published three ways, best first:
 *
 *   1. `vscode.chat.registerRemoteAgentHost` — the official API. Ephemeral, real
 *      host name, no settings touched. Gated behind the `remoteAgentHost`
 *      proposal, so it only works when VS Code was started with
 *      `--enable-proposed-api open1s.trinno-research`.
 *   2. `chat.remoteAgentHosts` — the same user setting "Add Remote Agent Host…"
 *      writes. Works on a stock install; leaves an entry behind.
 *   3. Manual: show the URL so the reader can paste it into the picker.
 *
 * The port is stable (8737 by default) so a settings entry keeps pointing at a
 * live server across reloads; if it is taken the next free one is used.
 */
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { createModuleLogger } from '../logging/logger';
import { AhpHost } from './host';
import { HOST_NAME as SETTING_HOST_NAME, mergeAgentHostEntry, mergeSettingBoolean } from './settings-entry';
import { createTrinnoRunner } from './runner';
import {
  installService,
  refreshLauncher,
  resolveNodeBinary,
  serviceKind,
  serviceStatus,
  uninstallService,
} from './service';
import { readState } from './standalone';
import { startAhpWebSocketServer, type RunningAhpWebSocketServer } from './websocket';

const logger = createModuleLogger('ahp-host');

const HOST_NAME = SETTING_HOST_NAME;
const TOKEN_KEY = 'trinno.agentHost.token';
const SETTING_ENABLED = 'chat.remoteAgentHostsEnabled';
const DEFAULT_PORT = 8737;
const PORT_ATTEMPTS = 10;

/** How the host address reached the workbench. */
export type RegistrationMode = 'api' | 'settings' | 'background' | 'manual';

export interface AgentHostStatus {
  /** `ws://host:port`, the URL the workbench dials. */
  readonly url: string;
  readonly port: number;
  readonly token: string;
  readonly registration: RegistrationMode;
}

interface RunningHost {
  readonly status: AgentHostStatus;
  readonly clients: () => number;
  stop(): Promise<void>;
}

let running: RunningHost | undefined;
let registrations: vscode.Disposable[] = [];

function config(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('trinno.agentHost');
}

/** Trinno's home for the host's own state; the service launcher lives here too. */
function hostHome(): string {
  return path.join(os.homedir(), '.bos');
}

/** Places a real node binary usually lives, best first, for the login service. */
function nodeCandidates(): string[] {
  const candidates = [
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    '/usr/bin/node',
  ];
  try {
    // The extension host inherits the user's PATH, so this finds mise, nvm and
    // asdf installs the fixed locations miss.
    const found = execFileSync('which', ['-a', 'node'], { encoding: 'utf8' });
    candidates.push(...found.split('\n').map((line) => line.trim()).filter(Boolean));
  } catch {
    // No PATH lookup available: the fixed locations are still worth trying.
  }
  return candidates;
}

/** The entry point the login service runs; part of the installed extension. */
function standaloneEntry(context: vscode.ExtensionContext): string {
  return path.join(context.extensionPath, 'dist', 'bos', 'infrastructure', 'ahp', 'standalone.js');
}

/**
 * The address a login service is already serving, if one is installed.
 *
 * A window host asked for the same port would either fail or move to the next
 * one and rewrite the settings entry, which then breaks the moment the window
 * closes. So a service, when present, owns the address. The launcher symlink is
 * repointed at the running extension first, so an upgrade is picked up on the
 * service's next start instead of leaving it on a deleted directory.
 */
function backgroundHostStatus(context: vscode.ExtensionContext): AgentHostStatus | undefined {
  const status = serviceStatus(hostHome());
  if (!status.installed) return undefined;
  try {
    refreshLauncher(hostHome(), standaloneEntry(context));
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : String(error) },
      'could not repoint the agent host launcher at this extension version',
    );
  }
  const state = readState(hostHome());
  if (!state?.url || !state.port) {
    logger.warn('a Trinno agent host service is installed but has no published address yet');
    return undefined;
  }
  return { url: state.url, port: state.port, token: state.token, registration: 'background' };
}

/** The connection token for this install, created once and reused. */
function ensureToken(context: vscode.ExtensionContext): string {
  const stored = context.globalState.get<string>(TOKEN_KEY);
  if (typeof stored === 'string' && stored.length >= 16) return stored;
  const token = crypto.randomBytes(24).toString('hex');
  void context.globalState.update(TOKEN_KEY, token);
  return token;
}

/**
 * Bind the first free port at or after `preferred`.
 *
 * A busy port is the common case (two windows, a leftover process), and it is
 * not an error: the reader still gets a working host, one port over.
 */
async function bind(
  host: AhpHost,
  preferred: number,
  token: string,
): Promise<RunningAhpWebSocketServer> {
  const ports = [preferred];
  for (let i = 1; i < PORT_ATTEMPTS; i++) ports.push(preferred + i);
  ports.push(0);

  let last: unknown;
  for (const port of ports) {
    try {
      return await startAhpWebSocketServer(host, {
        port,
        token,
        requireToken: true,
        log: (message, detail) => logger.debug({ detail }, message),
      });
    } catch (error) {
      last = error;
      if (!isAddressInUse(error)) throw error;
      logger.debug({ port }, 'agent host port busy, trying the next one');
    }
  }
  throw last instanceof Error ? last : new Error(`Could not bind an agent host port near ${preferred}`);
}

function isAddressInUse(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'EADDRINUSE';
}

/** Publish the address through the official API when the build allows it. */
function registerViaApi(url: string, token: string): boolean {
  const chat = vscode.chat as unknown as {
    registerRemoteAgentHost?: (options: {
      name: string;
      address: string;
      connectionToken?: string;
    }) => vscode.Disposable;
  };
  if (typeof chat?.registerRemoteAgentHost !== 'function') return false;
  try {
    registrations.push(chat.registerRemoteAgentHost({ name: HOST_NAME, address: url, connectionToken: token }));
    return true;
  } catch (error) {
    // The member exists but the proposal is not enabled, so VS Code throws.
    logger.info(
      { error: error instanceof Error ? error.message : String(error) },
      'registerRemoteAgentHost unavailable; falling back to settings',
    );
    return false;
  }
}

/**
 * Append or refresh Trinno's entry in `chat.remoteAgentHosts`.
 *
 * `WorkspaceConfiguration.update` is not usable here: `chat.remoteAgentHosts` is
 * contributed by the Agents workbench, so in the plain editor window that hosts
 * this extension it is not registered and the update throws. The file is edited
 * directly instead, through the merge that keeps every other host's entry, and
 * `chat.remoteAgentHostsEnabled` is set so the Agents window dials it.
 */
async function registerViaSettings(context: vscode.ExtensionContext, url: string, token: string): Promise<boolean> {
  const file = userSettingsPath(context);
  let before: string;
  try {
    before = Buffer.from(await vscode.workspace.fs.readFile(file)).toString('utf8');
  } catch {
    // No settings file yet: nothing to register against.
    logger.info(`${file.fsPath} does not exist yet; skipping the settings path`);
    return false;
  }
  let after: string;
  try {
    after = mergeAgentHostEntry(before, {
      // VS Code validates the bare `host:port`; a trailing path is noise.
      address: url.replace(/^wss?:\/\//, '').replace(/\/+$/, ''),
      name: HOST_NAME,
      connectionToken: token,
    });
    after = mergeSettingBoolean(after, SETTING_ENABLED, true);
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : String(error) },
      `could not register Trinno in ${file.fsPath}`,
    );
    return false;
  }
  if (after === before) return true;
  try {
    await vscode.workspace.fs.writeFile(file, Buffer.from(after, 'utf8'));
    logger.info({ url, file: file.fsPath }, 'registered Trinno in chat.remoteAgentHosts');
    return true;
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : String(error) },
      `could not write ${file.fsPath}`,
    );
    return false;
  }
}

/** Drop Trinno's entry from `chat.remoteAgentHosts`, keeping everyone else's. */
async function forgetSettingsEntry(context: vscode.ExtensionContext): Promise<void> {
  const file = userSettingsPath(context);
  let before: string;
  try {
    before = Buffer.from(await vscode.workspace.fs.readFile(file)).toString('utf8');
  } catch {
    return;
  }
  let after: string;
  try {
    after = mergeAgentHostEntry(before, null);
  } catch {
    return;
  }
  if (after === before) return;
  try {
    await vscode.workspace.fs.writeFile(file, Buffer.from(after, 'utf8'));
    logger.info({ file: file.fsPath }, 'removed the stale Trinno entry from chat.remoteAgentHosts');
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : String(error) },
      'could not remove the stale chat.remoteAgentHosts entry',
    );
  }
}

function workspaceDirectories(): string[] {
  return (vscode.workspace.workspaceFolders ?? [])
    .filter((folder) => folder.uri.scheme === 'file')
    .map((folder) => folder.uri.fsPath);
}

/**
 * Start the agent host and publish its address.
 *
 * Returns the status so callers (and tests) can see the URL the workbench was
 * told about; a second call returns the running host instead of binding again.
 */
export async function startAgentHost(context: vscode.ExtensionContext): Promise<AgentHostStatus | undefined> {
  if (running) return running.status;

  const settings = config();
  const enabled = settings.get<boolean>('enabled') ?? true;
  if (!enabled) {
    await forgetSettingsEntry(context);
    logger.info('agent host disabled in settings');
    return undefined;
  }

  const background = backgroundHostStatus(context);
  if (background) {
    logger.info({ url: background.url }, 'a login-service agent host owns the address; not binding a second one');
    return background;
  }

  const token = ensureToken(context);
  const preferred = settings.get<number>('port') ?? DEFAULT_PORT;
  const host = new AhpHost({
    runner: createTrinnoRunner({ log: (message, detail) => logger.debug({ detail }, message) }),
    defaultWorkingDirectories: workspaceDirectories,
    log: (message, detail) => logger.debug({ detail }, message),
  });

  const server = await bind(host, preferred, token);
  const requested = settings.get<string>('registration') ?? 'auto';

  let registration: RegistrationMode = 'manual';
  if (requested !== 'manual') {
    const viaApi = requested === 'api' || requested === 'auto' ? registerViaApi(server.url, token) : false;
    if (viaApi) {
      registration = 'api';
    } else if (await registerViaSettings(context, server.url, token)) {
      registration = 'settings';
    }
  }

  const status: AgentHostStatus = { url: server.url, port: server.port, token, registration };
  running = {
    status,
    clients: () => server.clients(),
    async stop() {
      running = undefined;
      for (const disposable of registrations) {
        try {
          disposable.dispose();
        } catch {
          // A registration the workbench already dropped is not an error.
        }
      }
      registrations = [];
      host.dispose();
      await server.close();
    },
  };

  logger.info(
    { url: server.url, registration, clients: server.clients() },
    'Trinno agent host listening',
  );
  return status;
}

/** Stop the host if this session started one. */
export async function stopAgentHost(): Promise<void> {
  const current = running;
  if (!current) return;
  try {
    await current.stop();
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : String(error) },
      'agent host did not stop cleanly',
    );
  }
}

/** The running host, for commands and diagnostics. */
export function agentHostStatus(): AgentHostStatus | undefined {
  return running?.status;
}

function describeConnection(status = running?.status): string {
  if (!status) return 'The Trinno agent host is not running.';
  // A login-service host has no client list here: it runs in its own process.
  const clients = running?.clients();
  const registered =
    status.registration === 'manual'
      ? 'not registered — add it once via "Add Remote Agent Host…"'
      : status.registration === 'background'
        ? 'served by the login service (survives closing the window)'
        : `registered via ${status.registration}`;
  const counts =
    clients === undefined ? '' : ` · ${clients} client${clients === 1 ? '' : 's'}`;
  return `${status.url}${counts} · ${registered}`;
}

/**
 * `<userData>/User/settings.json`.
 *
 * `WorkspaceConfiguration.update` cannot write `chat.remoteAgentHosts` from a
 * window that has no such setting registered, which every plain editor window
 * is, so the file is written directly. `globalStorageUri` is
 * `<userData>/User/globalStorage/<extension id>`, so the user directory is two
 * levels up — the same path for stable, Insiders and portable installs.
 */
function userSettingsPath(context: vscode.ExtensionContext): vscode.Uri {
  const userDir = vscode.Uri.joinPath(context.globalStorageUri, '..', '..');
  return vscode.Uri.joinPath(userDir, 'settings.json');
}

async function readText(uri: vscode.Uri): Promise<string> {
  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return Buffer.from(bytes).toString('utf8');
  } catch {
    return '{\n}\n';
  }
}

/** Add Trinno to `chat.remoteAgentHosts` so the Agents window lists it. */
async function connectAgentsWindow(context: vscode.ExtensionContext): Promise<void> {
  const status = running?.status ?? (await startAgentHost(context));
  if (!status) {
    void vscode.window.showWarningMessage('The Trinno agent host is disabled in settings.');
    return;
  }

  const file = userSettingsPath(context);
  const before = await readText(file);
  let after: string;
  try {
    after = mergeAgentHostEntry(before, {
      address: status.url.replace(/^wss?:\/\//, '').replace(/\/+$/, ''),
      name: HOST_NAME,
      connectionToken: status.token,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const open = 'Open settings.json';
    const choice = await vscode.window.showErrorMessage(
      `Trinno could not read ${file.fsPath}: ${detail}`,
      open,
    );
    if (choice === open) await vscode.window.showTextDocument(file);
    return;
  }

  if (after === before) {
    void vscode.window.showInformationMessage(
      `Trinno is already listed for the Agents window (${status.url}).`,
    );
    return;
  }

  const write = 'Add to settings.json';
  const confirm = await vscode.window.showInformationMessage(
    `Add Trinno to ${file.fsPath}? The Agents window reads chat.remoteAgentHosts from there.`,
    { modal: true },
    write,
  );
  if (confirm !== write) return;

  try {
    await vscode.workspace.fs.writeFile(file, Buffer.from(after, 'utf8'));
  } catch (error) {
    void vscode.window.showErrorMessage(
      `Could not write ${file.fsPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }

  const reload = 'Reload Window';
  const choice = await vscode.window.showInformationMessage(
    `Trinno added to the Agents window agent list (${status.url}). Reopen the Agents window to see it.`,
    reload,
  );
  if (choice === reload) await vscode.commands.executeCommand('workbench.action.reloadWindow');
}

/**
 * Offer the login service once per extension version.
 *
 * The host lives in the extension host, so without the service an entry in
 * `chat.remoteAgentHosts` only resolves while a Trinno window is open — which
 * is the difference between "Trinno never shows up in the Agents window" and
 * "it does". Asking once keeps that a choice instead of a silent login item.
 */
export async function promptAgentHostService(context: vscode.ExtensionContext): Promise<void> {
  const key = 'trinno.agentHost.servicePrompted';
  if (context.globalState.get<string>(key) === context.extension.packageJSON.version) return;
  if (!config().get<boolean>('enabled', true)) return;
  if (serviceKind() === 'unsupported') return;
  if (serviceStatus(hostHome()).installed) return;

  await context.globalState.update(key, context.extension.packageJSON.version);

  const install = 'Install login service';
  const choice = await vscode.window.showInformationMessage(
    'Trinno answers the VS Code Agents window only while a Trinno window is open. Install its login service so the agent host runs in the background and Trinno stays listed.',
    install,
    'Not now',
  );
  if (choice === install) void vscode.commands.executeCommand('trinno-chat.agentHost.installService');
}

/** Commands that make the host visible and recoverable without a log hunt. */
export function registerAgentHostCommands(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('trinno-chat.agentHost.connect', () => connectAgentsWindow(context)),
    vscode.commands.registerCommand('trinno-chat.agentHost.status', async () => {
      const status = await startAgentHost(context);
      if (!status) {
        void vscode.window.showInformationMessage('The Trinno agent host is disabled.');
        return;
      }
      const copy = 'Copy address & token';
      const choice = await vscode.window.showInformationMessage(describeConnection(status), copy);
      if (choice === copy) {
        // `tkn` is the parameter the chat client itself appends to a dial URL.
        await vscode.env.clipboard.writeText(`${status.url}?tkn=${status.token}`);
        void vscode.window.showInformationMessage(
          'Copied. In the Agents window run "Add Remote Agent Host…" and paste it.',
        );
      }
    }),
    vscode.commands.registerCommand('trinno-chat.agentHost.installService', async () => {
      const entry = standaloneEntry(context);
      const nodePath = resolveNodeBinary({
        entry,
        configured: config().get<string>('nodePath') || process.env['TRINNO_NODE_PATH'],
        candidates: nodeCandidates(),
      });
      if (!nodePath) {
        void vscode.window.showErrorMessage(
          'No Node.js binary that can load Trinno was found. Install Node.js, or set trinno.agentHost.nodePath to its full path, then run this command again.',
        );
        return;
      }
      const { status, warnings } = installService({ home: hostHome(), scriptPath: entry, nodePath });
      if (!status.installed) {
        void vscode.window.showErrorMessage(
          `Could not install the Trinno agent host service with ${nodePath}. ${warnings.join('; ')}`,
        );
        return;
      }
      void vscode.window.showInformationMessage(
        warnings.length > 0
          ? `Trinno agent host service installed with ${nodePath}, with warnings: ${warnings.join('; ')}`
          : `Trinno agent host service installed with ${nodePath}. It starts at login, so the Agents window reaches Trinno with no editor window open.`,
      );
    }),
    vscode.commands.registerCommand('trinno-chat.agentHost.uninstallService', async () => {
      const { status, warnings } = uninstallService(hostHome());
      if (status.installed) {
        void vscode.window.showErrorMessage(
          `Could not remove the Trinno agent host service. ${warnings.join('; ')}`,
        );
        return;
      }
      void vscode.window.showInformationMessage(
        'Trinno agent host service removed. A running service stops at next login, or now: quit it from your session.',
      );
    }),
  );
}
