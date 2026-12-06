/**
 * Trinno's AHP agent host: the protocol engine.
 *
 * Speaks the JSON-RPC subset VS Code's Agents window drives — `initialize`,
 * `subscribe`, `createSession`, `createChat`, `dispatchAction`, `listSessions`,
 * `reconnect`, `ping` — and mirrors every accepted action into
 * {@link ChannelStore}, which is what `initialize.snapshots` and `subscribe`
 * answer from.
 *
 * A turn is executed by an injected {@link AgentRunner}; this file owns only the
 * protocol mapping (echo, part creation before deltas, usage, turn completion),
 * so it runs and is tested without `vscode`.
 *
 * Contract notes that are easy to get wrong (see docs/ahp-minimal-server.md):
 * - session and chat URIs are chosen by the client, so `createSession` and
 *   `createChat` take the channel they are creating;
 * - a chat URI carries a single id, so the chat → session link is kept here;
 * - every client action is echoed back as an `action` notification, otherwise
 *   the client's write-ahead queue never drains.
 */
import {
  AhpErrorCode,
  JsonRpcErrorCode,
  ProtocolError,
  ROOT_CHANNEL,
  StatusBit,
  asNumber,
  asString,
  channelKind,
  chatChannel,
  chatIdOf,
  fileUriToPath,
  isJsonRpcNotification,
  isJsonRpcRequest,
  isRecord,
  jsonRpcError,
  jsonRpcResult,
  negotiateProtocolVersion,
  notification,
  sessionChannel,
  sessionIdOf,
  type Action,
  type ActionEnvelope,
  type AgentInfo,
  type ChatState,
  type JsonRpcMessage,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type Message,
  type SessionModelInfo,
  type SessionState,
  type SessionSummary,
  type Snapshot,
} from './protocol';
import { ChannelStore, createChatState, createSessionState, newId, nowIso, setFlag } from './store';

// ─── Runner contract ───────────────────────────────────────────────────────

export type TurnEvent =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'usage'; inputTokens?: number; outputTokens?: number }
  /** Live progress line, shown as the chat/session activity (e.g. a tool run). */
  | { kind: 'status'; text: string };

export type TurnOutcome =
  | { status: 'complete' }
  | { status: 'cancelled' }
  | { status: 'error'; message: string };

export interface TurnRequest {
  sessionId: string;
  chatId: string;
  turnId: string;
  text: string;
  model?: string;
  workingDirectory?: string;
}

export interface TurnController {
  cancel(): void;
  readonly done: Promise<TurnOutcome>;
}

/** The agent Trinno exposes to the Agents window. */
export interface AgentRunner {
  readonly provider: string;
  readonly displayName: string;
  readonly description: string;
  /** Models advertised on the root channel; may be empty. */
  models(): SessionModelInfo[];
  startTurn(req: TurnRequest, emit: (event: TurnEvent) => void): TurnController;
}

// ─── Connections ───────────────────────────────────────────────────────────

export type SendFn = (msg: JsonRpcMessage) => void;

export interface Connection {
  clientId: string;
  subscriptions: Set<string>;
  initialized: boolean;
  send: SendFn;
  close(): void;
}

export interface AhpHostOptions {
  runner: AgentRunner;
  /** Directories used when a session is created without `workingDirectories`. */
  defaultWorkingDirectories?: () => string[];
  /** `posix` or `windows`; how the client renders host paths. */
  pathStyle?: 'posix' | 'windows';
  log?: (message: string, detail?: unknown) => void;
}

interface ActiveTurn {
  turnId: string;
  controller: TurnController;
}

/** Batches streaming text so a token never becomes its own JSON-RPC frame. */
class Coalescer {
  private buffer = '';
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly flush: (text: string) => void,
    private readonly intervalMs = 20,
  ) {}

  push(text: string): void {
    if (text.length === 0) return;
    this.buffer += text;
    if (this.timer === undefined) {
      this.timer = setTimeout(() => this.drain(), this.intervalMs);
    }
  }

  drain(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.buffer.length === 0) return;
    const text = this.buffer;
    this.buffer = '';
    this.flush(text);
  }
}

// ─── Host ──────────────────────────────────────────────────────────────────

