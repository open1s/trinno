import { describe, it } from 'mocha';
import { strict as assert } from 'assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  SERVICE_LABEL,
  launchAgentPlist,
  resolveNodeBinary,
  serviceKind,
  servicePaths,
  serviceStatus,
  systemdUnit,
} from '../../bos/infrastructure/ahp/service';

const SPEC = {
  nodePath: '/opt/homebrew/bin/node',
  launcher: '/Users/someone/.bos/agent-host/standalone.js',
  logPath: '/Users/someone/.bos/agent-host/agent-host.log',
};

describe('ahp: login service definition', () => {
  it('runs node against the stable launcher, not the extension folder', () => {
    const plist = launchAgentPlist(SPEC);
    assert.match(plist, new RegExp(`<string>${SERVICE_LABEL}</string>`));
    assert.ok(plist.includes(`<string>${SPEC.nodePath}</string>`));
    assert.ok(plist.includes(`<string>${SPEC.launcher}</string>`));
    assert.ok(plist.includes('<key>KeepAlive</key>\n    <true/>'));
    assert.ok(plist.includes('<key>RunAtLoad</key>\n    <true/>'));
    // A VS Code binary only behaves as node with this set; a real node ignores it.
    assert.ok(plist.includes('<key>ELECTRON_RUN_AS_NODE</key>'));
  });

  it('escapes a path that would otherwise break the plist', () => {
    const plist = launchAgentPlist({ ...SPEC, nodePath: '/opt/a&b/node' });
    assert.ok(plist.includes('<string>/opt/a&amp;b/node</string>'));
  });

  it('writes a systemd user unit that keeps the service alive', () => {
    const unit = systemdUnit(SPEC);
    assert.ok(unit.includes(`ExecStart=${SPEC.nodePath} ${SPEC.launcher}`));
    assert.ok(unit.includes('Restart=always'));
    assert.ok(unit.includes('WantedBy=default.target'));
    assert.ok(unit.includes(`StandardError=append:${SPEC.logPath}`));
  });

  it('keeps the launcher and log under the Trinno home', () => {
    const paths = servicePaths('/tmp/trinno-home');
    assert.equal(paths.launcher, '/tmp/trinno-home/agent-host/standalone.js');
    assert.equal(paths.log, '/tmp/trinno-home/agent-host/agent-host.log');
  });

  it('reports the platform service kind and never claims an install it cannot see', () => {
    const status = serviceStatus('/tmp/trinno-home');
    assert.equal(status.kind, serviceKind());
    if (serviceKind() === 'unsupported') {
      assert.equal(status.installed, false);
      assert.equal(status.unit, undefined);
    } else {
      const expected =
        serviceKind() === 'launchd' ? servicePaths().plist : servicePaths().unit;
      assert.equal(status.unit, path.resolve(expected));
    }
  });
});

describe('ahp: node binary resolution', () => {
  const entry = '/tmp/standalone.js';

  it('takes the configured binary first when it loads the host', () => {
    const chosen = resolveNodeBinary({
      entry,
      configured: '/custom/node',
      candidates: ['/usr/bin/node'],
      check: candidate => candidate === '/custom/node',
    });
    assert.equal(chosen, '/custom/node');
  });

  it('skips a binary that cannot load the host', () => {
    const chosen = resolveNodeBinary({
      entry,
      configured: '/custom/node',
      candidates: ['/opt/homebrew/bin/node'],
      check: candidate => candidate === '/opt/homebrew/bin/node',
    });
    assert.equal(chosen, '/opt/homebrew/bin/node');
  });

  it('falls through to the running binary last', () => {
    const chosen = resolveNodeBinary({
      entry,
      candidates: ['/nope'],
      check: candidate => candidate === process.execPath,
    });
    assert.equal(chosen, process.execPath);
  });

  it('probes each distinct candidate once', () => {
    const probed: string[] = [];
    resolveNodeBinary({
      entry,
      configured: '/usr/bin/node',
      candidates: ['/usr/bin/node', '/usr/bin/node'],
      check: candidate => {
        probed.push(candidate);
        return false;
      },
    });
    assert.deepEqual(probed, ['/usr/bin/node', process.execPath]);
  });

  it('returns undefined when nothing can run the host, so the caller can explain', () => {
    assert.equal(resolveNodeBinary({ entry, candidates: ['/nope'], check: () => false }), undefined);
  });

  it('ignores an empty configured value', () => {
    const chosen = resolveNodeBinary({
      entry,
      configured: '',
      candidates: ['/opt/homebrew/bin/node'],
      check: candidate => candidate === '/opt/homebrew/bin/node',
    });
    assert.equal(chosen, '/opt/homebrew/bin/node');
  });

  it('has a real launcher path under the user home', () => {
    assert.ok(servicePaths().launcher.startsWith(path.join(os.homedir(), '.bos')));
  });
});

describe('ahp: a throwaway host stays out of the user settings', () => {
  it('does not publish an address that dies with the probe', async () => {
    process.env.TRINNO_AHP_STUB_RUNNER = '1';
    // Required here so the shim is installed before the chat stack loads.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { findSettingsFile, startStandaloneHost } = require('../../bos/infrastructure/ahp/standalone');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'trinno-publish-'));
    const settingsFile: string | undefined = findSettingsFile();
    const before = settingsFile ? fs.readFileSync(settingsFile, 'utf8') : undefined;

    const host = await startStandaloneHost({ home, port: 0, token: 'probe-token-0123456789', publishSettings: false, log: () => undefined });
    try {
      assert.equal(host.settingsPath, undefined);
      assert.ok(!(host.warnings as string[]).some((warning: string) => warning.includes('settings.json')));
      if (settingsFile && before !== undefined) {
        assert.equal(fs.readFileSync(settingsFile, 'utf8'), before);
      }
    } finally {
      await host.close();
      fs.rmSync(home, { recursive: true, force: true });
      delete process.env.TRINNO_AHP_STUB_RUNNER;
    }
  });
});
