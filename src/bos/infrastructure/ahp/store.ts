/**
 * Channel state for Trinno's AHP agent host.
 *
 * The host keeps the same state the client keeps: every dispatchable action is
 * mirrored into this store, so `initialize.snapshots` and `subscribe` can hand
 * a late-joining client a consistent view, and `serverSeq` stays monotonic
 * across all channels as the protocol requires.
 *
 * The reducers here are deliberately permissive: an action Trinno does not
 * model (client-side bookkeeping such as drafts, read flags, pending messages)
 * is accepted as a no-op rather than rejected, because rejecting it would make
 * the client roll back optimistically applied state it already showed.
 */
import {
  ROOT_CHANNEL,
  StatusBit,
  channelKind,
  type Action,
  type ChannelKind,
  type ChatState,
  type RootState,
  type SessionState,
  type Snapshot,
  type ResponsePart,
  type TurnState,
  isRecord,
} from './protocol';

export interface StoredChannel {
  uri: string;
  kind: ChannelKind;
  state: RootState | SessionState | ChatState;
  /** Global sequence number of the last action applied to this channel. */
  seq: number;
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** Status helpers — the flags are a bitmask shared by session and chat state. */
export function setFlag(status: number, flag: number, on: boolean): number {
  return on ? status | flag : status & ~flag;
}

export function createChatState(uri: string, title: string, provider: string): ChatState {
  return {
    resource: uri,
    title,
    status: StatusBit.Idle | StatusBit.IsRead,
    modifiedAt: nowIso(),
    provider,
    turns: [],
  };
}

export function createSessionState(
  provider: string,
  title: string,
  workingDirectories: string[],
): SessionState {
  return {
    provider,
    title,
    status: StatusBit.Idle | StatusBit.IsRead,
    lifecycle: 'creating',
    activeClients: [],
    chats: [],
    ...(workingDirectories.length > 0 ? { workingDirectories } : {}),
  };
}

// ─── Chat reducer ──────────────────────────────────────────────────────────

function findPart(chat: ChatState, partId: string): ResponsePart | undefined {
  return chat.activeTurn?.responseParts.find((p) => 'id' in p && p.id === partId);
}

function finalizeTurn(chat: ChatState, turnId: string, state: TurnState, duration: number): boolean {
  const active = chat.activeTurn;
  if (!active || active.id !== turnId) return false;
  chat.turns.push({
    id: active.id,
    startedAt: active.startedAt,
    duration,
    message: active.message,
    responseParts: active.responseParts,
    state,
    ...(active.usage ? { usage: active.usage } : {}),
  });
  delete chat.activeTurn;
  chat.modifiedAt = nowIso();
  chat.status = setFlag(chat.status, StatusBit.InProgress, false);
  chat.status = setFlag(chat.status, StatusBit.Idle, state === 'complete');
  return true;
}

export function reduceChat(chat: ChatState, action: Action): boolean {
  switch (action['type']) {
    case 'chat/turnStarted': {
      const turnId = action['turnId'];
      const startedAt = action['startedAt'];
      const message = action['message'];
      if (typeof turnId !== 'string' || typeof startedAt !== 'string' || !isRecord(message)) {
        return false;
      }
      if (chat.activeTurn && chat.activeTurn.id !== turnId) return false;
      chat.activeTurn = {
        id: turnId,
        startedAt,
        message: message as unknown as ChatState['turns'][number]['message'],
        responseParts: [],
      };
      chat.status = setFlag(chat.status, StatusBit.InProgress, true);
      chat.status = setFlag(chat.status, StatusBit.Error, false);
      chat.modifiedAt = nowIso();
      if (chat.title === '' || chat.title === 'Untitled') {
        const text = typeof message['text'] === 'string' ? message['text'] : '';
        if (text.trim().length > 0) chat.title = text.trim().slice(0, 60);
      }
      return true;
    }
    case 'chat/responsePart': {
      const turnId = action['turnId'];
      const part = action['part'];
      if (!chat.activeTurn || chat.activeTurn.id !== turnId || !isRecord(part)) return false;
      chat.activeTurn.responseParts.push(part as unknown as ResponsePart);
      return true;
    }
    case 'chat/delta': {
      const turnId = action['turnId'];
      const partId = action['partId'];
      const content = action['content'];
      if (!chat.activeTurn || chat.activeTurn.id !== turnId || typeof content !== 'string') {
        return false;
      }
      const part = typeof partId === 'string' ? findPart(chat, partId) : undefined;
      if (part && 'content' in part) part.content += content;
      return true;
    }
    case 'chat/reasoning': {
      const turnId = action['turnId'];
      const partId = action['partId'];
      const content = action['content'];
      if (!chat.activeTurn || chat.activeTurn.id !== turnId) return false;
      if (typeof partId !== 'string' || typeof content !== 'string') return false;
      const existing = findPart(chat, partId);
      if (existing && existing.kind === 'reasoning') {
        existing.content = content;
        const startedAt = action['startedAt'];
        const duration = action['duration'];
        if (typeof startedAt === 'string') existing.startedAt = startedAt;
        if (typeof duration === 'number') existing.duration = duration;
      } else {
        chat.activeTurn.responseParts.push({
          kind: 'reasoning',
          id: partId,
          content,
          ...(typeof action['startedAt'] === 'string' ? { startedAt: action['startedAt'] } : {}),
        });
      }
      return true;
    }
    case 'chat/usage': {
      const turnId = action['turnId'];
      const usage = action['usage'];
      if (!chat.activeTurn || chat.activeTurn.id !== turnId || !isRecord(usage)) return false;
      chat.activeTurn.usage = {
        ...(typeof usage['inputTokens'] === 'number' ? { inputTokens: usage['inputTokens'] } : {}),
        ...(typeof usage['outputTokens'] === 'number' ? { outputTokens: usage['outputTokens'] } : {}),
        ...(typeof usage['model'] === 'string' ? { model: usage['model'] } : {}),
      };
      return true;
    }
    case 'chat/error': {
      const turnId = action['turnId'];
      const part = action['part'];
      const duration = action['duration'];
      if (!chat.activeTurn || chat.activeTurn.id !== turnId) return false;
      if (isRecord(part)) chat.activeTurn.responseParts.push(part as unknown as ResponsePart);
      finalizeTurn(chat, turnId, 'error', typeof duration === 'number' ? duration : 0);
      chat.status = setFlag(chat.status, StatusBit.Error, true);
      return true;
    }
    case 'chat/turnComplete': {
      const turnId = action['turnId'];
      const duration = action['duration'];
      if (!chat.activeTurn || chat.activeTurn.id !== turnId) return false;
      return finalizeTurn(chat, turnId, 'complete', typeof duration === 'number' ? duration : 0);
    }
    case 'chat/turnCancelled': {
      const turnId = action['turnId'];
      const duration = action['duration'];
      if (!chat.activeTurn || chat.activeTurn.id !== turnId) return false;
      return finalizeTurn(chat, turnId, 'cancelled', typeof duration === 'number' ? duration : 0);
    }
    case 'chat/turnResume': {
      // The host owns turn execution; re-attaching to a running turn is a no-op.
      return true;
    }
    case 'chat/activityChanged': {
      const activity = action['activity'];
      if (typeof activity === 'string') chat.activity = activity;
      else delete chat.activity;
      return true;
    }
    case 'chat/isReadChanged': {
      chat.status = setFlag(chat.status, StatusBit.IsRead, action['isRead'] === true);
      return true;
    }
    case 'chat/isArchivedChanged': {
      chat.status = setFlag(chat.status, StatusBit.IsArchived, action['isArchived'] === true);
      return true;
    }
    default:
      // Drafts, pending/queued messages, config: client state the host mirrors
      // without interpreting. Accept so the client keeps its optimistic view.
      return true;
  }
}

// ─── Session reducer ───────────────────────────────────────────────────────

export function reduceSession(session: SessionState, action: Action): boolean {
  switch (action['type']) {
    case 'session/ready': {
      session.lifecycle = 'ready';
      delete session.creationError;
      return true;
    }
    case 'session/creationFailed': {
      session.lifecycle = 'failed';
      const error = action['error'];
      session.creationError = isRecord(error)
        ? {
            errorType: typeof error['errorType'] === 'string' ? error['errorType'] : 'error',
            message: typeof error['message'] === 'string' ? error['message'] : 'Session creation failed',
          }
        : { errorType: 'error', message: 'Session creation failed' };
      session.status = setFlag(session.status, StatusBit.Error, true);
      return true;
    }
    case 'session/chatAdded': {
      const summary = action['summary'];
      if (!isRecord(summary) || typeof summary['resource'] !== 'string') return false;
      if (session.chats.some((c) => c.resource === summary['resource'])) return true;
      session.chats.push(summary as unknown as SessionState['chats'][number]);
      if (!session.defaultChat) session.defaultChat = summary['resource'] as string;
      return true;
    }
    case 'session/chatRemoved': {
      const chat = action['chat'];
      if (typeof chat !== 'string') return false;
      session.chats = session.chats.filter((c) => c.resource !== chat);
      if (session.defaultChat === chat) {
        const first = session.chats[0];
        if (first) session.defaultChat = first.resource;
        else delete session.defaultChat;
      }
      return true;
    }
    case 'session/chatUpdated': {
      const chat = action['chat'];
      const changes = action['changes'];
      if (typeof chat !== 'string' || !isRecord(changes)) return false;
      const summary = session.chats.find((c) => c.resource === chat);
      if (summary) Object.assign(summary, changes);
      return true;
    }
    case 'session/chatsReordered': {
      const chats = action['chats'];
      if (Array.isArray(chats)) {
        const byUri = new Map(session.chats.map((c) => [c.resource, c]));
        session.chats = chats
          .map((uri) => (typeof uri === 'string' ? byUri.get(uri) : undefined))
          .filter((c): c is SessionState['chats'][number] => c !== undefined);
      }
      return true;
    }
    case 'session/defaultChatChanged': {
      const chat = action['defaultChat'];
      if (typeof chat === 'string') session.defaultChat = chat;
      else delete session.defaultChat;
      return true;
    }
    case 'session/titleChanged': {
      const title = action['title'];
      if (typeof title === 'string') session.title = title;
      return true;
    }
    case 'session/activityChanged': {
      const activity = action['activity'];
      if (typeof activity === 'string') session.activity = activity;
      else delete session.activity;
      return true;
    }
    case 'session/isReadChanged': {
      session.status = setFlag(session.status, StatusBit.IsRead, action['isRead'] === true);
      return true;
    }
    case 'session/isArchivedChanged': {
      session.status = setFlag(session.status, StatusBit.IsArchived, action['isArchived'] === true);
      return true;
    }
    case 'session/activeClientSet': {
      const client = action['activeClient'];
      if (!isRecord(client) || typeof client['clientId'] !== 'string') return false;
      const entry = {
        clientId: client['clientId'],
        ...(typeof client['displayName'] === 'string' ? { displayName: client['displayName'] } : {}),
        tools: [],
      };
      const idx = session.activeClients.findIndex((c) => c.clientId === entry.clientId);
      if (idx >= 0) session.activeClients[idx] = entry;
      else session.activeClients.push(entry);
      return true;
    }
    case 'session/activeClientRemoved': {
      const clientId = action['clientId'];
      if (typeof clientId !== 'string') return false;
      session.activeClients = session.activeClients.filter((c) => c.clientId !== clientId);
      return true;
    }
    default:
      return true;
  }
}

function reduceRoot(root: RootState, action: Action): boolean {
  switch (action['type']) {
    case 'root/agentsChanged': {
      const agents = action['agents'];
      if (!Array.isArray(agents)) return false;
      root.agents = agents as RootState['agents'];
      return true;
    }
    case 'root/activeSessionsChanged': {
      const activeSessions = action['activeSessions'];
      if (typeof activeSessions === 'number') root.activeSessions = activeSessions;
      return true;
    }
    default:
      return true;
  }
}

// ─── Store ─────────────────────────────────────────────────────────────────

export class ChannelStore {
  private readonly channels = new Map<string, StoredChannel>();
  private seq = 0;

