import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Minimal 'vscode' surface for the modules chat/agent loads outside the host. */
const vscodeStub = {
  workspace: {
    getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback, has: () => false, update: async () => undefined }),
    workspaceFolders: undefined,
    notebookDocuments: [],
    onDidChangeConfiguration: () => ({ dispose: () => undefined }),
  },
  window: {
    activeNotebookEditor: undefined,
    activeTextEditor: undefined,
    showInformationMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    showErrorMessage: async () => undefined,
    createOutputChannel: () => ({ appendLine: () => undefined, append: () => undefined, show: () => undefined, dispose: () => undefined }),
  },
  Uri: { file: (p: string) => ({ fsPath: p, scheme: 'file', toString: () => p }) },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  NotebookCellKind: { Code: 1, Markup: 2 },
};

/**
 * Stand-in for dist/bos/worker.js: stays up for the whole session (like the real
 * worker) and answers each todo-status-request with exactly one todo-update
 * line, so "how many handlers received one worker event" is measurable.
 */
const FAKE_WORKER = `
process.stdout.write(JSON.stringify({ type: 'ready' }) + '\\n');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  const lines = buf.split('\\n');
  buf = lines.pop() || '';
  for (const line of lines) {
    if (!line.trim()) continue;
    let msg = {};
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === 'todo-status-request') {
      process.stdout.write(JSON.stringify({ type: 'todo-update', todos: [{ content: 'x', status: 'pending', priority: 'medium' }] }) + '\\n');
    }
  }
});
process.stdin.resume();
setTimeout(() => process.exit(0), 120000);
`;

describe('Worker spawn: one stdout handler per worker', function () {
  this.timeout(60_000);

  let agent: any;
  let restoreLoad: (() => void) | null = null;
  let dir = '';

  before(function () {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trinno-single-spawn-'));
    const workerPath = path.join(dir, 'worker.js');
    fs.writeFileSync(workerPath, FAKE_WORKER, 'utf-8');
    process.env.TRINNO_WORKER_PATH = workerPath;
    // chat/agent pulls in chat/settings, which requires 'vscode' at load time.
    const Module = require('module');
    const originalLoad = Module._load;
    Module._load = function (request: string, parent: unknown, isMain: boolean) {
      if (request === 'vscode') return vscodeStub;
      return originalLoad.call(this, request, parent, isMain);
    };
    restoreLoad = () => { Module._load = originalLoad; };
    for (const modKey of Object.keys(require.cache)) {
      if (modKey.includes('chat/agent')) delete require.cache[modKey];
    }
    agent = require('../../chat/agent');
  });

  after(function () {
    try { agent?.disposeAgent(); } catch { /* ignore */ }
    delete process.env.TRINNO_WORKER_PATH;
    if (restoreLoad) restoreLoad();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  it('boot fan-out shares one spawn, so one worker event reaches the panel once', async function () {
    let events = 0;
    agent.agentEvents.on(agent.AgentEvent.TodoUpdate, () => { events++; });

    // Exactly what panel boot does in one tick (panel.ts sendWelcome + init).
    // Each of these used to enter ensureWorker()'s spawn path: every call killed
    // the worker the previous one started and attached its own stdout handler,
    // so a single worker event reached the panel once per handler (four
    // "Context injected" tips, four copies of anything else not deduped).
    const started = Date.now();
    await Promise.all([
      agent.initializeAgent(dir),
      agent.requestMcpStatus(),
      agent.requestLspStatus(),
      agent.requestTodoStatus(),
    ]);
    const bootMs = Date.now() - started;
    assert.ok(bootMs < 3000, `boot fan-out took ${bootMs}ms; concurrent callers must share one spawn instead of waiting out readiness timeouts`);

    // Past the readiness timeout that used to attach late handlers to the
    // surviving worker while the session stayed up.
    await sleep(5500);

    events = 0;
    await agent.requestTodoStatus();
    await sleep(500);

    assert.strictEqual(
      events,
      1,
      `one todo-status-request produced ${events} todo-update events; the worker must have exactly one stdout handler`
    );
  });
});
