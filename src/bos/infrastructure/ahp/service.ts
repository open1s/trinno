/**
 * Trinno's agent host as a login service.
 *
 * A window-owned host disappears with the window, which is exactly when the
 * Agents window still expects to find it. This module turns the host into a
 * supervised background process — a launchd agent on macOS, a systemd user unit
 * on Linux — so the address in `chat.remoteAgentHosts` stays live.
 *
 * The unit never points at a versioned extension directory: it runs
 * `~/.bos/agent-host/standalone.js`, a symlink that the extension refreshes on
 * every activation. Upgrading Trinno therefore never leaves the service pointing
 * at a directory the update deleted.
 *
 * The text builders are pure so they can be tested without touching launchd.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const SERVICE_LABEL = 'io.open1s.trinno-agent-host';
export const LAUNCHER_FILE = 'standalone.js';
export const LOG_FILE = 'agent-host.log';

export interface ServicePaths {
  /** Where the entry point symlink lives; stable across Trinno upgrades. */
  readonly launcher: string;
  /** launchd plist (macOS). */
  readonly plist: string;
  /** systemd user unit (Linux). */
  readonly unit: string;
  readonly log: string;
}

export interface ServiceSpec {
  /** Absolute path to the node-compatible binary that runs the host. */
  readonly nodePath: string;
  readonly launcher: string;
  readonly logPath: string;
  readonly env?: Record<string, string>;
}

export type ServiceKind = 'launchd' | 'systemd' | 'unsupported';

export function servicePaths(home = path.join(os.homedir(), '.bos')): ServicePaths {
  const dir = path.join(home, 'agent-host');
  const user = os.homedir();
  return {
    launcher: path.join(dir, LAUNCHER_FILE),
    plist: path.join(user, 'Library', 'LaunchAgents', `${SERVICE_LABEL}.plist`),
    unit: path.join(user, '.config', 'systemd', 'user', 'trinno-agent-host.service'),
    log: path.join(dir, LOG_FILE),
  };
}

export function serviceKind(): ServiceKind {
  if (process.platform === 'darwin') return 'launchd';
  if (process.platform === 'linux') return 'systemd';
  return 'unsupported';
}

