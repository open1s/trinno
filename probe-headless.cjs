/* Throwaway probe: can the compiled AHP host run outside the extension host? */
const Module = require('module');
const originalLoad = Module._load;
const listeners = [];
const stub = {
  workspace: {
    getConfiguration: () => ({ get: (_k, f) => f, has: () => false, inspect: () => undefined, update: async () => undefined }),
    workspaceFolders: undefined,
    notebookDocuments: [],
    onDidChangeConfiguration: () => ({ dispose: () => undefined }),
    fs: { readFile: async () => Buffer.from('{}'), writeFile: async () => undefined },
  },
  window: {
    activeNotebookEditor: undefined,
    activeTextEditor: undefined,
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined,
    createOutputChannel: () => ({ appendLine: () => undefined, append: () => undefined, show: () => undefined, dispose: () => undefined }),
  },
  Uri: { file: (p) => ({ fsPath: p, scheme: 'file', toString: () => p }), joinPath: (b, ...p) => ({ fsPath: [b.fsPath, ...p].join('/') }) },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  NotebookCellKind: { Code: 1, Markup: 2 },
  EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} dispose() {} },
  Disposable: class { constructor(fn) { this.fn = fn; } dispose() { this.fn?.(); } },
};
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return stub;
  return originalLoad.call(this, request, parent, isMain);
};

const path = require('path');
const WebSocket = require('ws');
const { AhpHost } = require(path.join(__dirname, 'dist/bos/infrastructure/ahp/host.js'));
const { startAhpWebSocketServer } = require(path.join(__dirname, 'dist/bos/infrastructure/ahp/websocket.js'));

(async () => {
  const host = new AhpHost({
    runner: {
      provider: 'trinno',
      displayName: 'Trinno Research Assist',
      description: 'probe',
      models: () => [{ id: 'probe-model', provider: 'trinno', name: 'probe-model' }],
      startTurn(request, emit) {
        emit({ kind: 'text', text: `echo: ${request.text}` });
        return { done: Promise.resolve({ status: 'complete' }), cancel() {} };
      },
    },
    defaultWorkingDirectories: () => [__dirname],
    log: () => {},
  });
  const server = await startAhpWebSocketServer(host, { port: 0, token: 'probe-token-probe-token', requireToken: true, log: () => {} });
  console.log('listening', server.url);

  const ws = new WebSocket(`${server.url}?tkn=probe-token-probe-token`);
  const pending = new Map();
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    else console.log('notif', JSON.stringify(msg).slice(0, 200));
  });
  const call = (id, method, params) => new Promise((resolve) => { pending.set(id, resolve); ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); });
  await new Promise((r) => ws.on('open', r));

  const init = await call(1, 'initialize', { channel: 'ahp-root://', protocolVersions: ['1.2.0', '1.0.0', '0.9.0'], clientId: 'probe', clientInfo: { name: 'probe' }, initialSubscriptions: ['ahp-root://'] });
  console.log('initialize:', JSON.stringify(init).slice(0, 400));
  const create = await call(2, 'createSession', { channel: 'ahp-session:/s1', provider: 'trinno' });
  console.log('createSession:', JSON.stringify(create));
  const sub = await call(3, 'subscribe', { channel: 'ahp-session:/s1' });
  console.log('session snapshot:', JSON.stringify(sub).slice(0, 400));
  ws.close();
  await server.close();
  process.exit(0);
})().catch((err) => { console.error('FAILED', err); process.exit(1); });