  /** Last sequence number handed out (also the `fromSeq` of new snapshots). */
  get serverSeq(): number {
    return this.seq;
  }

  /** Allocate the next global sequence number. */
  nextSeq(): number {
    this.seq += 1;
    return this.seq;
  }

  setRoot(state: RootState): void {
    this.channels.set(ROOT_CHANNEL, { uri: ROOT_CHANNEL, kind: 'root', state, seq: this.seq });
  }

  setSession(uri: string, state: SessionState): void {
    this.channels.set(uri, { uri, kind: 'session', state, seq: this.seq });
  }

  setChat(uri: string, state: ChatState): void {
    this.channels.set(uri, { uri, kind: 'chat', state, seq: this.seq });
  }

  get(uri: string): StoredChannel | undefined {
    return this.channels.get(uri);
  }

  /** Channels matching a kind, root first, then sessions and chats by uri. */
  list(kind?: ChannelKind): StoredChannel[] {
    const all = [...this.channels.values()].filter((c) => kind === undefined || c.kind === kind);
    return all.sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));
  }

  snapshot(uri: string): Snapshot | undefined {
    const channel = this.channels.get(uri);
    if (!channel) return undefined;
    return { resource: channel.uri, state: channel.state, fromSeq: channel.seq };
  }

  /** Snapshots of the channels a client is given on `initialize`. */
  initialSnapshots(): Snapshot[] {
    const root = this.snapshot(ROOT_CHANNEL);
    const chats = this.list('chat').map((c) => this.snapshot(c.uri));
    return [root, ...chats].filter((s): s is Snapshot => s !== undefined);
  }

  delete(uri: string): void {
    this.channels.delete(uri);
  }

  /**
   * Apply one action to its channel's local state.
   *
   * Returns false when the action does not fit the current state (unknown
   * channel, stale turn id, turn already running) — the host then reports it
   * as a rejection instead of echoing it to subscribers.
   */
  apply(uri: string, action: Action): boolean {
    const channel = this.channels.get(uri);
    if (!channel) return false;
    let accepted: boolean;
    switch (channel.kind) {
      case 'root':
        accepted = reduceRoot(channel.state as RootState, action);
        break;
      case 'session':
        accepted = reduceSession(channel.state as SessionState, action);
        break;
      case 'chat':
        accepted = reduceChat(channel.state as ChatState, action);
        break;
    }
    if (accepted) channel.seq = this.nextSeq();
    return accepted;
  }

  /** Read a chat channel's state, if it is a chat channel. */
  chatState(uri: string): ChatState | undefined {
    const channel = this.channels.get(uri);
    return channel?.kind === 'chat' ? (channel.state as ChatState) : undefined;
  }

  /** Read a session channel's state, if it is a session channel. */
  sessionState(uri: string): SessionState | undefined {
    const channel = this.channels.get(uri);
    return channel?.kind === 'session' ? (channel.state as SessionState) : undefined;
  }

  isLive(uri: string): boolean {
    return channelKind(uri) !== undefined && this.channels.has(uri);
  }
}

/** Build a chat URI for a `.vscode/`-free id pair. */
export { newId };
