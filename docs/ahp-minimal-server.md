# Minimal AHP server for the VS Code Agents window (protocol 1.0.0)

Contract for a *smallest possible* Agent Host Protocol server that the VS Code 1.149
"Agents" window accepts: it connects, lists one agent provider, creates a session,
opens a chat, streams a turn, and shows it read/unread correctly.

Sources of truth used here (both checked, not guessed):

- `@microsoft/agent-host-protocol` 1.1.0 types, unpacked at `/tmp/ahpkg/package/src/types`
  (`common/commands.ts`, `common/actions.ts`, `common/messages.ts`, `channels-root/*`,
  `channels-session/*`, `channels-chat/*`, `version/registry.ts`). Field names below are
  copied from those `.ts` files.
- The client itself: `workbench.desktop.main.js` in VS Code 1.149.0, class
  `AgentHostProtocolClient` (`_applyInitializeResult`, `_hydrateInitializedRootState`,
  `_dispatchRootConfig`, `_observeTurn`, `listSessions`).

Client offers `["1.2.0", "1.0.0", "0.9.0"]` (1.2.0 only behind an experimental flag;
base set is `["1.0.0","0.9.0"]`). We answer `1.0.0`, so every message below must exist
at 1.0.0 — see "Version gating" at the end.

---

## 1. Transport and envelope

- WebSocket carrying JSON-RPC 2.0 objects, one object per text frame.
- **Every** request/notification `params` carries a top-level `channel` URI
  (`ahp-root://`, `ahp-session:/<uuid>`, `ahp-chat:/<uuid>`).
- Server → client state change is a notification:

```json
{"jsonrpc":"2.0","method":"action","params":{
  "channel":"ahp-chat:/c1",
  "action":{"type":"chat/delta","turnId":"t1","partId":"p1","content":"Hi"},
  "serverSeq":7}}
```

- Client → server write is a notification `dispatchAction`
  `{channel, clientSeq, action}`. **The server must echo the action back** as an
  `action` notification carrying `origin:{clientId, clientSeq}`. The client applies its
  own dispatches optimistically and only clears them when the echo arrives
  (confirmed/pending/optimistic reconciliation). A missing echo leaves the UI stuck on
  faded optimistic state.
- To refuse a client action, echo it with `"rejectionReason":"<why>"` instead of applying it.
- `serverSeq` is a single, strictly increasing counter over all channels. A snapshot's
  `fromSeq` is the `serverSeq` at which that snapshot's state is current; every action sent
  after the snapshot must have `serverSeq > fromSeq`.
- `unsubscribe` is a **notification** — never answer it.
- `ping` is a request, `params:{channel:"ahp-root://"}`, result `null`.
- Errors: `{"jsonrpc":"2.0","id":N,"error":{"code":C,"message":"...","data":{...}}}`.
  AHP codes: `-32001` SessionNotFound, `-32002` ProviderNotFound, `-32003`
  SessionAlreadyExists, `-32004` TurnInProgress, `-32005` UnsupportedProtocolVersion,
  `-32007` AuthRequired, `-32008` NotFound, `-32009` PermissionDenied, `-32010`
  AlreadyExists, `-32011` Conflict, `-32012` TcpConnectionOpenFailed.

## 2. Handshake

Client sends (verified call site):

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{
  "channel":"ahp-root://",
  "protocolVersions":["1.2.0","1.0.0","0.9.0"],
  "clientId":"<uuid>",
  "clientInfo":{"name":"Visual Studio Code"},
  "initialSubscriptions":["ahp-root://"]}}
```

Server answers with exactly these fields (`InitializeResult`):

| field | required | notes |
|---|---|---|
| `protocolVersion` | yes | `"1.0.0"` — one of the client's offers |
| `serverSeq` | yes | current counter; snapshot `fromSeq` values come from it |
| `snapshots` | yes | one `Snapshot` per channel in `initialSubscriptions` that has state; array, may be empty |
| `serverInfo` | no | `{name, version?, title?}` |
| `environment` | no | `{pathStyle:"posix"\|"windows"}` — how the client parses host paths |
| `defaultDirectory` | no | `file://` URI used as the starting folder in host file pickers |
| `_meta` | no | client only reads relay keep-alive data from it |

Snapshot shape: `{"resource":"<channel uri>","state":{...},"fromSeq":N}`.