function xml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** launchd property list for the host. KeepAlive restarts it after a crash. */
export function launchAgentPlist(spec: ServiceSpec): string {
  const env: Record<string, string> = {
    // A real node ignores this; the VS Code binary needs it to run as Node.
    ELECTRON_RUN_AS_NODE: '1',
    ...(spec.env ?? {}),
  };
  const envXml = Object.entries(env)
    .map(([key, value]) => `      <key>${xml(key)}</key>\n      <string>${xml(value)}</string>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${xml(SERVICE_LABEL)}</string>
    <key>ProgramArguments</key>
    <array>
      <string>${xml(spec.nodePath)}</string>
      <string>${xml(spec.launcher)}</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
${envXml}
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ProcessType</key>
    <string>Interactive</string>
    <key>StandardOutPath</key>
    <string>${xml(spec.logPath)}</string>
    <key>StandardErrorPath</key>
    <string>${xml(spec.logPath)}</string>
  </dict>
</plist>
`;
}

/** systemd user unit for the host. */
export function systemdUnit(spec: ServiceSpec): string {
  const envLines = Object.entries({ ELECTRON_RUN_AS_NODE: '1', ...(spec.env ?? {}) })
    .map(([key, value]) => `Environment=${key}=${value}`)
    .join('\n');
  return `[Unit]
Description=Trinno agent host (Agents window)
After=network.target

[Service]
Type=simple
ExecStart=${spec.nodePath} ${spec.launcher}
Restart=always
RestartSec=2
${envLines}
StandardOutput=append:${spec.logPath}
StandardError=append:${spec.logPath}

[Install]
WantedBy=default.target
`;
}

export interface InstallOptions {
  readonly home?: string;
  /** The `dist/.../standalone.js` of the installed extension. */
  readonly scriptPath: string;
  /** Defaults to the running binary. */
  readonly nodePath?: string;
  readonly env?: Record<string, string>;
  /** Skip launching the service (used by tests). */
  readonly dryRun?: boolean;
}

export interface ServiceStatus {
  readonly installed: boolean;
  readonly kind: ServiceKind;
  readonly launcher?: string;
  readonly unit?: string;
}

export interface NodeResolution {
  /** The host entry point the service will run: `dist/.../ahp/standalone.js`. */
  readonly entry: string;
  /** A user-chosen binary; tried first. */
  readonly configured?: string | undefined;
  readonly candidates?: readonly string[];
  /** Injection point for tests; defaults to loading the host's dependencies. */
  readonly check?: (candidate: string) => boolean;
}

/**
 * Can this binary actually run the host?
 *
 * The entry point itself is cheap, but its runner graph reaches native bindings
 * that are built for the ABI of whatever node ran `npm install`. A binary that
 * cannot load them starts, dies, and gets restarted forever by launchd, so the
 * candidate is proven before any unit file is written. `require.main` is not
 * this module when it is only required, so nothing binds a port here.
 */
function loadsHost(nodePath: string, entry: string): boolean {
  const runner = path.join(path.dirname(entry), 'runner.js');
  const script = `require(${JSON.stringify(entry)});require(${JSON.stringify(runner)})`;
  try {
    const result = spawnSync(nodePath, ['-e', script], {
      encoding: 'utf8',
      timeout: 30000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

/**
 * The node binary the login service should use.
 *
 * Inside an extension host `process.execPath` is the VS Code binary: it only
 * acts as node with `ELECTRON_RUN_AS_NODE=1`, and even then it cannot load the
 * native bindings the agent stack ships. A login service also has no shell
 * `PATH`, so the binary has to be an absolute path resolved at install time and
 * proven to work.
 */
export function resolveNodeBinary(options: NodeResolution): string | undefined {
  const check = options.check ?? ((candidate: string) => loadsHost(candidate, options.entry));
  const seen = new Set<string>();
  for (const candidate of [options.configured, ...(options.candidates ?? []), process.execPath]) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    if (check(candidate)) return candidate;
  }
  return undefined;
}

/** Whether a login service is installed for this user. */
export function serviceStatus(home = path.join(os.homedir(), '.bos')): ServiceStatus {
  const kind = serviceKind();
  const paths = servicePaths(home);
  const unitPath = kind === 'launchd' ? paths.plist : kind === 'systemd' ? paths.unit : undefined;
  return {
    installed: unitPath !== undefined && fs.existsSync(unitPath),
    kind,
    launcher: paths.launcher,
    ...(unitPath ? { unit: unitPath } : {}),
  };
}

/**
 * Point the stable launcher at the extension that is running right now.
 *
 * Called on every activation, so an upgrade refreshes the target without
 * touching the unit itself.
 */
export function refreshLauncher(home: string, scriptPath: string): string {
  const paths = servicePaths(home);
  fs.mkdirSync(path.dirname(paths.launcher), { recursive: true });
  try {
    fs.unlinkSync(paths.launcher);
  } catch {
    // No previous launcher: the symlink below is the first one.
  }
  fs.symlinkSync(scriptPath, paths.launcher);
  return paths.launcher;
}

function run(command: string, args: string[]): { ok: boolean; output: string } {
  try {
    const output = execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, output };
  } catch (error) {
    const detail = error as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, output: `${detail.stderr ?? ''}${detail.stdout ?? ''}${detail.message ?? ''}`.trim() };
  }
}

/**
 * Install and start the login service.
 *
 * Returns the warnings instead of throwing: a service that could not be loaded
 * must not take the extension down with it, and the caller shows them.
 */
export function installService(options: InstallOptions): { status: ServiceStatus; warnings: string[] } {
  const home = options.home ?? path.join(os.homedir(), '.bos');
  const kind = serviceKind();
  const paths = servicePaths(home);
  const warnings: string[] = [];
  if (kind === 'unsupported') {
    return { status: serviceStatus(home), warnings: ['this platform has no supported background service (macOS and Linux only)'] };
  }

  const launcher = refreshLauncher(home, options.scriptPath);
  fs.mkdirSync(path.dirname(paths.log), { recursive: true });
  const spec: ServiceSpec = {
    nodePath: options.nodePath ?? process.execPath,
    launcher,
    logPath: paths.log,
    ...(options.env ? { env: options.env } : {}),
  };

  if (options.dryRun) return { status: serviceStatus(home), warnings };

  if (kind === 'launchd') {
    fs.mkdirSync(path.dirname(paths.plist), { recursive: true });
    fs.writeFileSync(paths.plist, launchAgentPlist(spec), 'utf8');
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    run('launchctl', ['bootout', `gui/${uid}`, paths.plist]);
    const load = run('launchctl', ['bootstrap', `gui/${uid}`, paths.plist]);
    if (!load.ok) {
      // Older macOS wants the legacy verb; try it before giving up.
      const legacy = run('launchctl', ['load', '-w', paths.plist]);
      if (!legacy.ok) warnings.push(`launchctl could not load ${paths.plist}: ${load.output || legacy.output}`);
    }
  } else {
    fs.mkdirSync(path.dirname(paths.unit), { recursive: true });
    fs.writeFileSync(paths.unit, systemdUnit(spec), 'utf8');
    for (const args of [['--user', 'daemon-reload'], ['--user', 'enable', '--now', 'trinno-agent-host.service']]) {
      const result = run('systemctl', args);
      if (!result.ok) warnings.push(`systemctl ${args.join(' ')} failed: ${result.output}`);
    }
  }

  return { status: serviceStatus(home), warnings };
}

/** Stop and remove the login service. The settings entry is left to the caller. */
export function uninstallService(home = path.join(os.homedir(), '.bos')): { status: ServiceStatus; warnings: string[] } {
  const kind = serviceKind();
  const paths = servicePaths(home);
  const warnings: string[] = [];

  if (kind === 'launchd') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    run('launchctl', ['bootout', `gui/${uid}`, paths.plist]);
    try {
      fs.unlinkSync(paths.plist);
    } catch {
      // Already gone: nothing to remove.
    }
  } else if (kind === 'systemd') {
    run('systemctl', ['--user', 'disable', '--now', 'trinno-agent-host.service']);
    try {
      fs.unlinkSync(paths.unit);
    } catch {
      // Already gone.
    }
    run('systemctl', ['--user', 'daemon-reload']);
  } else {
    warnings.push('this platform has no supported background service');
  }

  try {
    fs.unlinkSync(paths.launcher);
  } catch {
    // Already gone.
  }
  return { status: serviceStatus(home), warnings };
}