export class AhpHost {
  readonly store = new ChannelStore();
  private readonly connections = new Set<Connection>();
  private readonly activeTurns = new Map<string, ActiveTurn>();
  /** chat channel URI -> owning session channel URI. */
  private readonly chatToSession = new Map<string, string>();
  private readonly createdAt = new Map<string, string>();
  private readonly runner: AgentRunner;
  private readonly defaultWorkingDirectories: () => string[];
  private readonly pathStyle: 'posix' | 'windows';
  private readonly log: (message: string, detail?: unknown) => void;
  private disposed = false;

  constructor(options: AhpHostOptions) {
    this.runner = options.runner;
    this.defaultWorkingDirectories = options.defaultWorkingDirectories ?? (() => []);
    this.pathStyle = options.pathStyle ?? (process.platform === 'win32' ? 'windows' : 'posix');
    this.log = options.log ?? (() => undefined);
    this.store.setRoot({ agents: [this.agentInfo()], activeSessions: 0 });
  }

  private agentInfo(): AgentInfo {
    return {
      provider: this.runner.provider,
      displayName: this.runner.displayName,
      description: this.runner.description,
      models: this.runner.models(),
    };
  }

  get connectionCount(): number {
    return this.connections.size;
  }

  /** Register a transport as a new client connection. */
  connect(transport: { send: SendFn; close(): void }): Connection {
    const connection: Connection = {
      clientId: newId('client'),
      subscriptions: new Set<string>(),
      initialized: false,
      send: transport.send,
      close: transport.close,
    };
    this.connections.add(connection);
    return connection;
  }

  disconnect(connection: Connection): void {
    this.connections.delete(connection);
  }

