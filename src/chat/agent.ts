import * as childProcess from 'child_process';
import * as nodePath from 'path';
import { EventEmitter } from 'events';
import type { ExtToWebViewMessage } from './messages';
import { getAgentRunOptions, getChatConfig } from './settings';
import { DEFAULT_TOOL_PERMISSIONS } from '../bos/infrastructure/config/toolPermissions';
import { extractNotebookContext, insertCellAt, undoLastInsert } from './context';
import { createModuleLogger } from '../bos/infrastructure/logging/logger';
import { isStaleCancel } from '../bos/cancel_target';
import type { ChatImage } from '../bos/chat_image.js';
import { normalizeChatImages } from '../bos/chat_image.js';
import { buildExtensionContext } from './auto_context';

const log = createModuleLogger('chat-agent');

interface InsertedCell {
  notebookUri: string;
  cellIndex: number;
  timestamp: number;
}

type TokenCallback = (msg: ExtToWebViewMessage) => void;

function buildTokenMsg(raw: any): ExtToWebViewMessage {
  if (raw.tokenType === 'ToolCall' || raw.tokenType === 'ToolResult') {
    log.debug({
      tokenType: raw.tokenType,
      toolId: raw.toolId,
      text: typeof raw.text === 'string' ? raw.text.slice(0, 200) : raw.text,
      isBackground: typeof raw.text === 'string' && raw.text.includes('"background":true'),
    }, '[TOOL-STATUS] worker→panel token relay');
  }
  return {
    type: 'token' as const,
    role: 'assistant' as const,
    tokenType: raw.tokenType,
    text: raw.text,
    ...(raw.args !== undefined ? { args: raw.args } : {}),
    ...(raw.toolId !== undefined ? { toolId: raw.toolId } : {}),
    ...(raw.promptTokens !== undefined ? { promptTokens: raw.promptTokens } : {}),
    ...(raw.completionTokens !== undefined ? { completionTokens: raw.completionTokens } : {}),
    ...(raw.totalTokens !== undefined ? { totalTokens: raw.totalTokens } : {}),
  };
}

type DoneCallback = (data?: any) => void;
export type ApprovalCallback = (id: string, toolName: string, args: Record<string, unknown>, metadata?: { description: string; dangerous: boolean; category: string }, bashIntent?: { action: string; target: string; risk: 'high' | 'medium' | 'low' }) => void;
type RateLimitedCallback = (retryAfter: number, error: string) => void;

export const agentEvents = new EventEmitter();
agentEvents.setMaxListeners(20);

export const AgentEvent = {
  McpStatus: 'mcp-status',
  LspStatus: 'lsp-status',
  TodoUpdate: 'todo-update',
  GoalProgress: 'goal-progress',
  SubagentStatus: 'subagent-status',
  AutoContext: 'auto-context',
} as const;

let workerProcess: childProcess.ChildProcess | null = null;
let workerReady = false;
let currentCallbacks: { token: TokenCallback; done: DoneCallback; error?: (err: string) => void; approval: ApprovalCallback | undefined; messageId?: string } | null = null;
let workerMessageHandler: ((chunk: Buffer) => void) | null = null;
// Worker process that currently owns workerMessageHandler. Attaching the
// persistent handler twice on the same process delivers every status event
// twice, so the attach below is keyed on this.
let persistentHandlerProc: childProcess.ChildProcess | null = null;
let activeDataHandler: ((chunk: Buffer) => void) | null = null;

// ---------------------------------------------------------------------------
// Single-flight dispatch queue.
//
// The worker stdio protocol is single in-flight: token lines carry no
// messageId, so only ONE request's stream may be attached to stdout at a
// time. Previously each sender did `removeListener(previous)` on attach,
// which meant concurrent callers silently stole the in-flight handler and
// the stolen stream never saw its own 'done' (rapid-input e2e: 2/10
// completed). Every sender now acquires the dispatch slot first and
// releases it on its terminal event (done/error/rate-limited/cancel/
// worker-unavailable), so concurrent sends serialize instead of clobbering
// each other.
// ---------------------------------------------------------------------------
let dispatchChain: Promise<void> = Promise.resolve();
let releaseInFlight: (() => void) | null = null;

/** Wait for the in-flight dispatch to settle, then claim the slot.
 *  Returns the release function the caller MUST invoke exactly once on a
 *  terminal path (makeSettle makes this idempotent). */
function acquireDispatch(): Promise<() => void> {
  const prev = dispatchChain;
  let release!: () => void;
  dispatchChain = new Promise<void>(resolve => { release = resolve; });
  return prev.then(() => {
    releaseInFlight = release;
    return release;
  });
}

function releaseDispatch(release: () => void): void {
  if (releaseInFlight === release) releaseInFlight = null;
  release();
}