`initialSubscriptions:["ahp-root://"]` means the initialize result **must** contain the
root snapshot: `_hydrateInitializedRootState` feeds only `snapshots[]` into the root
state, so an omitted root snapshot leaves the window with zero agent providers until a
later `subscribe` succeeds.

Version negotiation is server-side selection — there is no separate
`negotiateProtocolVersion` call. Pick the highest offer you support. If none match,
answer `-32005` with `data:{supportedVersions:["1.0.0"]}`; the client then shows
"incompatible" and stops.

After `initialize` the client calls `listSessions` on connect (it uses the result to
register session identities) and again on list refreshes; `subscribe` follows per channel
as the user opens sessions and chats.

## 3. Root channel — `ahp-root://`

`RootState`:

| field | required | content |
|---|---|---|
| `agents` | yes | `AgentInfo[]`; empty array ⇒ no provider to pick a session for |
| `activeSessions` | no | number |
| `terminals` | no | `TerminalInfo[]` (omit) |
| `config` | no | `{schema, values}`; omit unless you really implement config, because the client dispatches config writes on connect |

`AgentInfo` (all four required):

```json
{"provider":"demo",
 "displayName":"Demo Agent",
 "description":"A minimal AHP agent",
 "models":[{"id":"demo-1","provider":"demo","name":"Demo 1"}],
 "capabilities":{}}
```

- `provider` is the id the client later sends in `createSession`.
- `models` is `SessionModelInfo[]`; at minimum `{id, provider, name}`. Give at least one
  or the model picker is empty.
- `capabilities` optional: `{multipleChats:{fork?,sideChat?}, multipleWorkingDirectories:{...}}`.
  Omit or `{}` for one chat per session.

Root actions the server sends: `root/agentsChanged{agents}`, `root/activeSessionsChanged{activeSessions}`,
`root/terminalsChanged{terminals}`, `root/configChanged{config, replace?}`.

Root notifications (**not** actions, no `serverSeq`): `root/sessionAdded{summary}`,
`root/sessionRemoved{session}`, `root/sessionSummaryChanged{session, changes}`,
`root/progress{progressToken, progress, total?, message?}`.

**Client-dispatched root writes.** Immediately after connect `_forwardClientConfig`
dispatches `root/configChanged` several times (telemetry level, terminal auto-approve,
workspace trust, repo-info telemetry, managed-settings permissions), each with
`clientSeq`. Echo these (no state change is fine) or replay them with a
`rejectionReason`; silently dropping them leaves the client's write-ahead queue non-empty.

## 4. Session channel — `ahp-session:/<uuid>`

Canonical flow (spec order, matching what the client does):

1. client picks the session URI, sends `createSession`;
2. client sends `subscribe` for the same URI (may be batched);
3. server creates the session with `lifecycle:"creating"` and returns the snapshot;
4. server finishes agent init and dispatches `session/ready`;
5. server broadcasts `root/sessionAdded` to root subscribers.

`createSession` params: `{channel:"ahp-session:/<uuid>", provider?, workingDirectories?:[uri],
config?, activeClient?, progressToken?}`; result `null`. Errors: `-32002` unknown
provider, `-32003` URI already used. The URI is **client-chosen**.

Simplification that still passes: skip the `creating` phase — answer `createSession` with
`null`, then let the `subscribe` snapshot already carry `lifecycle:"ready"` plus the
default chat. The client only flips its `ready` bit when it observes `lifecycle === "ready"`.

`SessionState` snapshot (required fields only):

```json
{"provider":"demo","title":"New Session","status":33,"lifecycle":"ready",
 "activeClients":[],
 "chats":[{"resource":"ahp-chat:/c1","title":"Chat","status":33,"modifiedAt":"2025-01-01T00:00:00.000Z"}],
 "defaultChat":"ahp-chat:/c1"}
```

- `status` is a **bitmask**, not a string: Idle `1`, Error `2`, InProgress `8`,
  InputNeeded `24`, IsRead `32`, IsArchived `64`. A fresh idle+read session is `33`.
- `chats` is the catalog the client navigates; `defaultChat` is the routing hint for
  "the" chat of the session. Populate both, or handle the client's `createChat`.
- Optional but commonly sent: `activity`, `workingDirectories`, `config`, `changesets`,
  `inputNeeded`, `serverTools`, `customizations`, `_meta`.