  /** Handle one raw frame from a client. Never throws. */
  async handleRaw(connection: Connection, raw: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      connection.send(jsonRpcError(null, JsonRpcErrorCode.ParseError, 'Invalid JSON'));
      return;
    }
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    for (const message of messages) {
      await this.handleMessage(connection, message);
    }
  }

  private async handleMessage(connection: Connection, message: unknown): Promise<void> {
    if (isJsonRpcRequest(message)) {
      try {
        const result = await this.handleRequest(connection, message);
        connection.send(jsonRpcResult(message.id, result));
      } catch (error) {
        if (error instanceof ProtocolError) {
          connection.send(jsonRpcError(message.id, error.code, error.message, error.data));
        } else {
          const text = error instanceof Error ? error.message : String(error);
          this.log('request failed', { method: message.method, error: text });
          connection.send(jsonRpcError(message.id, JsonRpcErrorCode.InternalError, text));
        }
      }
      return;
    }
    if (isJsonRpcNotification(message)) {
      try {
        this.handleNotification(connection, message);
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        this.log('notification failed', { method: message.method, error: text });
      }
    }
    // A response to one of our own requests — the host initiates none yet.
  }

  // ─── Requests ────────────────────────────────────────────────────────────

  private async handleRequest(connection: Connection, request: JsonRpcRequest): Promise<unknown> {
    const params = isRecord(request.params) ? request.params : {};
    switch (request.method) {
      case 'initialize':
        return this.initialize(connection, params);
      case 'ping':
        return null;
      case 'subscribe':
        return this.subscribe(connection, params);
      case 'reconnect':
        return this.reconnect(connection, params);
      case 'listSessions':
        return this.listSessions();
      case 'resolveSessionConfig':
        return { schema: { type: 'object', properties: {} }, values: {} };
      case 'sessionConfigCompletions':
        return { items: [] };
      case 'createSession':
        return this.createSession(connection, params);
      case 'disposeSession':
        return this.disposeSession(params);
      case 'createChat':
        return this.createChat(connection, params);
      case 'disposeChat':
        return this.disposeChat(params);
      case 'fetchTurns':
        // Every turn is already in the chat snapshot the client subscribed to.
        return {};
      default:
        throw new ProtocolError(
          JsonRpcErrorCode.MethodNotFound,
          `Method not supported by the Trinno agent host: ${request.method}`,
        );
    }
  }

  private initialize(
    connection: Connection,
    params: Record<string, unknown>,
  ): {
    protocolVersion: string;
    serverInfo: { name: string; title: string };
    serverSeq: number;
    environment: { pathStyle: 'posix' | 'windows' };
    defaultDirectory?: string;
    snapshots: Snapshot[];
  } {
    const protocolVersion = negotiateProtocolVersion(params['protocolVersions']);
    const clientId = asString(params['clientId']);
    if (clientId) connection.clientId = clientId;
    connection.initialized = true;

    const requested = params['initialSubscriptions'];
    const channels = new Set<string>([ROOT_CHANNEL]);
    if (Array.isArray(requested)) {
      for (const uri of requested) {
        if (typeof uri === 'string' && this.store.get(uri)) channels.add(uri);
      }
    }

    const snapshots: Snapshot[] = [];
    for (const uri of channels) {
      const snapshot = this.store.snapshot(uri);
      if (!snapshot) continue;
      connection.subscriptions.add(uri);
      snapshots.push(snapshot);
    }

    const defaultDirectory = this.defaultWorkingDirectories()[0];
    this.log('initialize', {
      clientId: connection.clientId,
      protocolVersion,
      channels: channels.size,
    });
    return {
      protocolVersion,
      serverInfo: { name: 'trinno-research', title: 'Trinno Research Assist' },
      serverSeq: this.store.serverSeq,
      environment: { pathStyle: this.pathStyle },
      ...(defaultDirectory ? { defaultDirectory: toFileUri(defaultDirectory) } : {}),
      snapshots,
    };
  }

  private subscribe(connection: Connection, params: Record<string, unknown>): { snapshot?: Snapshot } {
    const channel = asString(params['channel']);
    if (!channel) {
      throw new ProtocolError(JsonRpcErrorCode.InvalidParams, 'subscribe requires params.channel');
    }
    const snapshot = this.store.snapshot(channel);
    if (!snapshot) {
      throw new ProtocolError(AhpErrorCode.NotFound, `Unknown channel: ${channel}`, { channel });
    }
    connection.subscriptions.add(channel);
    return { snapshot };
  }

  private reconnect(
    connection: Connection,
    params: Record<string, unknown>,
  ): { type: 'snapshot'; snapshots: Snapshot[]; missing: string[] } {
    const clientId = asString(params['clientId']);
    if (clientId) connection.clientId = clientId;
    const requested = params['subscriptions'];
    const wanted = Array.isArray(requested)
      ? requested.filter((uri): uri is string => typeof uri === 'string')
      : [];
    const snapshots: Snapshot[] = [];
    const missing: string[] = [];
    for (const uri of wanted) {
      const snapshot = this.store.snapshot(uri);
      if (!snapshot) {
        missing.push(uri);
        connection.subscriptions.delete(uri);
        continue;
      }
      connection.subscriptions.add(uri);
      snapshots.push(snapshot);
    }
    this.log('reconnect', { clientId: connection.clientId, resumed: snapshots.length, missing: missing.length });
    return { type: 'snapshot', snapshots, missing };
  }

  private listSessions(): { items: SessionSummary[] } {
    const items = this.store
      .list('session')
      .map((channel) => this.sessionSummary(channel.uri))
      .filter((s): s is SessionSummary => s !== undefined);
    return { items };
  }

  private sessionSummary(sessionUri: string): SessionSummary | undefined {
    const state = this.store.sessionState(sessionUri);
    if (!state) return undefined;
    return {
      resource: sessionUri,
      provider: state.provider,
      title: state.title,
      status: state.status,
      createdAt: this.createdAt.get(sessionUri) ?? nowIso(),
      modifiedAt: this.modifiedAt(sessionUri),
      chats: state.chats,
      ...(state.defaultChat ? { defaultChat: state.defaultChat } : {}),
    };
  }

  private modifiedAt(sessionUri: string): string {
    let latest = this.createdAt.get(sessionUri) ?? nowIso();
    for (const chatUri of this.chatsOf(sessionUri)) {
      const state = this.store.chatState(chatUri);
      if (state && state.modifiedAt > latest) latest = state.modifiedAt;
    }
    return latest;
  }

  private chatsOf(sessionUri: string): string[] {
    const out: string[] = [];
    for (const [chatUri, owner] of this.chatToSession) {
      if (owner === sessionUri) out.push(chatUri);
    }
    return out;
  }

  private createSession(connection: Connection, params: Record<string, unknown>): null {
    const sessionUri = asString(params['channel']);
    if (!sessionUri || channelKind(sessionUri) !== 'session') {
      throw new ProtocolError(
        JsonRpcErrorCode.InvalidParams,
        'createSession requires the session channel it is creating in params.channel',
      );
    }
    if (this.store.get(sessionUri)) {
      throw new ProtocolError(AhpErrorCode.SessionAlreadyExists, `Session already exists: ${sessionUri}`);
    }
    const provider = asString(params['provider']) ?? this.runner.provider;
    if (provider !== this.runner.provider) {
      throw new ProtocolError(AhpErrorCode.ProviderNotFound, `Unknown agent provider: ${provider}`, {
        provider,
        known: [this.runner.provider],
      });
    }

    const directories = this.resolveDirectories(params['workingDirectories']);
    const chatUri = chatChannel(newId('chat'));

    this.createdAt.set(sessionUri, nowIso());
    this.store.setSession(sessionUri, createSessionState(provider, 'Trinno session', directories));
    this.store.setChat(chatUri, createChatState(chatUri, 'New chat', provider));
    this.chatToSession.set(chatUri, sessionUri);

    connection.subscriptions.add(sessionUri);
    connection.subscriptions.add(chatUri);

    const activeClient = params['activeClient'];
    if (isRecord(activeClient) && typeof activeClient['clientId'] === 'string') {
      this.dispatch(sessionUri, { type: 'session/activeClientSet', activeClient });
    }
    this.addChatToSession(sessionUri, chatUri);
    this.dispatch(sessionUri, { type: 'session/defaultChatChanged', defaultChat: chatUri });
    this.dispatch(sessionUri, { type: 'session/ready' });

    this.announceSessionAdded(sessionUri);
    this.dispatch(ROOT_CHANNEL, {
      type: 'root/activeSessionsChanged',
      activeSessions: this.store.list('session').length,
    });

    this.log('createSession', { sessionUri, chatUri, directories });
    return null;
  }

  private resolveDirectories(value: unknown): string[] {
    const out: string[] = [];
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry !== 'string') continue;
        const path = fileUriToPath(entry) ?? entry;
        if (path.length > 0) out.push(path);
      }
    }
    if (out.length === 0) out.push(...this.defaultWorkingDirectories());
    return out;
  }

  private addChatToSession(sessionUri: string, chatUri: string): void {
    const chat = this.store.chatState(chatUri);
    if (!chat) return;
    this.dispatch(sessionUri, { type: 'session/chatAdded', summary: chatSummary(chatUri, chat) });
  }

  private announceSessionAdded(sessionUri: string): void {
    const summary = this.sessionSummary(sessionUri);
    if (!summary) return;
    this.broadcast(
      ROOT_CHANNEL,
      notification('root/sessionAdded', { channel: ROOT_CHANNEL, summary }),
    );
  }

  private disposeSession(params: Record<string, unknown>): null {
    const sessionUri = asString(params['channel']);
    if (!sessionUri || channelKind(sessionUri) !== 'session') {
      throw new ProtocolError(JsonRpcErrorCode.InvalidParams, 'disposeSession requires a session channel');
    }
    if (!this.store.get(sessionUri)) {
      throw new ProtocolError(AhpErrorCode.SessionNotFound, `Unknown session: ${sessionUri}`);
    }

    for (const chatUri of this.chatsOf(sessionUri)) {
      this.stopTurn(chatUri);
      this.store.delete(chatUri);
      this.unsubscribeAll(chatUri);
      this.chatToSession.delete(chatUri);
    }
    this.store.delete(sessionUri);
    this.createdAt.delete(sessionUri);
    this.unsubscribeAll(sessionUri);
    this.broadcast(
      ROOT_CHANNEL,
      notification('root/sessionRemoved', { channel: ROOT_CHANNEL, session: sessionUri }),
    );
    this.dispatch(ROOT_CHANNEL, {
      type: 'root/activeSessionsChanged',
      activeSessions: this.store.list('session').length,
    });
    this.log('disposeSession', { sessionUri });
    return null;
  }

  private createChat(connection: Connection, params: Record<string, unknown>): null {
    const sessionUri = asString(params['channel']);
    if (!sessionUri || !this.store.get(sessionUri)) {
      throw new ProtocolError(AhpErrorCode.SessionNotFound, `Unknown session: ${String(sessionUri)}`);
    }
    const requested = asString(params['chat']);
    if (!requested || channelKind(requested) !== 'chat') {
      throw new ProtocolError(
        JsonRpcErrorCode.InvalidParams,
        'createChat requires the chat channel it is creating in params.chat',
      );
    }
    if (this.store.get(requested)) {
      throw new ProtocolError(AhpErrorCode.AlreadyExists, `Chat already exists: ${requested}`);
    }

    const title = asString(params['title']) ?? 'New chat';
    const chat = createChatState(requested, title, asString(params['provider']) ?? this.runner.provider);
    this.store.setChat(requested, chat);
    this.chatToSession.set(requested, sessionUri);
    connection.subscriptions.add(requested);
    this.addChatToSession(sessionUri, requested);

    const initialMessage = params['initialMessage'];
    if (isRecord(initialMessage)) {
      this.beginTurn(requested, initialMessage as unknown as Message, connection);
    }
    return null;
  }

  private disposeChat(params: Record<string, unknown>): null {
    const chatUri = asString(params['channel']);
    if (!chatUri || channelKind(chatUri) !== 'chat') {
      throw new ProtocolError(JsonRpcErrorCode.InvalidParams, 'disposeChat requires a chat channel');
    }
    if (!this.store.get(chatUri)) {
      throw new ProtocolError(AhpErrorCode.NotFound, `Unknown chat: ${chatUri}`);
    }
    const sessionUri = this.chatToSession.get(chatUri);
    this.stopTurn(chatUri);
    this.store.delete(chatUri);
    this.unsubscribeAll(chatUri);
    this.chatToSession.delete(chatUri);
    if (sessionUri && this.store.get(sessionUri)) {
      this.dispatch(sessionUri, { type: 'session/chatRemoved', chat: chatUri });
    }
    return null;
  }

  // ─── Notifications ───────────────────────────────────────────────────────

  private handleNotification(connection: Connection, message: JsonRpcNotification): void {
    const params = isRecord(message.params) ? message.params : {};
    switch (message.method) {
      case 'dispatchAction':
        this.handleDispatchAction(connection, params);
        return;
      case 'unsubscribe': {
        const channel = asString(params['channel']);
        if (channel) connection.subscriptions.delete(channel);
        return;
      }
      default:
        this.log('ignored notification', { method: message.method });
    }
  }

  private handleDispatchAction(connection: Connection, params: Record<string, unknown>): void {
    const channel = asString(params['channel']);
    const action = params['action'];
    if (!channel || !isRecord(action) || typeof action['type'] !== 'string') {
      this.log('malformed dispatchAction', { channel });
      return;
    }
    const clientSeq = asNumber(params['clientSeq']) ?? 0;
    const origin = { clientId: connection.clientId, clientSeq };
    const typed = action as Action;

    if (!this.store.get(channel)) {
      connection.send(this.rejection(channel, typed, origin, `Unknown channel: ${channel}`));
      return;
    }

    if (!this.dispatch(channel, typed, origin)) {
      connection.send(this.rejection(channel, typed, origin, 'Action rejected by current state'));
      return;
    }

    switch (typed['type']) {
      case 'chat/turnStarted': {
        const turnId = asString(typed['turnId']);
        if (turnId) this.startTurn(channel, turnId);
        break;
      }
      case 'chat/turnCancelled':
        this.stopTurn(channel);
        break;
      default:
        break;
    }
  }

  private stopTurn(chatUri: string): void {
    const turn = this.activeTurns.get(chatUri);
    if (!turn) return;
    this.activeTurns.delete(chatUri);
    turn.controller.cancel();
  }

  // ─── Dispatch plumbing ───────────────────────────────────────────────────

  /**
   * Apply an action to local state and echo it to every subscriber.
   *
   * Returns false when the store rejected it; the caller decides whether that
   * becomes a rejection envelope (client-originated) or is simply dropped
   * (host-originated).
   */
  private dispatch(
    channel: string,
    action: Action,
    origin?: { clientId: string; clientSeq: number },
  ): boolean {
    if (!this.store.apply(channel, action)) return false;
    const envelope: ActionEnvelope = {
      channel,
      action,
      serverSeq: this.store.serverSeq,
      origin,
    };
    this.broadcast(channel, notification('action', envelope as unknown as Record<string, unknown>));
    return true;
  }

  private rejection(
    channel: string,
    action: Action,
    origin: { clientId: string; clientSeq: number },
    rejectionReason: string,
  ): JsonRpcMessage {
    const envelope: ActionEnvelope = {
      channel,
      action,
      serverSeq: this.store.serverSeq,
      origin,
      rejectionReason,
    };
    return notification('action', envelope as unknown as Record<string, unknown>);
  }

  private broadcast(channel: string, message: JsonRpcNotification): void {
    for (const connection of this.connections) {
      if (!connection.subscriptions.has(channel)) continue;
      connection.send(message);
    }
  }

  private unsubscribeAll(channel: string): void {
    for (const connection of this.connections) connection.subscriptions.delete(channel);
  }

  // ─── Turn execution ──────────────────────────────────────────────────────

  /** Host-originated turn start (e.g. `createChat` with an initial message). */
  private beginTurn(chatUri: string, message: Message, origin: Connection): void {
    if (!this.store.get(chatUri)) return;
    const turnId = newId('turn');
    const action: Action = { type: 'chat/turnStarted', turnId, startedAt: nowIso(), message };
    if (!this.store.apply(chatUri, action)) {
      origin.send(
        this.rejection(chatUri, action, { clientId: origin.clientId, clientSeq: 0 }, 'Turn already running'),
      );
      return;
    }
    this.broadcast(chatUri, notification('action', {
      channel: chatUri,
      action,
      serverSeq: this.store.serverSeq,
    } as unknown as Record<string, unknown>));
    this.startTurn(chatUri, turnId);
  }

  private startTurn(chatUri: string, turnId: string): void {
    const chat = this.store.chatState(chatUri);
    const sessionUri = this.chatToSession.get(chatUri);
    if (!chat || !sessionUri || !chat.activeTurn || chat.activeTurn.id !== turnId) return;
    if (this.activeTurns.has(chatUri)) return;

    const session = this.store.sessionState(sessionUri);
    const message = chat.activeTurn.message;
    const model = message.model?.id;

    this.setActivity(chatUri, sessionUri, 'Thinking…');

    let markdownPartId: string | undefined;
    let reasoningPartId: string | undefined;
    let reasoningText = '';
    const startedAt = Date.now();

    const markdown = new Coalescer((text) => {
      if (!markdownPartId) {
        markdownPartId = newId('part');
        this.dispatch(chatUri, {
          type: 'chat/responsePart',
          turnId,
          part: { kind: 'markdown', id: markdownPartId, content: '' },
        });
      }
      this.dispatch(chatUri, { type: 'chat/delta', turnId, partId: markdownPartId, content: text });
    });

    const flushReasoning = (): void => {
      if (!reasoningPartId || reasoningText.length === 0) return;
      this.dispatch(chatUri, {
        type: 'chat/reasoning',
        turnId,
        partId: reasoningPartId,
        content: reasoningText,
      });
    };

    const emit = (event: TurnEvent): void => {
      switch (event.kind) {
        case 'text':
          markdown.push(event.text);
          return;
        case 'reasoning':
          reasoningText += event.text;
          if (!reasoningPartId) {
            reasoningPartId = newId('reason');
            this.dispatch(chatUri, {
              type: 'chat/responsePart',
              turnId,
              part: { kind: 'reasoning', id: reasoningPartId, content: '' },
            });
          }
          flushReasoning();
          return;
        case 'usage':
          this.dispatch(chatUri, {
            type: 'chat/usage',
            turnId,
            usage: {
              ...(event.inputTokens !== undefined ? { inputTokens: event.inputTokens } : {}),
              ...(event.outputTokens !== undefined ? { outputTokens: event.outputTokens } : {}),
              ...(model ? { model } : {}),
            },
          });
          return;
        case 'status':
          this.setActivity(chatUri, sessionUri, event.text);
          return;
      }
    };

    const chatId = chatIdOf(chatUri) ?? chatUri;
    const controller = this.runner.startTurn(
      {
        sessionId: sessionIdOf(sessionUri) ?? sessionUri,
        chatId,
        turnId,
        text: message.text,
        ...(model ? { model } : {}),
        ...(session?.workingDirectories?.[0] ? { workingDirectory: session.workingDirectories[0] } : {}),
      },
      emit,
    );
    this.activeTurns.set(chatUri, { turnId, controller });

    void controller.done
      .then((outcome) => {
        markdown.drain();
        flushReasoning();
        this.activeTurns.delete(chatUri);
        if (!this.store.get(chatUri)) return;
        const duration = Date.now() - startedAt;
        this.setActivity(chatUri, sessionUri, undefined);
        switch (outcome.status) {
          case 'complete':
            this.dispatch(chatUri, { type: 'chat/turnComplete', turnId, duration });
            break;
          case 'cancelled':
            this.dispatch(chatUri, { type: 'chat/turnCancelled', turnId, duration });
            break;
          case 'error':
            this.dispatch(chatUri, {
              type: 'chat/error',
              turnId,
              duration,
              part: { kind: 'error', error: { errorType: 'agentError', message: outcome.message } },
            });
            break;
        }
        this.syncChatSummary(chatUri, sessionUri);
      })
      .catch((error: unknown) => {
        this.activeTurns.delete(chatUri);
        const text = error instanceof Error ? error.message : String(error);
        this.log('turn failed', { chatUri, error: text });
      });
  }

  private setActivity(chatUri: string, sessionUri: string, activity: string | undefined): void {
    this.dispatch(chatUri, { type: 'chat/activityChanged', ...(activity ? { activity } : {}) });
    if (this.store.get(sessionUri)) {
      this.dispatch(sessionUri, { type: 'session/activityChanged', ...(activity ? { activity } : {}) });
    }
    const chat = this.store.chatState(chatUri);
    if (chat) {
      chat.status = setFlag(chat.status, StatusBit.InProgress, activity !== undefined);
      this.syncChatSummary(chatUri, sessionUri);
    }
  }

  private syncChatSummary(chatUri: string, sessionUri: string): void {
    const chat = this.store.chatState(chatUri);
    if (!chat || !this.store.get(sessionUri)) return;
    this.dispatch(sessionUri, {
      type: 'session/chatUpdated',
      chat: chatUri,
      // `resource` and `provider` must not appear here; the client rejects them.
      changes: { title: chat.title, status: chat.status, modifiedAt: chat.modifiedAt },
    });
    const summary = this.sessionSummary(sessionUri);
    if (!summary) return;
    this.broadcast(
      ROOT_CHANNEL,
      notification('root/sessionSummaryChanged', {
        channel: ROOT_CHANNEL,
        session: sessionUri,
        changes: { status: summary.status, modifiedAt: summary.modifiedAt, chats: summary.chats },
      }),
    );
  }

  /** Cancel every running turn and drop all clients (extension shutdown). */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const turn of this.activeTurns.values()) turn.controller.cancel();
    this.activeTurns.clear();
    for (const connection of this.connections) {
      try {
        connection.close();
      } catch {
        // Closing an already-closed transport is not an error worth reporting.
      }
    }
    this.connections.clear();
  }

  /** Everything the host currently knows, for logs and tests. */
  describe(): { sessions: string[]; chats: string[]; connections: number } {
    return {
      sessions: this.store.list('session').map((c) => c.uri),
      chats: this.store.list('chat').map((c) => c.uri),
      connections: this.connections.size,
    };
  }

  /** The session a chat belongs to, for tests and diagnostics. */
  sessionOfChat(chatUri: string): string | undefined {
    return this.chatToSession.get(chatUri);
  }

  /** The session states the host is tracking. */
  sessions(): { uri: string; state: SessionState }[] {
    return this.store
      .list('session')
      .map((channel) => ({ uri: channel.uri, state: channel.state as SessionState }));
  }

  /** Chat states the host is tracking. */
  chats(): { uri: string; state: ChatState }[] {
    return this.store
      .list('chat')
      .map((channel) => ({ uri: channel.uri, state: channel.state as ChatState }));
  }
}

function chatSummary(uri: string, state: ChatState): SessionState['chats'][number] {
  return {
    resource: uri,
    title: state.title,
    status: state.status,
    ...(state.provider !== undefined ? { provider: state.provider } : {}),
    modifiedAt: state.modifiedAt,
  };
}

function toFileUri(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const prefixed = normalized.startsWith('/') ? normalized : `/${normalized}`;
  return `file://${encodeURI(prefixed)}`;
}

export { sessionChannel };