/** Idempotent terminal wrapper: safe to call on every terminal path. */
function makeSettle(release: () => void): () => void {
  let settled = false;
  return () => {
    if (settled) return;
    settled = true;
    releaseDispatch(release);
  };
}

/**
 * Settle a request whose worker died mid-stream. Without this the dispatch
 * slot is never released and every later send blocks forever.
 */
function failInFlightRequest(proc: childProcess.ChildProcess, reason: string): void {
  if (activeDataHandler) {
    try { proc.stdout?.removeListener('data', activeDataHandler); } catch { /* proc gone */ }
  }
  activeDataHandler = null;
  const cb = currentCallbacks;
  currentCallbacks = null;
  if (releaseInFlight) releaseDispatch(releaseInFlight);
  if (!cb) return;
  try {
    if (cb.error) cb.error(reason);
    else cb.done({ error: reason });
  } catch { /* panel callback must not break teardown */ }
}
// Persistent approval UI callback — survives across requests so that
// tool-approval-needed events are never lost to per-request callback races
// (slash commands / compact / paper paths don't register per-request approval).
let approvalUiCallback: ApprovalCallback | null = null;

export function setApprovalUiCallback(cb: ApprovalCallback): void {
  approvalUiCallback = cb;
}

// Surfaced only while the side panel has not registered an approval handler —
// i.e. when the turn was started from the VS Code agent window, where there is
// no webview to render an approval card. Consulted after approvalUiCallback, so
// an open panel never gets a duplicate modal.
let fallbackApprovalUiCallback: ApprovalCallback | null = null;

export function setFallbackApprovalUiCallback(cb: ApprovalCallback | null): void {
  fallbackApprovalUiCallback = cb;
}

// The panel's webview handler is registered once the view is first resolved and
// stays registered after the user switches away from the Trinno tab. A probe
// lets the dispatcher prefer the fallback while the panel is not on screen, so
// an agent-window turn never waits on an approval card nobody can see.
let approvalUiVisible: (() => boolean) | null = null;

export function setApprovalUiVisibilityProbe(probe: () => boolean): void {
  approvalUiVisible = probe;
}

function activeApprovalCallback(): ApprovalCallback | null {
  const panelVisible = approvalUiCallback !== null && (approvalUiVisible?.() ?? true);
  if (panelVisible) return approvalUiCallback;
  return fallbackApprovalUiCallback ?? approvalUiCallback;
}
const insertStack: InsertedCell[] = [];

const SENSITIVE_ENV_PATTERNS = [
  /^AWS_/,
  /^AZURE_/,
  /^GOOGLE_/i,
  /^GCLOUD_/i,
  /^GITHUB_/i,
  /^GIT_/i,
  /^GH_/i,
  /^NPM_TOKEN/i,
  /^NPM_SECRET/i,
  /^NODE_PRE_GYP/i,
  /^NUGET_/i,
  /^TWILIO_/i,
  /^SLACK_/i,
  /^DIGITALOCEAN_/i,
  /^DO_/i,
  /^DBUS_/i,
  /^DISPLAY/i,
  /^LANG/i,
  /^LC_/i,
  /^TERM/i,
  /^XDG_/i,
  /^GIO_/i,
  /^GTK_/i,
  /^GNOME_/i,
  /^KDE_/i,
];

function sanitizeEnv(): NodeJS.ProcessEnv {
  const safe: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (SENSITIVE_ENV_PATTERNS.some(pattern => pattern.test(key))) continue;
    safe[key] = value;
  }
  safe.NODE_NO_WARNINGS = '1';
  return safe;
}

// Track all spawned worker PIDs so cleanup is reliable regardless of argv
const spawnedWorkerPids = new Set<number>();

function spawnWorker(): childProcess.ChildProcess {
  const workerPath = process.env.TRINNO_WORKER_PATH
    || nodePath.resolve(__dirname, '..', '..', 'dist', 'bos', 'worker.js');
  log.info({
    executable: process.execPath,
    workerPath,
    platform: process.platform,
    arch: process.arch,
  }, 'spawning bos worker');
  const proc = childProcess.spawn(process.execPath, [workerPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: sanitizeEnv(),
  });
  if (proc.pid !== undefined) {
    log.info({ pid: proc.pid }, 'bos worker process spawned');
    spawnedWorkerPids.add(proc.pid);
    proc.on('exit', () => spawnedWorkerPids.delete(proc.pid!));
    proc.on('error', () => spawnedWorkerPids.delete(proc.pid!));
  }
  return proc;
}

export function killOrphanedWorkers(): void {
  for (const pid of spawnedWorkerPids) {
    try { process.kill(pid, 'SIGTERM'); } catch { /* already dead */ }
  }
  spawnedWorkerPids.clear();
}

