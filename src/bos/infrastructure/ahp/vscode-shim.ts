/**
 * A stand-in for the `vscode` module, so the agent host can run without an
 * extension host.
 *
 * The Trinno worker and its config loader need almost nothing from VS Code, but
 * the modules they are reached through (`chat/agent` → `chat/settings`,
 * `chat/auto_context`) do `require('vscode')` at load time and read a handful of
 * editor-state properties while building a turn. Outside a window those reads
 * must answer "there is no editor here" instead of throwing, or a background
 * host could never finish a turn.
 *
 * The surface below is exactly what a real turn touches (measured by running one
 * with a logging proxy): `window.activeTextEditor`, `window.tabGroups.all`,
 * `workspace.textDocuments`, `workspace.workspaceFolders`,
 * `workspace.getWorkspaceFolder`, `workspace.getConfiguration`, plus the few
 * constructors used at module load. Anything else resolves to `undefined` — the
 * same shape as an API that is genuinely absent — so callers take their own
 * fallback path instead of crashing.
 */
import * as nodePath from 'node:path';
import { pathToFileURL } from 'node:url';

export interface ShimOptions {
  /** Directories to report as the open workspace. Omit for "no folder open". */
  readonly workspaceFolders?: readonly string[];
  /** Where unknown API reads are reported, for debugging. */
  readonly log?: (message: string, detail?: unknown) => void;
}

type AnyRecord = Record<string, unknown>;

const noopDisposable = (): { dispose: () => void } => ({ dispose: () => undefined });

function fileUri(fsPath: string): AnyRecord {
  const path = nodePath.resolve(fsPath);
  return {
    scheme: 'file',
    authority: '',
    path,
    fsPath: path,
    query: '',
    fragment: '',
    toString: () => pathToFileURL(path).toString(),
    with: (change: AnyRecord) => fileUri(typeof change.path === 'string' ? change.path : path),
  };
}

function configuration(): AnyRecord {
  return {
    get: <T>(_key: string, fallback?: T): T | undefined => fallback,
    has: () => false,
    inspect: () => undefined,
    update: async () => undefined,
  };
}

/**
 * The `vscode` object a headless host sees.
 *
 * Exported separately from {@link installVscodeShim} so a test can assert the
 * shape without touching the module loader.
 */
