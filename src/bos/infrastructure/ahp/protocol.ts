/**
 * AHP (Agent Host Protocol) wire types used by Trinno's agent host.
 *
 * Only the subset Trinno speaks is modelled: JSON-RPC 2.0 framing, the
 * root/session/chat channels it publishes, and the actions it dispatches.
 * Field names, methods and error codes are copied from the published
 * `@nery-ai/ahp` type declarations, because VS Code's Agents window validates
 * every message against that same schema — a renamed field is silently
 * dropped by the client's reducer.
 *
 * No `vscode` import: the store, host and tests run outside the extension host.
 */

/** Root channel URI, whose state advertises the available agents. */
export const ROOT_CHANNEL = 'ahp-root://';

/** A session channel looks like `ahp-session:/<sessionId>`. */
export const SESSION_SCHEME = 'ahp-session:/';

/** A chat channel looks like `ahp-chat:/<sessionId>/<chatId>`. */
export const CHAT_SCHEME = 'ahp-chat:/';

/** Protocol version Trinno implements. */
export const PROTOCOL_VERSION = '1.0.0';

/** Versions we can speak, most preferred first. */
export const SUPPORTED_PROTOCOL_VERSIONS = [PROTOCOL_VERSION, '0.9.0'] as const;

/** JSON-RPC 2.0 error codes. */
export const JsonRpcErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
} as const;

/** AHP-specific error codes layered on top of JSON-RPC. */
export const AhpErrorCode = {
  SessionNotFound: -32001,
  ProviderNotFound: -32002,
  SessionAlreadyExists: -32003,
  TurnInProgress: -32004,
  UnsupportedProtocolVersion: -32005,
  NotificationNotSupported: -32006,
  AuthRequired: -32007,
  NotFound: -32008,
  PermissionDenied: -32009,
  AlreadyExists: -32010,
  Conflict: -32011,
} as const;

/** An error the host reports to the client with a specific code. */
export class ProtocolError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'ProtocolError';
  }
}

export type JsonPrimitive = string | number | boolean | null;

// ─── JSON-RPC framing ──────────────────────────────────────────────────────

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export type JsonRpcMessage =
  | JsonRpcRequest
  | JsonRpcNotification
  | { jsonrpc: '2.0'; id: string | number; result: unknown }
  | { jsonrpc: '2.0'; id: string | number; error: JsonRpcErrorObject };

export function isJsonRpcRequest(msg: unknown): msg is JsonRpcRequest {
  if (!msg || typeof msg !== 'object') return false;
  const m = msg as Record<string, unknown>;
  return m['jsonrpc'] === '2.0' && m['id'] !== undefined && typeof m['method'] === 'string';
}

export function isJsonRpcNotification(msg: unknown): msg is JsonRpcNotification {
  if (!msg || typeof msg !== 'object') return false;
  const m = msg as Record<string, unknown>;
  return m['jsonrpc'] === '2.0' && m['id'] === undefined && typeof m['method'] === 'string';
}

export function jsonRpcResult(id: string | number, result: unknown): JsonRpcMessage {
  return { jsonrpc: '2.0', id, result: result ?? null };
}

export function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcMessage {
  const error: JsonRpcErrorObject = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id: id === null ? 0 : id, error };
}

export function notification(method: string, params: Record<string, unknown>): JsonRpcNotification {
  return { jsonrpc: '2.0', method, params };
}

// ─── Version negotiation ───────────────────────────────────────────────────

function parseVersion(raw: string): number[] | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  if (!m) return undefined;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Pick the newest version both sides speak.
 *
 * The client offers its supported list; we answer with the highest entry we
 * also implement. A client that sends no list is assumed to speak ours.
 */
export function negotiateProtocolVersion(offered: unknown): string {
  if (!Array.isArray(offered) || offered.length === 0) return PROTOCOL_VERSION;
  const ours: string[] = [...SUPPORTED_PROTOCOL_VERSIONS];
  let best: string | undefined;
  for (const raw of offered) {
    if (typeof raw !== 'string') continue;
    const candidate = ours.find((v) => compareVersions(v, raw) === 0);
    if (!candidate) continue;
    if (!best || compareVersions(candidate, best) > 0) best = candidate;
  }
  if (!best) {
    throw new ProtocolError(
      AhpErrorCode.UnsupportedProtocolVersion,
      `No supported protocol version in common. Host supports ${ours.join(', ')}.`,
      { supportedVersions: ours },
    );
  }
  return best;
}

// ─── Channels ──────────────────────────────────────────────────────────────

export type ChannelKind = 'root' | 'session' | 'chat';

export function channelKind(uri: string): ChannelKind | undefined {
  if (uri === ROOT_CHANNEL) return 'root';
  if (uri.startsWith(SESSION_SCHEME)) return 'session';
  if (uri.startsWith(CHAT_SCHEME)) return 'chat';
  return undefined;
}

export function sessionChannel(sessionId: string): string {
  return SESSION_SCHEME + sessionId;
}