// One spawn in flight at a time. Boot fires several worker commands in the same
// tick (agent init + MCP/LSP/todo status) and every one of them used to enter
// the spawn path: each killed the worker the previous call had just started and
// then attached its own stdout handler to whichever worker was current when its
// readiness await resolved. One worker event then reached the panel once per
// handler (four "Context injected" tips, four approval cards for one request).
let ensureWorkerInFlight: Promise<void> | null = null;

async function ensureWorker(): Promise<void> {
  if (ensureWorkerInFlight) {
    await ensureWorkerInFlight;
    return;
  }
  const run = spawnOrReuseWorker();
  ensureWorkerInFlight = run;
  try {
    await run;
  } finally {
    if (ensureWorkerInFlight === run) {
      ensureWorkerInFlight = null;
    }
  }
}

async function spawnOrReuseWorker(): Promise<void> {
  if (workerProcess && workerReady) {
    // Process may have exited without us noticing (no exit listener on old process).
    // Check if it's still alive; if not, fall through to respawn.
    if (workerProcess.exitCode === null && workerProcess.signalCode === null && !workerProcess.killed) {
      return;
    }
    log.warn({ exitCode: workerProcess.exitCode, signalCode: workerProcess.signalCode, killed: workerProcess.killed }, 'bos worker dead but workerReady true — respawning');
    workerProcess = null;
    workerReady = false;
  }

  killOrphanedWorkers();

  if (workerProcess) {
    try { workerProcess.kill(); } catch { /* ignore */ }
    workerProcess = null;
    workerReady = false;
  }

  const proc = spawnWorker();
  workerProcess = proc;

  // Detect worker exit so subsequent calls can respawn a healthy worker.
  // Without this, a crashed/exited worker leaves workerReady=true and the
  // message pipeline silently hangs (e.g. /compact after an unhandled error).
  proc.on('exit', (code, signal) => {
    log.warn({ code, signal, pid: proc.pid }, 'bos worker exited');
    if (persistentHandlerProc === proc) {
      if (workerMessageHandler) proc.stdout?.removeListener('data', workerMessageHandler);
      workerMessageHandler = null;
      persistentHandlerProc = null;
    }
    if (workerProcess === proc) {
      workerReady = false;
      failInFlightRequest(proc, 'AI worker exited unexpectedly');
      workerProcess = null;
    }
  });
  proc.on('error', (err) => {
    log.warn({ err }, 'bos worker spawn error');
    if (workerProcess === proc) {
      workerReady = false;
      failInFlightRequest(proc, 'AI worker failed to start');
      workerProcess = null;
    }
  });

  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => {
      // Worker started but may have sent ready before we listened
      log.warn({ pid: proc.pid }, 'bos worker produced no startup output within 5 seconds');
      workerReady = true;
      resolve();
    }, 5000);
    proc.stdout?.once('data', (chunk: Buffer) => {
      clearTimeout(timeout);
      const text = chunk.toString();
      const receivedReady = text.includes('"type":"ready"');
      log.info({ pid: proc.pid, firstStdoutBytes: chunk.length, receivedReady }, 'bos worker startup output received');
      if (receivedReady) {
        workerReady = true;
        resolve();
      } else {
        // First data wasn't the ready signal — still mark ready (race with worker)
        log.warn({ pid: proc.pid }, 'bos worker first output did not contain ready signal');
        workerReady = true;
        resolve();
      }
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      log.warn({ stderr: chunk.toString() }, 'bos worker stderr');
    });
    proc.on('error', () => {
      clearTimeout(timeout);
      resolve();
    });
  });

  // Attach the general (persistent) handler exactly once per worker process so
  // respawned workers get mcp-status / lsp-status / todo-update events without
  // a second attachment duplicating every one of them.
  if (workerProcess && persistentHandlerProc !== workerProcess) {
    let messageBuffer = '';
    workerMessageHandler = (chunk: Buffer) => {
      messageBuffer += chunk.toString();
      const lines = messageBuffer.split('\n');
      messageBuffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          // Defer status events to next tick so they don't block
          // the sendMessage handleData from processing token/done in the same chunk.
          if (msg.type === 'mcp-status') {
            const servers = msg.servers || [];
            setImmediate(() => agentEvents.emit(AgentEvent.McpStatus, servers));
          }
          if (msg.type === 'lsp-status') {
            setImmediate(() => agentEvents.emit(AgentEvent.LspStatus, msg));
          }
          if (msg.type === 'todo-update') {
            const todos = msg.todos || [];
            setImmediate(() => agentEvents.emit(AgentEvent.TodoUpdate, todos));
          }
          if (msg.type === 'goal-progress') {
            setImmediate(() => agentEvents.emit(AgentEvent.GoalProgress, msg));
          }
          if (msg.type === 'subagent-status') {
            const subagents = msg.subagents || [];
            setImmediate(() => agentEvents.emit(AgentEvent.SubagentStatus, subagents));
          }
          if (msg.type === 'auto-context') {
            setImmediate(() => agentEvents.emit(AgentEvent.AutoContext, msg));
          }
          if (msg.type === 'bg-exit') {
            setImmediate(() => agentEvents.emit('bg-exit', msg));
          }
          if (msg.type === 'bg-start') {
            setImmediate(() => agentEvents.emit('bg-start', msg));
          }
          if (msg.type === 'tool-approval-needed') {
            const cb = activeApprovalCallback();
            if (cb) {
              setImmediate(() => cb(msg.id, msg.toolName, msg.args, msg.metadata, msg.bashIntent));
            } else {
              log.warn({ id: msg.id, toolName: msg.toolName }, 'tool-approval-needed but no approval UI callback registered');
            }
          }
        } catch { /* ignore non-JSON */ }
      }
    };
    persistentHandlerProc = workerProcess;
    workerProcess.stdout?.on('data', workerMessageHandler);
  }
}