`listSessions` → `{"items":[SessionSummary, ...]}` (also accept `limit`/`cursor`, return
optional `nextCursor`). `SessionSummary` required: `resource`, `provider`, `title`,
`status`, `createdAt`, `modifiedAt`; optional `chats[]`, `defaultChat`, `activity`,
`origin`, `project`, `workingDirectories`. The client parses `createdAt`/`modifiedAt` with
`Date.parse` and drops sessions whose `resource` is not a URI.

`createChat` (client → server, channel = session URI): `{channel:"ahp-session:/s1",
chat:"ahp-chat:/c1", initialMessage?, title?, provider?, workingDirectories?}` → `null`,
then dispatch `session/chatAdded{summary}` on the session channel. `disposeSession`
→ `null` + `root/sessionRemoved{session}`.

Session actions the server sends: `session/ready{}`, `session/creationFailed{error}`,
`session/chatAdded{summary}`, `session/chatRemoved{chat}`, `session/chatUpdated{chat,
changes}` (never put `resource`/`provider` in `changes`), `session/chatsReordered{chats}`,
`session/defaultChatChanged{defaultChat?}`, `session/titleChanged{title}`,
`session/activeClientSet{activeClient}`, `session/isReadChanged{isRead}`,
`session/activityChanged{activity}`, `session/inputNeededSet{request}` /
`session/inputNeededRemoved{requestId}`.

## 5. Chat channel — `ahp-chat:/<cid>`

`ChatState` snapshot (required fields only):

```json
{"resource":"ahp-chat:/c1","title":"Chat","status":33,
 "modifiedAt":"2025-01-01T00:00:00.000Z","turns":[]}
```

`subscribe` result is `{"snapshot":{...}}`. Optional: `activeTurn`, `queuedMessages`,
`steeringMessage`, `draft`, `changesets`, `backgroundWork`, `turnsNextCursor`, `_meta`.
ChatState inlines the `ChatSummary` fields; the producer is expected to mirror them into
the session catalog with `session/chatUpdated`.

Turn flow:

1. client dispatches `chat/turnStarted`
   `{turnId, startedAt, message:{text, origin:{kind:"user"}}}`;
2. **echo it** with `origin:{clientId, clientSeq}`;
3. server sends `chat/responsePart` `{turnId, part:{kind:"markdown", id:"p1", content:""}}`;
4. server streams `chat/delta` `{turnId, partId:"p1", content:"..."}` (any number);
5. server ends the turn with `chat/turnComplete` `{turnId, duration:<int ms>}`.

Why step 3 is not optional: the client's chat reducer drops a `chat/delta` whose
`partId` is not already in `activeTurn.responseParts`
(`updateResponsePart` returns the state unchanged when the id is not found). The published
getting-started example omits the part and therefore renders nothing.

Field rules verified in the types:

- `chat/turnStarted.startedAt` is required (ISO string). The client sends its own when the
  user submits; the echo must preserve it.
- `chat/turnComplete.duration` and `chat/turnCancelled.duration` are required numbers in
  milliseconds (negative values are clamped to 0). The reducer recomputes the chat's
  activity bits itself, so no extra "status" action is needed for the open chat.
- Ending actions only apply to the matching `activeTurn.id`; the completed turn moves into
  `turns[]`.
- `chat/error{turnId, duration, part:{kind:"error", ...}}` produces a failed turn.
- Tool calls (optional for a minimal server): `chat/toolCallStart`, `chat/toolCallDelta`,
  `chat/toolCallReady`, `chat/toolCallComplete`; the client resolves confirmations with
  `chat/toolCallConfirmed{approved, confirmed|reason}`.

Client dispatches that the server must accept or reject, even if it ignores them:
`chat/draftChanged`, `chat/pendingMessageSet`, `chat/pendingMessageRemoved`,
`chat/queuedMessagesReordered`, `chat/isReadChanged`, `chat/isArchivedChanged`,
`chat/turnStarted`, `chat/turnCancelled{duration:0}`, `chat/turnResume`,
`chat/truncated`, `chat/toolCallConfirmed`, `session/isReadChanged`, `root/configChanged`.

## 6. Happy path, wire level