export function createVscodeShim(options: ShimOptions = {}): AnyRecord {
  const folders = (options.workspaceFolders ?? []).map((fsPath) => ({
    uri: fileUri(fsPath),
    name: nodePath.basename(fsPath),
    index: 0,
  }));

  class EventEmitter<T> {
    private readonly listeners: Array<(value: T) => void> = [];
    readonly event = (listener: (value: T) => void) => {
      this.listeners.push(listener);
      return noopDisposable();
    };
    fire(value: T): void {
      for (const listener of this.listeners) listener(value);
    }
    dispose(): void {
      this.listeners.length = 0;
    }
  }

  class Disposable {
    constructor(private readonly callOnDispose?: () => void) {}
    dispose(): void {
      this.callOnDispose?.();
    }
    static from(...items: Array<{ dispose(): void }>): { dispose(): void } {
      return { dispose: () => items.forEach((item) => item.dispose()) };
    }
  }

  class Position {
    constructor(readonly line: number, readonly character: number) {}
  }

  class Range {
    readonly start: Position;
    readonly end: Position;
    constructor(start: Position | number, end?: Position | number) {
      this.start = start instanceof Position ? start : new Position(start, 0);
      this.end = end instanceof Position ? end : new Position(end ?? 0, 0);
    }
  }

  class ThemeIcon {
    constructor(readonly id: string, readonly color?: unknown) {}
  }

  class CancellationTokenSource {
    readonly token = { isCancellationRequested: false, onCancellationRequested: () => noopDisposable() };
    cancel(): void {
      /* nothing runs here to cancel */
    }
    dispose(): void {
      /* nothing to release */
    }
  }

  const output = (): AnyRecord => ({
    append: () => undefined,
    appendLine: () => undefined,
    clear: () => undefined,
    show: () => undefined,
    hide: () => undefined,
    replace: () => undefined,
    dispose: () => undefined,
  });

  const shim: AnyRecord = {
    __esModule: true,
    version: '0.0.0-headless',
    Uri: {
      file: fileUri,
      parse: (value: string) => {
        try {
          const url = new URL(value);
          return nodePath.isAbsolute(url.pathname) ? fileUri(decodeURIComponent(url.pathname)) : fileUri('.');
        } catch {
          return fileUri(value);
        }
      },
      joinPath: (base: AnyRecord, ...parts: string[]) =>
        fileUri(nodePath.join(String(base.fsPath ?? '.'), ...parts)),
    },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    NotebookCellKind: { Code: 1, Markup: 2 },
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    EventEmitter,
    Disposable,
    Position,
    Range,
    ThemeIcon,
    CancellationTokenSource,
    workspace: {
      workspaceFolders: folders.length > 0 ? folders : undefined,
      rootPath: (options.workspaceFolders ?? [])[0],
      name: undefined,
      textDocuments: [],
      notebookDocuments: [],
      getConfiguration: () => configuration(),
      getWorkspaceFolder: () => undefined,
      openTextDocument: async () => undefined,
      asRelativePath: (value: unknown) => String(value),
      updateWorkspaceFolders: () => true,
      onDidChangeConfiguration: () => noopDisposable(),
      onDidOpenTextDocument: () => noopDisposable(),
      onDidChangeWorkspaceFolders: () => noopDisposable(),
      onDidSaveTextDocument: () => noopDisposable(),
      fs: { readFile: async () => Buffer.alloc(0), writeFile: async () => undefined, stat: async () => ({}) },
    },
    window: {
      activeTextEditor: undefined,
      activeNotebookEditor: undefined,
      visibleTextEditors: [],
      terminals: [],
      tabGroups: { all: [], onDidChangeTabs: () => noopDisposable(), onDidChangeTabGroups: () => noopDisposable() },
      showInformationMessage: async () => undefined,
      showWarningMessage: async () => undefined,
      showErrorMessage: async () => undefined,
      showQuickPick: async () => undefined,
      showInputBox: async () => undefined,
      showOpenDialog: async () => undefined,
      showSaveDialog: async () => undefined,
      showTextDocument: async () => undefined,
      createOutputChannel: output,
      createStatusBarItem: () => ({ text: '', show: () => undefined, hide: () => undefined, dispose: () => undefined }),
      createTerminal: () => ({ sendText: () => undefined, show: () => undefined, dispose: () => undefined }),
      createWebviewPanel: () => {
        throw new Error('the background Trinno agent host has no window to show a webview in');
      },
      withProgress: async (_options: unknown, task: (progress: AnyRecord, token: unknown) => unknown) =>
        task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: () => noopDisposable() }),
      onDidChangeActiveTextEditor: () => noopDisposable(),
      registerWebviewViewProvider: () => noopDisposable(),
    },
    commands: {
      registerCommand: () => noopDisposable(),
      registerTextEditorCommand: () => noopDisposable(),
      executeCommand: async () => undefined,
      getCommands: async () => [],
    },
    languages: { registerCodeActionsProvider: () => noopDisposable() },
    tasks: { registerTaskProvider: () => noopDisposable() },
    authentication: { getSession: async () => undefined },
    env: {
      appName: 'Trinno agent host',
      machineId: 'headless',
      language: 'en',
      clipboard: { readText: async () => '', writeText: async () => undefined },
      openExternal: async () => false,
    },
    chat: {},
    lm: { selectChatModels: async () => [] },
  };

  const log = options.log;
  if (!log) return shim;

  // Report unknown reads instead of dying somewhere deep in a turn.
  return new Proxy(shim, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (value === undefined && typeof property === 'string' && !(property in target)) {
        log(`headless vscode shim: ${property} is not implemented`, undefined);
      }
      return value;
    },
  });
}

/**
 * Make `require('vscode')` resolve to {@link createVscodeShim} in this process.
 *
 * Must run before the first module that imports `vscode` is loaded, so the
 * background entry point calls it at the top of the file, before requiring the
 * worker bridge.
 */
export function installVscodeShim(options: ShimOptions = {}): AnyRecord {
  const shim = createVscodeShim(options);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Module = require('node:module') as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const original = Module._load;
  if ((original as unknown as { __trinnoShim?: boolean }).__trinnoShim) return shim;
  const patched = function (this: unknown, request: string, parent: unknown, isMain: boolean): unknown {
    if (request === 'vscode') return shim;
    return original.call(this, request, parent, isMain);
  } as unknown as { (request: string, parent: unknown, isMain: boolean): unknown; __trinnoShim?: boolean };
  patched.__trinnoShim = true;
  Module._load = patched;
  return shim;
}