export async function sendMessage(
  messageId: string,
  text: string,
  onToken: TokenCallback,
  onDone: DoneCallback,
  onError: (err: string) => void,
  onApproval?: ApprovalCallback,
  onRateLimited?: RateLimitedCallback,
  systemSummary?: string,
  sessionId?: string,
  brainOsSession?: string,
  skillContent?: string,
  modelConfig?: { model?: string; baseUrl?: string; apiKey?: string; apiMode?: string; reasoningEffort?: string },
  images?: ChatImage[],
  workspaceRoot?: string
): Promise<void> {
  const chatImages = normalizeChatImages(images);
  log.info({ messageId, textLength: text.length, imageCount: chatImages.length, sessionId }, 'sendMessage called');
  const release = await acquireDispatch();
  const settle = makeSettle(release);
  try {
  currentCallbacks = { token: onToken, done: onDone, error: onError, approval: onApproval, messageId };

  await ensureWorker();
  log.debug({ workerReady }, 'ensureWorker done');

  if (!workerProcess || !workerReady) {
    log.warn('worker not available');
    onToken({ type: 'token', role: 'assistant', tokenType: 'Text', text: 'AI worker not available. Please ensure tsx is installed.' });
    settle();
    onDone();
    return;
  }

  const config = getChatConfig();

  const effectiveModel = modelConfig?.model ?? config.global_model?.model ?? '';
  const effectiveBaseUrl = modelConfig?.baseUrl ?? config.global_model?.base_url ?? '';
  const effectiveApiKey = modelConfig?.apiKey ?? config.global_model?.api_key ?? '';
  const effectiveApiMode = modelConfig?.apiMode ?? config.global_model?.api_mode ?? '';
  const effectiveReasoningEffort = modelConfig?.reasoningEffort ?? config.global_model?.reasoning_effort ?? '';
  log.warn({ config: { model: effectiveModel, baseUrl: effectiveBaseUrl, apiKey: effectiveApiKey ? '[redacted]' : '', apiMode: effectiveApiMode, reasoningEffort: effectiveReasoningEffort, hasModelConfig: !!modelConfig } }, 'model used for request');
  const payload = {
    type: 'chat',
    messageId,
    text,
    // Inline base64 pastes; absent for text-only turns so the JSON is unchanged.
    ...(chatImages.length ? { images: chatImages } : {}),
    workspaceRoot: workspaceRoot || process.cwd(),
    // Extension-side half of automatic context injection (editor, selection,
    // open tabs, notebook cells). Returns null when [context] auto_inject = false.
    context: buildExtensionContext(),
    persona: {
      name: config.persona?.name ?? 'Research Assistant',
      prompt: config.persona?.prompt ?? '',
    },
    systemSummary: systemSummary || undefined,
    apiKey: effectiveApiKey || undefined,
    sessionId: sessionId || undefined,
    brainOsSession: brainOsSession || undefined,
    skillContent: skillContent || undefined,
    model: effectiveModel,
    baseUrl: effectiveBaseUrl,
    apiMode: effectiveApiMode || undefined,
    reasoningEffort: effectiveReasoningEffort || undefined,
    toolPermissions: config.tools?.permissions ?? DEFAULT_TOOL_PERMISSIONS,
    mcpServers: config.mcp?.servers ?? [],
    sandboxEnabled: config.sandbox?.enabled ?? true,
    // `[agent]` run-shape limits; absent keys keep the worker's defaults.
    agentOptions: getAgentRunOptions(config),
  };

  let dataBuffer = '';
  const drainRemainingLines = (buffer: string): void => {
    const lines = buffer.split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.type === 'token') {
          onToken(buildTokenMsg(msg));
        }
      } catch { /* ignore non-JSON */ }
    }
  };
  const handleData = (chunk: Buffer) => {
    dataBuffer += chunk.toString();
    const lines = dataBuffer.split('\n');
    dataBuffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        switch (msg.type) {
          case 'token':
            // A superseded generation can still flush a few tokens while it
            // unwinds; never merge them into the turn that replaced it.
            if (msg.messageId && msg.messageId !== payload.messageId) break;
            onToken(buildTokenMsg(msg));
            break;
          case 'done':
            if (msg.messageId && msg.messageId !== payload.messageId) break;
            drainRemainingLines(dataBuffer);
            dataBuffer = '';
            log.trace({ traceId: payload.messageId }, '[TRACE] agent←worker: stream complete');
            cleanup();
            settle();
            onDone(msg);
            break;
          case 'error':
            if (msg.messageId && msg.messageId !== payload.messageId) break;
            log.warn({ error: msg.error }, 'handleData got error');
            cleanup();
            settle();
            onError(msg.error);
            break;
          case 'rate-limited':
            if (currentCallbacks?.done) {
              const doneCb = currentCallbacks.done;
              cleanup();
              settle();
              doneCb({ rateLimited: true, retryAfter: msg.retryAfter, error: msg.error });
            } else {
              cleanup();
              settle();
            }
            break;
          case 'insert-cell':
            insertCellAt(msg.content, msg.cellType, msg.position ?? 'cursor').then(result => {
              if (result) {
                insertStack.push({ ...result, timestamp: Date.now() });
              }
            }).catch(() => { });
            break;
          case 'tool-approval-needed':
            // Handled persistently by workerMessageHandler — do NOT also
            // deliver via currentCallbacks or the webview renders two cards.
            break;
        }
      } catch { /* ignore non-JSON */ }
    }
  };

  const cleanup = () => {
    if (workerProcess?.stdout && activeDataHandler === handleData) {
      workerProcess.stdout.removeListener('data', handleData);
      activeDataHandler = null;
    }
    currentCallbacks = null;
  };

  if (activeDataHandler) {
    workerProcess.stdout?.removeListener('data', activeDataHandler);
  }
  activeDataHandler = handleData;
  workerProcess.stdout?.on('data', handleData);
  log.trace({ traceId: payload.messageId, textLength: payload.text?.length, sessionId: payload.sessionId }, '[TRACE] agent→worker: forwarding chat message');
  workerProcess.stdin?.write(JSON.stringify(payload) + '\n');
  log.trace('[TRACE] agent→worker: stdin.write completed');
  } catch (err) {
    settle();
    throw err;
  }
}