Session creation, as the real client does it (the transcript below starts after it):
`createSession{"channel":"ahp-session:/s1","provider":"demo"}` → `null` →
`subscribe{"channel":"ahp-session:/s1"}` → session snapshot (`lifecycle:"ready"`,
`chats:[…]`, `defaultChat:"ahp-chat:/c1"`) → `subscribe{"channel":"ahp-chat:/c1"}`.

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"channel":"ahp-root://","protocolVersions":["1.2.0","1.0.0","0.9.0"],"clientId":"c-1","initialSubscriptions":["ahp-root://"]}}
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"1.0.0","serverSeq":3,"serverInfo":{"name":"demo-host","version":"0.1.0"},"environment":{"pathStyle":"posix"},"defaultDirectory":"file:///home/me","snapshots":[{"resource":"ahp-root://","state":{"agents":[{"provider":"demo","displayName":"Demo Agent","description":"A minimal AHP agent","models":[{"id":"demo-1","provider":"demo","name":"Demo 1"}]}],"activeSessions":0},"fromSeq":3}]}}
{"jsonrpc":"2.0","id":2,"method":"listSessions","params":{"channel":"ahp-root://"}}
{"jsonrpc":"2.0","id":2,"result":{"items":[]}}
{"jsonrpc":"2.0","id":3,"method":"subscribe","params":{"channel":"ahp-chat:/c1"}}
{"jsonrpc":"2.0","id":3,"result":{"snapshot":{"resource":"ahp-chat:/c1","state":{"resource":"ahp-chat:/c1","title":"Chat","status":33,"modifiedAt":"2025-01-01T00:00:00.000Z","turns":[]},"fromSeq":3}}}
{"jsonrpc":"2.0","method":"dispatchAction","params":{"channel":"ahp-chat:/c1","clientSeq":1,"action":{"type":"chat/turnStarted","turnId":"t1","startedAt":"2025-01-01T00:00:01.000Z","message":{"text":"hello","origin":{"kind":"user"}}}}}
{"jsonrpc":"2.0","method":"action","params":{"channel":"ahp-chat:/c1","action":{"type":"chat/turnStarted","turnId":"t1","startedAt":"2025-01-01T00:00:01.000Z","message":{"text":"hello","origin":{"kind":"user"}}},"serverSeq":4,"origin":{"clientId":"c-1","clientSeq":1}}}
{"jsonrpc":"2.0","method":"action","params":{"channel":"ahp-chat:/c1","action":{"type":"chat/responsePart","turnId":"t1","part":{"kind":"markdown","id":"p1","content":""}},"serverSeq":5}}
{"jsonrpc":"2.0","method":"action","params":{"channel":"ahp-chat:/c1","action":{"type":"chat/delta","turnId":"t1","partId":"p1","content":"Hello"},"serverSeq":6}}
{"jsonrpc":"2.0","method":"action","params":{"channel":"ahp-chat:/c1","action":{"type":"chat/delta","turnId":"t1","partId":"p1","content":" from the demo agent."},"serverSeq":7}}
{"jsonrpc":"2.0","method":"action","params":{"channel":"ahp-chat:/c1","action":{"type":"chat/turnComplete","turnId":"t1","duration":1200},"serverSeq":8}}
```

## 7. Reconnect

The client sends `reconnect` with `{channel:"ahp-root://", clientId, lastSeenServerSeq,
subscriptions:[...]}`. The easy, compliant answer is the snapshot form — no replay buffer
needed:

```json
{"jsonrpc":"2.0","id":9,"result":{"type":"snapshot","snapshots":[{"resource":"ahp-root://","state":{"agents":[],"activeSessions":0},"fromSeq":8}]}}
```

Returning an error makes the client re-`initialize` from scratch, which also works but
drops the user's place.

## 8. Version gating and other traps

- Do not send anything newer than 1.0.0 while negotiating 1.0.0. In particular
  `chat/configChanged` and `chat/moved` are 1.1.0, and `channel/snapshot`,
  `channel/frame`, `channel/credit` (windowed delivery) are 1.1.0. Check
  `ACTION_INTRODUCED_IN` / `NOTIFICATION_INTRODUCED_IN` in
  `version/registry.ts` before adding an action.
- `snapshots` must be an array even when there is nothing to send.
- Send actions only for channels the client currently subscribes to; remember
  `unsubscribe` (notification) and drop the subscription.
- Do not reply to `unsubscribe`; reply to `ping` with `null`.
- A snapshot's `state` for a chat must include `resource`, `title`, `status`,
  `modifiedAt`, `turns`; for a session `provider`, `title`, `status`, `lifecycle`,
  `activeClients`, `chats`; for root `agents`.
- `session/chatUpdated.changes` must not carry `resource` or `provider`.
- Aggregate status upward: when a chat's turn starts/ends, mirror it with
  `session/chatUpdated{changes:{status, modifiedAt}}` and
  `root/sessionSummaryChanged{session, changes:{status, modifiedAt}}` so the session list
  matches the open chat.
- `workingDirectories` in `createSession` are `file://` URIs; a server that ignores them
  still satisfies the client.
