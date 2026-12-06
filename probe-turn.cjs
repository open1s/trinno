/* Probe 2: real Trinno runner headless — a full AHP turn against the configured LLM. */
const Module = require('module');
const originalLoad = Module._load;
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
const { createTrinnoRunner, trinnoModels } = require(path.join(__dirname, 'dist/bos/infrastructure/ahp/runner.js'));

(async () => {
  console.log('models:', JSON.stringify(trinnoModels()));
  const host = new AhpHost({ runner: createTrinnoRunner(), defaultWorkingDirectories: () => [__dirname], log: () => {} });
  const server = await startAhpWebSocketServer(host, { port: 0, token: 'probe-token-probe-token', requireToken: true, log: () => {} });
  const ws = new WebSocket(`${server.url}?tkn=probe-token-probe-token`);
  const pending = new Map();
  let text = '';
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
    const action = msg.params?.action;
    if (!action) return;
    if (action.type === 'chat/delta') text += action.content ?? '';
    else if (action.type === 'chat/turnComplete' || action.type === 'chat/turnCancelled' || action.type === 'chat/error') {
      console.log('turn end:', action.type, 'chars=', text.length);
      console.log('--- reply ---\n' + text.slice(0, 600));
      ws.close(); server.close().then(() => process.exit(0));
    } else if (action.type === 'chat/responsePart' || action.type === 'session/ready') console.log('action:', action.type);
  });
  const call = (id, method, params) => new Promise((resolve) => { pending.set(id, resolve); ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); });
  await new Promise((r) => ws.on('open', r));
  await call(1, 'initialize', { channel: 'ahp-root://', protocolVersions: ['1.2.0', '1.0.0'], clientId: 'probe', initialSubscriptions: ['ahp-root://'] });
  await call(2, 'createSession', { channel: 'ahp-session:/probe', provider: 'trinno' });
  const sub = await call(3, 'subscribe', { channel: 'ahp-session:/probe' });
  const chatUri = sub.result.snapshot.state.defaultChat;
  await call(4, 'subscribe', { channel: chatUri });
  const model = trinnoModels()[0]?.id;
  ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'dispatchAction', params: { channel: chatUri, clientSeq: 1, action: { type: 'chat/turnStarted', turnId: 't1', startedAt: new Date().toISOString(), model, message: { text: 'Reply with exactly: AHP OK', origin: { kind: 'user' } } } } }));
  setTimeout(() => { console.log('TIMEOUT after 180s; chars=', text.length); process.exit(2); }, 180000);
})().catch((err) => { console.error('FAILED', err); process.exit(1); });