export function cancelGeneration(messageId?: string): void {
  // A cancel that names a turn which is no longer the registered in-flight one
  // is stale (e.g. a message was just sent while a stop click from the previous
  // turn was still in flight). Tearing down here would remove the CURRENT
  // turn's data handler, so its tokens and done event would be dropped and the
  // panel would wait forever. A stale cancel is therefore ignored in full —
  // including the dispatch release, which belongs to the newer turn.
  if (isStaleCancel(messageId, currentCallbacks?.messageId ?? null)) {
    log.warn({ messageId, currentMessageId: currentCallbacks?.messageId ?? null }, '[CANCEL] ignoring stale cancel for a superseded turn');
    return;
  }
  if (workerProcess?.stdin) {
    // Name the generation this cancel is meant to stop so the worker can drop
    // it when the turn has already been superseded.
    const msg: { type: 'cancel'; messageId?: string } = { type: 'cancel' };
    if (messageId) msg.messageId = messageId;
    workerProcess.stdin.write(JSON.stringify(msg) + '\n');
  }
  if (workerProcess?.stdout && activeDataHandler) {
    workerProcess.stdout.removeListener('data', activeDataHandler);
    activeDataHandler = null;
  }
  // NOTE: panel.ts calls finalizeCurrentMessage + processQueue explicitly
  // after cancelGeneration. Do NOT call currentCallbacks.done() here — it
  // would trigger onDone → processQueue → auto-drain before the panel has
  // a chance to handle in-flight removal and status updates.
  currentCallbacks = null;
  // Free the single-flight dispatch slot; otherwise every queued sender
  // would wait forever for a 'done' that cancel suppressed.
  if (releaseInFlight) releaseDispatch(releaseInFlight);
}

export function cancelTool(toolName: string, toolId?: string): void {
  log.debug({ toolName, toolId, hasStdin: !!workerProcess?.stdin }, '[TOOL-STATUS] panel→worker cancelTool');
  if (workerProcess?.stdin) {
    workerProcess.stdin.write(JSON.stringify({ type: 'cancelTool', toolName, toolId }) + '\n');
  }
}

export function sendToolApproval(id: string, approved: boolean, remember?: boolean): void {
  if (workerProcess?.stdin) {
    workerProcess.stdin.write(JSON.stringify({ type: 'tool-approval', id, approved, remember }) + '\n');
  }
}

export function sendClearSession(sessionId: string): void {
  if (workerProcess?.stdin) {
    workerProcess.stdin.write(JSON.stringify({ type: 'clear-session', sessionId }) + '\n');
  }
}

