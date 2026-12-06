/**
 * WebSocket transport for Trinno's AHP agent host.
 *
 * VS Code's "Add Remote Agent Host…" connects to a `ws://` endpoint and speaks
 * AHP over it, one JSON-RPC object per text frame. This module owns only the
 * socket: framing stays in {@link AhpHost}, so the protocol is testable without
 * a network.
 *
 * The listener binds to loopback by default. A connection token, when set, is
 * accepted from any of the places a client can put one — `Authorization`
 * header, query parameter, or negotiated subprotocol — because the client
 * controls that handshake and a single hard-coded location would fail silently.
 */
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AhpHost } from './host';
import type { JsonRpcMessage } from './protocol';

export interface AhpWebSocketOptions {
  /** Interface to bind; defaults to loopback. */
  host?: string;
  /** Port to bind; 0 asks the OS for a free one. */
  port?: number;
  /** When set, a client that presents a token must present this one. */
  token?: string;
  /** Reject clients that present no token at all. Defaults to false. */
  requireToken?: boolean;
  /** Seconds between keep-alive pings; 0 disables. */
  heartbeatSeconds?: number;
  log?: (message: string, detail?: unknown) => void;
}

export interface RunningAhpWebSocketServer {
  readonly url: string;
  readonly host: string;
  readonly port: number;
  /** Live client count. */
  clients(): number;
  close(): Promise<void>;
}

// `tkn` is the name the VS Code chat client appends to the dial URL; the
// others are what a hand-written URL or a proxy tends to carry.
const TOKEN_PARAMS = ['tkn', 'token', 'access_token', 'connectionToken', 'connection_token'];

/** Tokens offered by a handshake request, in the places clients put them. */
export function presentedTokens(request: IncomingMessage): string[] {
  const found: string[] = [];

  const authorization = request.headers.authorization;
  if (typeof authorization === 'string' && authorization.trim().length > 0) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    found.push(match ? (match[1] as string).trim() : authorization.trim());
  }

  const protocol = request.headers['sec-websocket-protocol'];
  if (typeof protocol === 'string') {
    for (const entry of protocol.split(',')) {
      const trimmed = entry.trim();
      if (trimmed.length > 0) found.push(trimmed);
    }
  }

  const url = request.url ?? '';
  const queryStart = url.indexOf('?');
  if (queryStart >= 0) {
    const params = new URLSearchParams(url.slice(queryStart + 1));
    for (const name of TOKEN_PARAMS) {
      const value = params.get(name);
      if (value && value.length > 0) found.push(value);
    }
  }

  return found;
}

/** Whether a handshake may proceed under the configured token policy. */
export function authorize(request: IncomingMessage, token: string | undefined, requireToken: boolean): boolean {
  if (!token) return true;
  const offered = presentedTokens(request);
  if (offered.includes(token)) return true;
  return !requireToken && offered.length === 0;
}

export function startAhpWebSocketServer(
  host: AhpHost,
  options: AhpWebSocketOptions = {},
): Promise<RunningAhpWebSocketServer> {
  const bindHost = options.host ?? '127.0.0.1';
  const log = options.log ?? (() => undefined);

  const server = new WebSocketServer({
    host: bindHost,
    port: options.port ?? 0,
    // Echo the client's first subprotocol so a browser-style client completes
    // the handshake; VS Code's transport passes its token here.
    handleProtocols: (protocols) => {
      const first = [...protocols][0];
      return first ?? false;
    },
    verifyClient: (info, done) => {
      if (authorize(info.req, options.token, options.requireToken === true)) {
        done(true);
        return;
      }
      log('websocket handshake rejected', { address: info.req.socket.remoteAddress });
      done(false, 401, 'Unauthorized');
    },
  });

  const sockets = new Set<WebSocket>();

  server.on('connection', (socket: WebSocket, request: IncomingMessage) => {
    sockets.add(socket);
    const connection = host.connect({
      send: (message: JsonRpcMessage) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
      },
      close: () => socket.close(),
    });
    log('client connected', { clientId: connection.clientId, address: request.socket.remoteAddress });

    // Keep-alive: an idle socket to a closed Agents window would otherwise stay
    // half-open and the host would keep streaming into it.
    let alive = true;
    const heartbeatSeconds = options.heartbeatSeconds ?? 30;
    const timer =
      heartbeatSeconds > 0
        ? setInterval(() => {
            if (!alive) {
              socket.terminate();
              return;
            }
            alive = false;
            try {
              socket.ping();
            } catch {
              socket.terminate();
            }
          }, heartbeatSeconds * 1000)
        : undefined;
    socket.on('pong', () => {
      alive = true;
    });

    socket.on('message', (data: unknown) => {
      alive = true;
      const text = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
      void host.handleRaw(connection, text);
    });
    socket.on('error', (error: Error) => log('socket error', { error: error.message }));
    socket.on('close', () => {
      if (timer) clearInterval(timer);
      sockets.delete(socket);
      host.disconnect(connection);
      log('client disconnected', { clientId: connection.clientId });
    });
  });

  return new Promise<RunningAhpWebSocketServer>((resolve, reject) => {
    let settled = false;
    server.once('error', (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    server.once('listening', () => {
      if (settled) return;
      settled = true;
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : (options.port ?? 0);
      resolve({
        url: `ws://${bindHost}:${port}/`,
        host: bindHost,
        port,
        clients: () => sockets.size,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) {
              try {
                socket.close();
              } catch {
                socket.terminate();
              }
            }
            sockets.clear();
            server.close(() => done());
          }),
      });
    });
  });
}

/** Unused import guard for transports built on a raw duplex stream. */
export type AhpDuplex = Duplex;