- A channel whose state has no fields may be omitted from snapshots; for root, session and
  chat always send it.

## 9. Minimum viable surface (checklist)

| request / notification | direction | minimal reply |
|---|---|---|
| `initialize` | C→S | result with root snapshot |
| `listSessions` | C→S | `{items: []}` |
| `createSession` | C→S | `null` |
| `subscribe` | C→S | `{snapshot}` |
| `unsubscribe` | C→S (notif) | nothing |
| `dispatchAction` | C→S (notif) | echo as `action` (or with `rejectionReason`) |
| `createChat` / `disposeChat` | C→S | `null` |
| `disposeSession` | C→S | `null` + `root/sessionRemoved` |
| `ping` | C→S | `null` |
| `reconnect` | C→S | `{type:"snapshot", snapshots:[...]}` |
| `fetchTurns` | C→S | `{}` |
| `action` | S→C | state changes |
| `root/sessionAdded`, `root/sessionRemoved`, `root/sessionSummaryChanged` | S→C | session list upkeep |

## 10. Getting listed in the Agents window

A server that answers the protocol correctly still never appears until the
window knows its address. Two facts, both observed on VS Code 1.149.0, decide
how that has to happen:

- **The window's extension host loads only built-in extensions.** A VSIX
  extension never activates in that workbench, so `vscode.chat.registerRemoteAgentHost`
  cannot be called from there — self-registration only works when the extension
  runs in a window that allows the proposed API
  (`--enable-proposed-api <publisher>.<name>`).
- **The list is the user setting `chat.remoteAgentHosts`**, the same array
  *Add Remote Agent Host…* appends to. It is not registered as a settable
  configuration in a plain window, so `WorkspaceConfiguration.update` fails
  with *"not a registered configuration"*; the file has to be edited as text.

The entry, as the client validates it:

```jsonc
"chat.remoteAgentHosts": [
  { "label": "Trinno", "address": "ws://127.0.0.1:8737", "token": "<per-install>" }
]
```

`chat.remoteAgentHostsEnabled` must be `true` (the picker writes it), and the
token is the one the host also accepts as `?tkn=`.

Practical shape of a registration command:

1. Confirm with the user — it edits a file the user owns.
2. Read `<userData>/User/settings.json` as text, strip `//` and `/* */`
   comments and trailing commas with a tolerant parser, then splice the entry
   in by hand so every other host, comment and formatting choice survives.
3. If the file cannot be parsed, do nothing and say so; a corrupted
   `settings.json` costs the user all their settings.
4. Removal deletes only entries whose address matches this host — never the
   whole array.

Verify without the window: `ws://127.0.0.1:8737?tkn=…` answers `initialize` with
`["1.0.0"]`. Verify in the window: reopen it and the agent appears in the picker.

## Keeping the host reachable

A host that runs inside the extension host stops answering when the last editor
window closes, and the Agents window then lists an agent it cannot dial. The
login service (`src/bos/infrastructure/ahp/service.ts`) is what keeps it up:
launchd on macOS, a systemd user unit on Linux, both running the stable
`~/.bos/agent-host/standalone.js` launcher, which activation repoints at the
running extension version. While it is installed it owns the address — a window
does not bind a second port or rewrite `chat.remoteAgentHosts`.

Reproduce the handshake against a throwaway host, without touching the user's
settings:

```bash
node scripts/probe-ahp-handshake.cjs
```

`publishSettings: false` is what keeps such a host out of `settings.json`; a
published address that dies with the probe would point the Agents window at a
dead socket.