export function sendCompactResult(sessionId: string, summary: string): void {
  if (workerProcess?.stdin) {
    workerProcess.stdin.write(JSON.stringify({ type: 'compact-result', sessionId, summary }) + '\n');
  }
}

export function sendRecoverSession(sessionId: string, messages: { role: string; content: string }[]): void {
  if (workerProcess?.stdin) {
    workerProcess.stdin.write(JSON.stringify({ type: 'recover-session', sessionId, messages }) + '\n');
  }
}

export async function sendSetWorkspaceRoot(workspaceRoot: string): Promise<void> {
  if (!workspaceRoot) return;
  await ensureWorker();
  const stdin = workerProcess?.stdin;
  if (!stdin) return;
  // Dedicated message type: reusing 'chat' with a blank prompt corrupted the
  // single in-flight stdio protocol (its stdout listener consumed another
  // request's done) and burned a wasted LLM round. The worker sets the root
  // without emitting a stream, and enqueue ordering keeps it ahead of the
  // request that follows.
  stdin.write(JSON.stringify({ type: 'set-workspace', workspaceRoot }) + '\n');
}
export async function undoLastAiInsert(): Promise<boolean> {
  const last = insertStack.pop();
  if (!last) return false;
  return undoLastInsert(last.notebookUri, last.cellIndex);
}

export function getWelcomeContext(): { context: ReturnType<typeof extractNotebookContext>; personaName: string } {
  return {
    context: extractNotebookContext(),
    personaName: getChatConfig().persona?.name ?? 'Research Assistant',
  };
}

export async function initializeAgent(
  workspaceRoot?: string
): Promise<void> {
  await ensureWorker();
  const config = getChatConfig();
  log.debug({ workspaceRoot }, 'sending init message to worker');
  if (workerProcess?.stdin) {
    workerProcess.stdin.write(JSON.stringify({
      type: 'init',
      workspaceRoot,
      apiKey: config.global_model?.api_key ?? undefined,
      toolPermissions: config.tools?.permissions ?? DEFAULT_TOOL_PERMISSIONS,
      sandboxEnabled: config.sandbox?.enabled ?? true,
    }) + '\n');
  }
}

export function disposeAgent(): void {
  // Kill all tracked workers (current + any orphaned PIDs).
  // Safe: only kills PIDs we explicitly spawned, not other VS Code instances.
  killOrphanedWorkers();

  if (workerProcess) {
    try { workerProcess.kill(); } catch { /* ignore */ }
    workerProcess = null;
    workerReady = false;
  }

  insertStack.length = 0;
  currentCallbacks = null;
  activeDataHandler = null;
  workerMessageHandler = null;
  persistentHandlerProc = null;
  if (releaseInFlight) releaseDispatch(releaseInFlight);
}

export interface CompactMessage {
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
}

export async function sendCompactRequest(
  messages: CompactMessage[],
  systemSummary: string | undefined,
  onToken: TokenCallback,
  onDone: DoneCallback,
  onError: (err: string) => void,
  modelConfig?: { model?: string; baseUrl?: string; apiKey?: string; apiMode?: string; reasoningEffort?: string }
): Promise<void> {
  log.info({ messageCount: messages.length }, 'sendCompactRequest called');
  const release = await acquireDispatch();
  const settle = makeSettle(release);
  try {
  currentCallbacks = { token: onToken, done: onDone, error: onError, approval: undefined };

  await ensureWorker();

  if (!workerProcess || !workerReady) {
    log.warn('worker not available for compact');
    onToken({ type: 'token', role: 'assistant', tokenType: 'Text', text: 'AI worker not available.' });
    settle();
    onDone();
    return;
  }

  const config = getChatConfig();

  const effectiveModel = modelConfig?.model ?? config.global_model?.model ?? '';
  const effectiveBaseUrl = modelConfig?.baseUrl ?? config.global_model?.base_url ?? '';
  const effectiveApiKey = modelConfig?.apiKey ?? config.global_model?.api_key ?? '';
  const effectiveApiMode = modelConfig?.apiMode ?? config.global_model?.api_mode ?? '';
  const effectiveReasoningEffort = modelConfig?.reasoningEffort ?? config.global_model?.reasoning_effort ?? '';

  const payload = {
    type: 'compact',
    messages,
    systemSummary: systemSummary || undefined,
    persona: {
      name: config.persona?.name ?? 'Research Assistant',
      prompt: config.persona?.prompt ?? '',
    },
    apiKey: effectiveApiKey || undefined,
    model: effectiveModel,
    baseUrl: effectiveBaseUrl,
    apiMode: effectiveApiMode || undefined,
    reasoningEffort: effectiveReasoningEffort || undefined,
  };

  let compactBuffer = '';
  const drainRemainingLines = (buffer: string): void => {
    const lines = buffer.split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.type === 'token') {
          onToken(buildTokenMsg(msg));
        }
      } catch { /* ignore non-JSON */ }
    }
  };
  const handleData = (chunk: Buffer) => {
    compactBuffer += chunk.toString();
    const lines = compactBuffer.split('\n');
    compactBuffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        switch (msg.type) {
          case 'token':
            onToken(buildTokenMsg(msg));
            break;
          case 'done':
            // Compact's own done carries compacted:true; a done with a
            // messageId but no compacted flag is a foreign stream's terminal
            // event (e.g. a workspace-root chat) — ignore it.
            if (msg.compacted !== true && msg.messageId) break;
            drainRemainingLines(compactBuffer);
            compactBuffer = '';
            cleanup();
            settle();
            onDone(msg);
            break;
          case 'rate-limited':
            cleanup();
            settle();
            onError(msg.error || 'Rate limited');
            break;
          case 'error':
            cleanup();
            settle();
            onError(msg.error);
            break;
        }
      } catch { /* ignore non-JSON */ }
    }
  };

  const cleanup = () => {
    if (workerProcess?.stdout && activeDataHandler === handleData) {
      workerProcess.stdout.removeListener('data', handleData);
      activeDataHandler = null;
    }
    currentCallbacks = null;
  };

  if (activeDataHandler) {
    workerProcess.stdout?.removeListener('data', activeDataHandler);
  }
  activeDataHandler = handleData;
  workerProcess.stdout?.on('data', handleData);
  workerProcess.stdin?.write(JSON.stringify(payload) + '\n');
  } catch (err) {
    settle();
    throw err;
  }
}

