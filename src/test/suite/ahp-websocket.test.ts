import { describe, it, before, after } from 'mocha';
import { strict as assert } from 'assert';
import { WebSocket } from 'ws';
import { AhpHost, type AgentRunner } from '../../bos/infrastructure/ahp/host';
import { startAhpWebSocketServer, type RunningAhpWebSocketServer } from '../../bos/infrastructure/ahp/websocket';

const TOKEN = 'test-token-1234567890';

/** A runner that answers every turn with a fixed sentence. Never calls a model. */
function stubRunner(): AgentRunner {
  return {
    provider: 'demo',
    displayName: 'Demo Agent',
    description: 'Answers without a model',
    models: () => [{ id: 'demo-1', provider: 'demo', name: 'Demo 1' }],
    startTurn(_request, emit) {
      let cancelled = false;
      const done = new Promise<{ status: 'complete' | 'cancelled' }>((resolve) => {
        setTimeout(() => {
          if (cancelled) {
            resolve({ status: 'cancelled' });
            return;
          }
          emit({ kind: 'text', text: 'Hello from the stub.' });
          resolve({ status: 'complete' });
        }, 5);
      });
      return {
        done,
        cancel() {
          cancelled = true;
        },
      };
    },
  };
}

interface Frame {
  jsonrpc: '2.0';
  [key: string]: unknown;
}

/** A client that records every frame the host sends and lets tests await one. */
class TestClient {
  readonly frames: Frame[] = [];
  private readonly waiters: { match: (frame: Frame) => boolean; resolve: (frame: Frame) => void }[] = [];

  private constructor(private readonly socket: WebSocket) {
    socket.on('message', (data) => {
      const frame = JSON.parse(data.toString()) as Frame;
      this.frames.push(frame);
      for (const waiter of [...this.waiters]) {
        if (!waiter.match(frame)) continue;
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.resolve(frame);
      }
    });
  }

  static connect(port: number, token?: string): Promise<TestClient> {
    const query = token === undefined ? '' : `?tkn=${encodeURIComponent(token)}`;
    const socket = new WebSocket(`ws://127.0.0.1:${port}${query}`);
    return new Promise((resolve, reject) => {
      socket.once('open', () => resolve(new TestClient(socket)));
      socket.once('error', reject);
    });
  }

  send(message: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(message));
  }

  request(id: number, method: string, params: Record<string, unknown> = {}): void {
    this.send({ jsonrpc: '2.0', id, method, params });
  }

  waitFor(match: (frame: Frame) => boolean, timeoutMs = 3000): Promise<Frame> {
    const existing = this.frames.find(match);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`no matching frame after ${timeoutMs}ms; saw ${JSON.stringify(this.frames)}`));
      }, timeoutMs);
      this.waiters.push({
        match,
        resolve: (frame) => {
          clearTimeout(timer);
          resolve(frame);
        },
      });
    });
  }

  close(): void {
    this.socket.close();
  }
}

const isResult = (id: number) => (frame: Frame) => frame['id'] === id && 'result' in frame;
const isAction = (type: string) => (frame: Frame) =>
  frame['method'] === 'action' && (frame['params'] as { action?: { type?: string } })?.action?.type === type;

describe('ahp: websocket transport and host', () => {
  let host: AhpHost;
  let server: RunningAhpWebSocketServer;
  const clients: TestClient[] = [];

  before(async () => {
    host = new AhpHost({ runner: stubRunner() });
    server = await startAhpWebSocketServer(host, { host: '127.0.0.1', port: 0, token: TOKEN, requireToken: true });
  });

  after(async () => {
    for (const client of clients) client.close();
    await server.close();
    host.dispose();
  });

  it('refuses a client that presents no token', async () => {
    await assert.rejects(() => TestClient.connect(server.port));
  });

  it('refuses a client that presents the wrong token', async () => {
    await assert.rejects(() => TestClient.connect(server.port, 'not-the-token'));
  });

  it('accepts the token from the `tkn` query parameter, as the chat client sends it', async () => {
    const client = await TestClient.connect(server.port, TOKEN);
    clients.push(client);
    client.request(1, 'initialize', { protocolVersions: ['1.2.0', '1.0.0'], clientId: 'c-1' });
    const frame = await client.waitFor(isResult(1));
    const result = frame['result'] as {
      serverInfo: { name: string };
      snapshots: { resource: string; state: { agents: { provider: string }[] } }[];
    };
    assert.equal(result.serverInfo.name, 'trinno-research');
    assert.equal(result.snapshots[0]?.resource, 'ahp-root://');
    assert.equal(result.snapshots[0]?.state.agents[0]?.provider, 'demo');
  });

  it('streams a turn from createSession through turnComplete', async () => {
    const client = await TestClient.connect(server.port, TOKEN);
    clients.push(client);

    client.request(1, 'initialize', { protocolVersions: ['1.2.0', '1.0.0'], clientId: 'c-2' });
    await client.waitFor(isResult(1));

    client.request(2, 'createSession', { channel: 'ahp-session:/s1', provider: 'demo' });
    await client.waitFor(isResult(2));

    // The host allocates the chat URI; the session snapshot names it.
    client.request(3, 'subscribe', { channel: 'ahp-session:/s1' });
    const sessionFrame = await client.waitFor(isResult(3));
    const chatUri = (sessionFrame['result'] as { snapshot: { state: { defaultChat: string } } }).snapshot.state
      .defaultChat;
    client.request(4, 'subscribe', { channel: chatUri });
    await client.waitFor(isResult(4));

    client.send({
      jsonrpc: '2.0',
      method: 'dispatchAction',
      params: {
        channel: chatUri,
        clientSeq: 1,
        action: {
          type: 'chat/turnStarted',
          turnId: 't1',
          startedAt: new Date().toISOString(),
          message: { text: 'hello', origin: { kind: 'user' } },
        },
      },
    });

    await client.waitFor(isAction('chat/responsePart'));
    await client.waitFor(isAction('chat/delta'));
    const complete = await client.waitFor(isAction('chat/turnComplete'));
    const turnId = (complete['params'] as { action: { turnId: string } }).action.turnId;
    assert.equal(turnId, 't1');

    const deltas = client.frames
      .filter((frame) => isAction('chat/delta')(frame))
      .map((frame) => (frame['params'] as { action: { content: string } }).action.content)
      .join('');
    assert.equal(deltas, 'Hello from the stub.');

    // The turn is also recorded in the chat state, not only streamed.
    const chat = host.chats().find((entry) => entry.uri === chatUri);
    assert.equal(chat?.state.turns.length, 1, 'the finished turn is kept in the snapshot');
  });

  it('rejects an action for a channel the client is not subscribed to', async () => {
    const client = await TestClient.connect(server.port, TOKEN);
    clients.push(client);
    client.request(1, 'initialize', { protocolVersions: ['1.0.0'], clientId: 'c-3' });
    await client.waitFor(isResult(1));

    client.send({
      jsonrpc: '2.0',
      method: 'dispatchAction',
      params: {
        channel: 'ahp-chat:/missing',
        clientSeq: 1,
        action: { type: 'chat/turnStarted', turnId: 't9', startedAt: new Date().toISOString(), message: { text: 'x' } },
      },
    });

    const frame = await client.waitFor(
      (f) => f['method'] === 'action' && typeof (f['params'] as { rejectionReason?: unknown })?.rejectionReason === 'string',
    );
    assert.match(String((frame['params'] as { rejectionReason: string }).rejectionReason), /Unknown channel/);
  });
});
