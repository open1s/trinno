#!/usr/bin/env node
/**
 * Drive the REAL trinno worker (dist/bos/worker.js) against a mock LLM and
 * check the features the panel depends on still work on ezbos 2.1.0.
 *
 * Usage: node .scratch/smoke/drive.js            (SMOKE_DEBUG=1 to echo events)
 * Requires: dist/ built (npx tsc -p ./) and the mock started by this script.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const WS = path.join(__dirname, 'ws');
const LOGDIR = path.join(__dirname, 'logs');
const MOCKLOG = path.join(__dirname, 'mock-requests.jsonl');
const PORT = Number(process.env.MOCK_PORT || 11500);
const SESSION = 'smoke-session-1';
const DEBUG = process.env.SMOKE_DEBUG === '1';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

const mockRequests = () => {
  try {
    return fs.readFileSync(MOCKLOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- mock server
const mock = spawn(process.execPath, [path.join(__dirname, 'mock-llm.js')], {
  env: { ...process.env, MOCK_PORT: String(PORT), MOCK_LOG: MOCKLOG },
  stdio: ['ignore', 'pipe', 'pipe'],
});
mock.stdout.on('data', (b) => { if (DEBUG) process.stdout.write('[mock] ' + b); });

// ---------------------------------------------------------------- worker
const events = [];
let stdoutBuf = '';
const child = spawn(process.execPath, [path.join(REPO, 'dist', 'bos', 'worker.js')], {
  cwd: REPO,
  env: {
    ...process.env,
    TRINNO_LOG_DIR: LOGDIR,
    TRINNO_LOG_LEVEL: process.env.TRINNO_LOG_LEVEL || 'warn',
  },
  stdio: ['pipe', 'pipe', 'pipe'],
});

child.stdout.on('data', (b) => {
  stdoutBuf += b.toString();
  const lines = stdoutBuf.split('\n');
  stdoutBuf = lines.pop() || '';
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      msg.__at = Date.now();
      events.push(msg);
      if (DEBUG) console.log('  <<', JSON.stringify(msg).slice(0, 300));
    } catch {
      if (DEBUG) console.log('  << (raw)', line.slice(0, 200));
    }
  }
});
child.stderr.on('data', (b) => { if (DEBUG) console.log('  [stderr]', b.toString().trim().slice(0, 300)); });

const send = (obj) => child.stdin.write(JSON.stringify(obj) + '\n');

function waitFor(pred, timeoutMs, label) {
  const start = Date.now();
  const seen = events.length;
  return new Promise((resolve, reject) => {
    const tick = () => {
      const hit = events.slice(seen).find(pred);
      if (hit) return resolve(hit);
      if (Date.now() - start > timeoutMs) {
        return reject(new Error('timeout waiting for ' + label + ' after ' + timeoutMs + 'ms'));
      }
      setTimeout(tick, 25);
    };
    tick();
  });
}

const isDone = (id) => (m) => m.type === 'done' && (id === undefined || m.messageId === id);
const isError = (id) => (m) => m.type === 'error' && (id === undefined || m.messageId === id);
const isSettled = (id) => (m) => isDone(id)(m) || isError(id)(m);

const TOOL_PERMISSIONS = {
  read_file: 'allow', list_dir: 'allow', grep_search: 'allow', glob_files: 'allow',
  ast_grep: 'allow', write_file: 'allow', load_offline_skill: 'allow', load_skill: 'allow',
  edit_file: 'allow', ast_edit: 'allow', bash: 'allow', triz_principles: 'allow',
  triz_parameters: 'allow', triz_contradiction: 'allow', triz_insight: 'allow',
  triz_su_field: 'allow', triz_ideality: 'allow', triz_s_curve: 'allow',
  triz_search: 'allow', papers_download: 'allow', papers_list_downloaded: 'allow',
  todowrite: 'allow', todoread: 'allow', typst_lint: 'allow', typst_lsp_status: 'allow',
  websearch: 'allow', memory_search: 'allow', memory_store: 'allow',
};

function chatPayload(messageId, text, extra = {}) {
  return {
    type: 'chat',
    messageId,
    text,
    workspaceRoot: WS,
    context: null,
    persona: { name: 'Research Assistant', prompt: '' },
    apiKey: 'test-key',
    model: 'mock-model',
    baseUrl: `http://127.0.0.1:${PORT}/v1`,
    toolPermissions: TOOL_PERMISSIONS,
    // Empty list keeps the run off the developer's ~/.bos MCP servers.
    mcp: { servers: [] },
    sandboxEnabled: false,
    ...extra,
  };
}

const tokenText = (from) => events.filter((e) => e.type === 'token' && e.tokenType === 'Text' && e.__at >= from)
  .map((e) => e.text || '').join('');

async function main() {
  fs.rmSync(WS, { recursive: true, force: true });
  fs.rmSync(LOGDIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(WS, '.bos'), { recursive: true });
  fs.mkdirSync(LOGDIR, { recursive: true });
  fs.writeFileSync(MOCKLOG, '');

  await waitFor((m) => m.type === 'ready', 20000, 'worker ready');
  const t0 = Date.now();
  // The panel always sends permissions + sandbox on init; composeRoot() builds the
  // permission hook from them, so per-message values alone would still prompt.
  send({ type: 'init', workspaceRoot: WS, apiKey: 'test-key', toolPermissions: TOOL_PERMISSIONS, sandboxEnabled: false });

  // ---- 1. tool round trip (agent plans with todowrite, then answers) ------
  let from = Date.now();
  const toolId = 'smoke_tool_1';
  send(chatPayload(toolId, 'TOOL: plan this work', { sessionId: SESSION }));
  const toolDone = await waitFor(isSettled(toolId), 180000, 'tool turn');
  check('worker boots and composes deps (BrainOS + tools + hooks)', toolDone.type === 'done',
    `${Date.now() - t0}ms to first done` + (toolDone.type === 'error' ? ' error=' + JSON.stringify(toolDone).slice(0, 160) : ''));
  check('hidden tools stay off the tool-card stream (todowrite)', events.filter((e) => e.type === 'token' && e.__at >= from && e.tokenType === 'ToolCall').length === 0,
    'ToolCall tokens=' + events.filter((e) => e.type === 'token' && e.__at >= from && e.tokenType === 'ToolCall').length);
  check('tool result is fed back to the model', mockRequests().some((r) => r.sawToolResult && /smoke test/.test(String(r.toolResultText || ''))),
    (mockRequests().filter((r) => r.sawToolResult).pop() || {}).toolResultText?.slice(0, 90) || 'no second round logged');
  const todoPath = path.join(WS, '.bos', 'memory', 'todo-store.json');
  let todoOk = false;
  let todoDetail = 'missing ' + todoPath;
  try {
    const store = JSON.parse(fs.readFileSync(todoPath, 'utf8'));
    todoOk = Array.isArray(store.todos) && store.todos.some((t) => String(t.content).includes('smoke test'));
    todoDetail = 'todos=' + JSON.stringify(store.todos);
  } catch (e) {
    todoDetail = String(e);
  }
  check('todowrite executed for real (todo store written)', todoOk, todoDetail.slice(0, 160));
  check('todowrite reaches the panel as a todo update', events.some((e) => e.type === 'todo-update' && e.__at >= from && (e.todos || []).length > 0),
    JSON.stringify(events.filter((e) => e.type === 'todo-update' && e.__at >= from).slice(-1)).slice(0, 120));
  check('progress gate sees the todowrite (no stall nudge loop)', mockRequests().length === 2,
    'model requests this turn=' + mockRequests().length + ' kinds=' + JSON.stringify(mockRequests().map((r) => r.kind)));
  check('tool turn streamed the follow-up answer', tokenText(from).includes('Todo list saved'), JSON.stringify(tokenText(from).slice(0, 80)));
  check('done carries sessionId + brainOsSession', toolDone.sessionId === SESSION && !!toolDone.brainOsSession,
    'session=' + toolDone.sessionId + ' exported=' + (toolDone.brainOsSession || '').length + 'B');
  const sessionId = toolDone.sessionId;
  const exported = toolDone.brainOsSession;

  // ---- 2. visible tool round trip (bash through the panel) ---------------
  from = Date.now();
  const bashId = 'smoke_bash_1';
  send(chatPayload(bashId, 'BASH: run the smoke command', { sessionId }));
  const bashDone = await waitFor(isSettled(bashId), 180000, 'bash turn');
  const bashCall = events.filter((e) => e.type === 'token' && e.__at >= from && e.tokenType === 'ToolCall').pop();
  const bashResult = events.filter((e) => e.type === 'token' && e.__at >= from && e.tokenType === 'ToolResult').pop();
  check('visible tool call reaches the panel', !!bashCall && String(bashCall.text).includes('bash'),
    bashCall ? JSON.stringify(bashCall).slice(0, 120) : 'no ToolCall token');
  check('visible tool result reaches the panel with its output', !!bashResult && String(bashResult.text).includes('trinno-smoke-ok'),
    bashResult ? JSON.stringify(bashResult).slice(0, 160) : 'no ToolResult token');
  check('bash turn: no error', bashDone.type === 'done', bashDone.type === 'error' ? JSON.stringify(bashDone).slice(0, 160) : '');

  // ---- 3. plain text turn on the same session ----------------------------
  from = Date.now();
  const plainId = 'smoke_plain_1';
  send(chatPayload(plainId, 'PLAIN: say hello', {
    sessionId,
    context: 'Active editor: notes.md [markdown, 3 lines]\nCursor: line 2',
  }));
  const plainDone = await waitFor(isSettled(plainId), 180000, 'plain turn');
  check('plain turn: no error', plainDone.type === 'done', plainDone.type === 'error' ? JSON.stringify(plainDone).slice(0, 160) : '');
  check('plain turn: streamed text tokens', tokenText(from).includes('Hello from mock'), JSON.stringify(tokenText(from).slice(0, 60)));
  check('plain turn: session reused across messages', plainDone.sessionId === sessionId, 'session=' + plainDone.sessionId);

  // ---- context auto injection --------------------------------------------
  const plainReq = mockRequests().filter((r) => r.hasAutoContext).pop();
  check('auto context block reaches the model prompt', !!plainReq,
    plainReq ? plainReq.autoContextHead.slice(0, 120) : 'no request carried <auto_context>');
  check('auto context carries the extension-host snapshot', !!plainReq && /notes\.md/.test(plainReq.autoContextHead || ''),
    plainReq ? plainReq.autoContextHead.slice(0, 200) : '');
  check('auto context is a user-turn prefix, not the system prompt',
    !!plainReq && plainReq.roles[0] === 'system' && plainReq.roles[plainReq.roles.length - 1] === 'user',
    plainReq ? 'roles=' + JSON.stringify(plainReq.roles) : '');

  // ---- 3. cancel mid-stream ----------------------------------------------
  from = Date.now();
  const slowId = 'smoke_slow_1';
  send(chatPayload(slowId, 'SLOW: count slowly', { sessionId }));
  await waitFor((m) => m.type === 'token' && m.messageId === slowId, 60000, 'first slow token');
  await sleep(150);
  const tokensBeforeCancel = events.filter((e) => e.type === 'token' && e.messageId === slowId).length;
  send({ type: 'cancel', messageId: slowId });
  await sleep(1500);
  const tokensAfterCancel = events.filter((e) => e.type === 'token' && e.messageId === slowId).length;
  check('cancel stops the stream', tokensBeforeCancel > 0 && tokensAfterCancel - tokensBeforeCancel <= 2,
    `tokens ${tokensBeforeCancel} -> ${tokensAfterCancel}`);
  check('cancel does not surface a user-facing error', !events.some((e) => isError(slowId)(e)),
    JSON.stringify(events.filter((e) => isError(slowId)(e)).slice(0, 1)).slice(0, 120));

  // ---- 4. worker survives the cancel -------------------------------------
  from = Date.now();
  const afterId = 'smoke_after_cancel_1';
  send(chatPayload(afterId, 'TOOL: still alive?', {
    sessionId,
    context: 'Active editor: notes.md [markdown, 9 lines]\nCursor: line 7',
  }));
  const afterDone = await waitFor(isSettled(afterId), 180000, 'post-cancel turn');
  const reusedReq = mockRequests().filter((r) => r.hasAutoContext).pop();
  check('reused agent still gets a fresh block (not pinned to turn one)',
    !!reusedReq && /9 lines/.test(reusedReq.autoContextHead || ''),
    reusedReq ? reusedReq.autoContextHead.slice(0, 200) : 'no auto-context request');
  check('worker serves the next turn after a cancel', afterDone.type === 'done' && tokenText(from).length > 0,
    afterDone.type === 'error' ? JSON.stringify(afterDone).slice(0, 160) : JSON.stringify(tokenText(from).slice(0, 50)));

  // ---- 5. session restore across a worker round ---------------------------
  const restoreId = 'smoke_restore_1';
  // A *new* session key forces started.importSession(brainOsSession) instead of
  // reusing the live agent — the path a reloaded window takes.
  send(chatPayload(restoreId, 'TOOL: what did we talk about?', { sessionId: SESSION + '-restored', brainOsSession: exported }));
  const restoreDone = await waitFor(isSettled(restoreId), 180000, 'restore turn');
  const restoreReq = mockRequests()
    .filter((r) => `${r.lastUserText || ''} ${r.lastUserTextTail || ''}`.includes('what did we talk about'))
    .pop();
  check('restore turn: no error', restoreDone.type === 'done', restoreDone.type === 'error' ? JSON.stringify(restoreDone).slice(0, 160) : '');
  check('restored session history reaches the model', !!restoreReq && restoreReq.nMessages >= 4,
    restoreReq ? 'nMessages=' + restoreReq.nMessages + ' roles=' + JSON.stringify(restoreReq.roles) : 'no request logged');

  // ---- 6. slash command path ---------------------------------------------
  from = Date.now();
  const helpId = 'smoke_help_1';
  send({ type: 'chat', messageId: helpId, text: '/help', workspaceRoot: WS, apiKey: 'test-key' });
  await waitFor((m) => (m.type === 'done' && (m.messageId === helpId || !m.messageId)) || isError(helpId)(m), 60000, 'slash help');
  check('slash command path answers', tokenText(from).length > 20, JSON.stringify(tokenText(from).slice(0, 60)));

  // ---- 6b. /context shows exactly what was injected -----------------------
  from = Date.now();
  const ctxId = 'smoke_context_1';
  send({
    type: 'slash',
    messageId: ctxId,
    text: '/context',
    workspaceRoot: WS,
    apiKey: 'test-key',
    model: 'mock-model',
    baseUrl: `http://127.0.0.1:${PORT}/v1`,
  });
  await waitFor((m) => (m.type === 'done' && (m.messageId === ctxId || !m.messageId)) || isError(ctxId)(m), 60000, 'slash context');
  {
    const ctxText = tokenText(from);
    check('/context reports the injected block', ctxText.includes('Sections:') && ctxText.includes('<auto_context>'),
      JSON.stringify(ctxText.slice(0, 120)));
  }

  // ---- 7. todo status request (panel badge) -------------------------------
  send({ type: 'todo-status-request', workspaceRoot: WS });
  const todoEvt = await waitFor((m) => m.type === 'todo-update', 20000, 'todo status').catch(() => null);
  check('todo status request answers from the store', !!todoEvt && (todoEvt.todos || []).length > 0,
    todoEvt ? 'todos=' + (todoEvt.todos || []).length : 'no todo event');

  // ---- 8. mcp status request ----------------------------------------------
  send({ type: 'mcp-status-request' });
  const mcpEvt = await waitFor((m) => m.type === 'mcp-status', 20000, 'mcp status').catch(() => null);
  check('MCP status request answers', !!mcpEvt, mcpEvt ? 'servers=' + JSON.stringify(mcpEvt.servers || []).slice(0, 80) : 'no event');

  // ---- 9. clean shutdown --------------------------------------------------
  const exited = new Promise((resolve) => child.once('exit', (code, sig) => resolve({ code, sig })));
  const tShutdown = Date.now();
  child.kill('SIGTERM');
  const exitInfo = await Promise.race([exited, sleep(15000).then(() => null)]);
  check('SIGTERM shuts the worker down (bus closed, no hang)', !!exitInfo,
    exitInfo ? `code=${exitInfo.code} sig=${exitInfo.sig} ${Date.now() - tShutdown}ms` : 'did not exit within 15s');

  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
  if (failed.length) {
    console.log('failed: ' + failed.map((f) => f.name).join(' | '));
    process.exitCode = 1;
  }
  finish();
}

function finish() {
  try { child.kill('SIGKILL'); } catch { /* ignore */ }
  try { mock.kill('SIGKILL'); } catch { /* ignore */ }
  process.exit(process.exitCode || 0);
}

main().catch((e) => {
  console.error('DRIVER ERROR: ' + (e && e.stack ? e.stack : e));
  console.log('\n' + results.filter((r) => r.ok).length + '/' + results.length + ' checks passed before the error');
  process.exitCode = 1;
  finish();
});