export async function sendSlashRequest(
  messageId: string,
  text: string,
  onToken: TokenCallback,
  onDone: DoneCallback,
  onError: (err: string) => void,
  modelConfig?: { model?: string; baseUrl?: string; apiKey?: string; apiMode?: string; reasoningEffort?: string },
  workspaceRoot?: string
): Promise<void> {
  log.info({ text }, 'sendSlashRequest called');
  const release = await acquireDispatch();
  const settle = makeSettle(release);
  try {
  currentCallbacks = { token: onToken, done: onDone, error: onError, approval: undefined, messageId };

  await ensureWorker();

  if (!workerProcess || !workerReady) {
    onToken({ type: 'token', role: 'assistant', tokenType: 'Text', text: 'AI worker not available.' });
    settle();
    onDone();
    return;
  }

  const config = getChatConfig();

  const effectiveModel = modelConfig?.model ?? config.global_model?.model ?? '';
  const effectiveBaseUrl = modelConfig?.baseUrl ?? config.global_model?.base_url ?? '';
  const effectiveApiKey = modelConfig?.apiKey ?? config.global_model?.api_key ?? '';
  const effectiveApiMode = modelConfig?.apiMode ?? config.global_model?.api_mode ?? '';
  const effectiveReasoningEffort = modelConfig?.reasoningEffort ?? config.global_model?.reasoning_effort ?? '';

  const payload = {
    type: 'slash',
    messageId,
    text,
    workspaceRoot: workspaceRoot || process.cwd(),
    apiKey: effectiveApiKey || undefined,
    model: effectiveModel,
    baseUrl: effectiveBaseUrl,
    apiMode: effectiveApiMode || undefined,
    reasoningEffort: effectiveReasoningEffort || undefined,
  };

  let slashBuffer = '';
  const handleData = (chunk: Buffer) => {
    slashBuffer += chunk.toString();
    const lines = slashBuffer.split('\n');
    slashBuffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        switch (msg.type) {
          case 'token':
            onToken(buildTokenMsg(msg));
            break;
          case 'done':
            if (msg.messageId && msg.messageId !== payload.messageId) break;
            cleanup();
            settle();
            onDone(msg);
            break;
          case 'rate-limited':
            cleanup();
            settle();
            onError(msg.error || 'Rate limited');
            break;
          case 'error':
            if (msg.messageId && msg.messageId !== payload.messageId) break;
            cleanup();
            settle();
            onError(msg.error);
            break;
        }
      } catch { /* ignore non-JSON */ }
    }
  };

  const cleanup = (): void => {
    if (workerProcess?.stdout && activeDataHandler === handleData) {
      workerProcess.stdout.removeListener('data', handleData);
      activeDataHandler = null;
    }
    currentCallbacks = null;
  };

  if (activeDataHandler) {
    workerProcess.stdout?.removeListener('data', activeDataHandler);
  }
  activeDataHandler = handleData;
  workerProcess.stdout?.on('data', handleData);
  workerProcess.stdin?.write(JSON.stringify(payload) + '\n');
  } catch (err) {
    settle();
    throw err;
  }
}