export function chatChannel(chatId: string): string {
  return CHAT_SCHEME + chatId;
}

/** `ahp-session:/abc` -> `abc` */
export function sessionIdOf(uri: string): string | undefined {
  if (!uri.startsWith(SESSION_SCHEME)) return undefined;
  return uri.slice(SESSION_SCHEME.length).replace(/^\/+/, '') || undefined;
}

/**
 * `ahp-chat:/c1` -> `c1`.
 *
 * Chat URIs carry a single id, not a `session/chat` pair: the owning session is
 * recorded in that session's `chats` catalog, so the host keeps the mapping.
 */
export function chatIdOf(uri: string): string | undefined {
  if (!uri.startsWith(CHAT_SCHEME)) return undefined;
  const rest = uri.slice(CHAT_SCHEME.length).replace(/^\/+/, '');
  if (rest.length === 0) return undefined;
  return rest.split('/')[0];
}

/** `file:///a/b` -> `/a/b` (host filesystem path where that is well-defined). */
export function fileUriToPath(uri: string): string | undefined {
  if (!uri.startsWith('file://')) return undefined;
  const raw = uri.slice('file://'.length);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

// ─── Status bits ───────────────────────────────────────────────────────────

/** `SessionStatus` flags shared by session and chat state. */
export const StatusBit = {
  Idle: 1,
  Error: 2,
  InProgress: 8,
  InputNeeded: 24,
  IsRead: 32,
  IsArchived: 64,
} as const;

// ─── Root state ────────────────────────────────────────────────────────────

export interface SessionModelInfo {
  id: string;
  provider: string;
  name: string;
  maxContextWindow?: number;
  maxOutputTokens?: number;
  supportsVision?: boolean;
  vendor?: string;
  _meta?: Record<string, unknown>;
}

export interface AgentInfo {
  provider: string;
  displayName: string;
  description: string;
  models: SessionModelInfo[];
  _meta?: Record<string, unknown>;
}

export interface RootState {
  agents: AgentInfo[];
  activeSessions?: number;
  _meta?: Record<string, unknown>;
}

// ─── Session state ─────────────────────────────────────────────────────────

export interface SessionChatSummary {
  resource: string;
  title: string;
  status?: number;
  provider?: string;
  modifiedAt?: string;
}

export interface SessionActiveClient {
  clientId: string;
  displayName?: string;
  tools: { name: string; title?: string; description?: string }[];
}

export interface SessionSummary {
  resource: string;
  provider: string;
  title: string;
  status: number;
  createdAt: string;
  modifiedAt: string;
  chats?: SessionChatSummary[];
  defaultChat?: string;
}

export interface SessionState {
  provider: string;
  title: string;
  status: number;
  lifecycle: 'creating' | 'ready' | 'failed';
  workingDirectories?: string[];
  activeClients: SessionActiveClient[];
  chats: SessionChatSummary[];
  defaultChat?: string;
  activity?: string;
  creationError?: { errorType: string; message: string };
}

// ─── Chat state ────────────────────────────────────────────────────────────

export interface Message {
  text: string;
  origin: { kind: 'user' | 'agent' | 'tool' | 'automation' | 'systemNotification' };
  model?: { id: string; config?: Record<string, JsonPrimitive> };
}

export type ResponsePart =
  | { kind: 'markdown'; id: string; content: string }
  | { kind: 'reasoning'; id: string; content: string; startedAt?: string; duration?: number }
  | { kind: 'error'; error: { errorType: string; message: string; stack?: string } };

export type TurnState = 'complete' | 'cancelled' | 'error';

export interface UsageInfo {
  inputTokens?: number;
  outputTokens?: number;
  model?: string;
}

export interface Turn {
  id: string;
  startedAt?: string;
  duration?: number;
  message: Message;
  responseParts: ResponsePart[];
  usage?: UsageInfo;
  state: TurnState;
}

export interface ChatState {
  resource: string;
  title: string;
  status: number;
  activity?: string;
  modifiedAt: string;
  provider?: string;
  workingDirectories?: string[];
  turns: Turn[];
  activeTurn?: {
    id: string;
    startedAt: string;
    message: Message;
    responseParts: ResponsePart[];
    usage?: UsageInfo;
  };
}

// ─── Actions and envelopes ─────────────────────────────────────────────────

/** One state-affecting action payload (its `channel` lives in the envelope). */
export interface Action {
  type: string;
  [key: string]: unknown;
}

/** Params of the server → client `action` notification. */
export interface ActionEnvelope {
  channel: string;
  action: Action;
  serverSeq: number;
  origin: { clientId: string; clientSeq: number } | undefined;
  rejectionReason?: string;
}

/** Channel snapshot, as returned in `initialize.snapshots` and `subscribe`. */
export interface Snapshot {
  resource: string;
  state: RootState | SessionState | ChatState;
  fromSeq: number;
}

/** Params of the server → client `root/sessionAdded` notification. */
export interface SessionAddedParams {
  channel: string;
  summary: SessionSummary;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
