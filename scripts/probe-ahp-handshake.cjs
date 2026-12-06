/**
 * Replay VS Code's own AHP client handshake against a running Trinno host.
 *
 * VS Code 1.149 sends, as its first frame:
 *
 *   { jsonrpc, id, method: "initialize", params: {
 *       channel: "ahp-root://", protocolVersions: [...], clientId,
 *       clientInfo, _meta, initialSubscriptions: ["ahp-root://"] } }
 *
 * with the socket dialled as `ws://host:port?tkn=<token>`. This script starts
 * the host from `dist`, performs exactly that, prints the result and exits
 * non-zero when the handshake is rejected or the root snapshot is missing.
 *
 *   node scripts/probe-ahp-handshake.cjs
 */
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const { startStandaloneHost } = require('../dist/bos/infrastructure/ahp/standalone.js');

const ROOT = 'ahp-root://';
// What VS Code 1.149 offers, newest first.
const VERSIONS = ['1.2.0', '1.0.0', '0.10.0', '0.9.0'];

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'trinno-ahp-'));
  const log = (...args) => console.log('[host]', ...args);
  // Never publish: this host dies with the probe, and writing its port into the
  // user's settings.json would point the Agents window at a dead socket.
  const host = await startStandaloneHost({ home, port: 0, token: 'probe-token', publishSettings: false, log });
  const url = `${host.url}?tkn=${host.token}`;
  console.log('[probe] dialling', url);

  const ws = new WebSocket(url);
  const answer = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no initialize result within 10s')), 10000);
    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            channel: ROOT,
            protocolVersions: VERSIONS,
            clientId: 'probe-client',
            clientInfo: { name: 'probe', version: '0.0.1' },
            initialSubscriptions: [ROOT],
          },
        }),
      );
    });
    ws.addEventListener('message', (event) => {
      const frame = JSON.parse(String(event.data));
      if (frame.id !== 1) return;
      clearTimeout(timer);
      resolve(frame);
    });
    ws.addEventListener('error', () => reject(new Error('websocket error')));
  });

  ws.close();
  await host.close();

  if (answer.error) {
    console.error('[probe] initialize rejected:', JSON.stringify(answer.error));
    process.exit(1);
  }
  const result = answer.result ?? {};
  const rootSnapshot = (result.snapshots ?? []).find((s) => s.resource === ROOT);
  console.log('[probe] protocolVersion =', result.protocolVersion);
  console.log('[probe] serverInfo      =', JSON.stringify(result.serverInfo));
  console.log('[probe] snapshot        =', rootSnapshot ? 'root present' : 'MISSING root snapshot');

  const problems = [];
  if (result.protocolVersion !== '1.0.0') problems.push(`negotiated ${result.protocolVersion}, expected 1.0.0`);
  if (!rootSnapshot) problems.push('no ahp-root:// snapshot in initialize result');
  for (const problem of problems) console.error('[probe]', problem);
  process.exit(problems.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('[probe] failed:', error);
  process.exit(1);
});