export async function sendPaperRequest(
  prompt: string,
  onToken: TokenCallback,
  onDone: DoneCallback,
  onError: (err: string) => void,
  modelConfig?: { model?: string; baseUrl?: string; apiKey?: string; apiMode?: string; reasoningEffort?: string }
): Promise<void> {
  const release = await acquireDispatch();
  const settle = makeSettle(release);
  try {
  currentCallbacks = { token: onToken, done: onDone, error: onError, approval: undefined };

  await ensureWorker();

  if (!workerProcess || !workerReady) {
    onToken({ type: 'token', role: 'assistant', tokenType: 'Text', text: 'AI worker not available.' });
    settle();
    onDone();
    return;
  }

  const config = getChatConfig();

  const effectiveModel = modelConfig?.model ?? config.global_model?.model ?? '';
  const effectiveBaseUrl = modelConfig?.baseUrl ?? config.global_model?.base_url ?? '';
  const effectiveApiKey = modelConfig?.apiKey ?? config.global_model?.api_key ?? '';
  const effectiveApiMode = modelConfig?.apiMode ?? config.global_model?.api_mode ?? '';
  const effectiveReasoningEffort = modelConfig?.reasoningEffort ?? config.global_model?.reasoning_effort ?? '';

  const payload = {
    type: 'paper',
    prompt,
    persona: {
      name: config.persona?.name ?? 'Research Assistant',
      prompt: config.persona?.prompt ?? '',
    },
    apiKey: effectiveApiKey || undefined,
    model: effectiveModel,
    baseUrl: effectiveBaseUrl,
    apiMode: effectiveApiMode || undefined,
    reasoningEffort: effectiveReasoningEffort || undefined,
  };

  let paperBuffer = '';
  let writeFileCmd: { filePath?: string; content?: string; resolved?: boolean } = {};
  const drainPaperLines = (buffer: string): void => {
    const lines = buffer.split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.type === 'token') {
          onToken(buildTokenMsg(msg));
        }
      } catch { /* ignore non-JSON */ }
    }
  };
  const handleData = (chunk: Buffer) => {
    paperBuffer += chunk.toString();
    const lines = paperBuffer.split('\n');
    paperBuffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        switch (msg.type) {
          case 'token':
            if (msg.tokenType === 'ToolCall' && msg.name === 'write_file' && msg.args?.filePath) {
              writeFileCmd = { filePath: String(msg.args.filePath), resolved: false };
            }
            if (msg.tokenType === 'ToolResult' && msg.toolId && !writeFileCmd.resolved) {
              const prev = writeFileCmd;
              if (!prev.filePath) {
                try {
                  const parsed = JSON.parse(typeof msg.result === 'string' ? msg.result : msg.text || '{}');
                  if (parsed && typeof parsed.filePath === 'string') {
                    writeFileCmd = { filePath: parsed.filePath, content: parsed.content ?? parsed.text ?? '', resolved: true };
                  }
                } catch { /* not structured */ }
              }
            }
            onToken(buildTokenMsg(msg));
            break;
          case 'done':
            drainPaperLines(paperBuffer);
            paperBuffer = '';
            cleanup();
            settle();
            onDone({ ...msg, writeFilePath: writeFileCmd.filePath, writeFileContent: writeFileCmd.content });
            break;
          case 'rate-limited':
            cleanup();
            settle();
            onError(msg.error || 'Rate limited');
            break;
          case 'error':
            cleanup();
            settle();
            onError(msg.error);
            break;
        }
      } catch { /* ignore non-JSON */ }
    }
  };

  const cleanup = () => {
    if (workerProcess?.stdout && activeDataHandler === handleData) {
      workerProcess.stdout.removeListener('data', handleData);
      activeDataHandler = null;
    }
    currentCallbacks = null;
  };

  if (activeDataHandler) {
    workerProcess.stdout?.removeListener('data', activeDataHandler);
  }
  activeDataHandler = handleData;
  workerProcess.stdout?.on('data', handleData);
  workerProcess.stdin?.write(JSON.stringify(payload) + '\n');
  } catch (err) {
    settle();
    throw err;
  }
}

export async function requestMcpStatus(): Promise<void> {
  await ensureWorker();
  if (workerProcess?.stdin) {
    workerProcess.stdin.write(JSON.stringify({ type: 'mcp-status-request' }) + '\n');
  }
}

export async function requestLspStatus(): Promise<void> {
  await ensureWorker();
  if (workerProcess?.stdin) {
    workerProcess.stdin.write(JSON.stringify({ type: 'lsp-status-request' }) + '\n');
  }
}

let _lastWsRoot = '';

export function setLastWorkspaceRoot(root: string): void {
  _lastWsRoot = root;
}

export async function requestTodoStatus(): Promise<void> {
  await ensureWorker();
  if (workerProcess?.stdin) {
    workerProcess.stdin.write(JSON.stringify({ type: 'todo-status-request', workspaceRoot: _lastWsRoot || undefined }) + '\n');
  }
}

