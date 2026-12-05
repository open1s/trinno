/**
 * Extension-host half of automatic context injection.
 *
 * Only the VS Code host knows what the user is looking at (active editor,
 * cursor, selection, open tabs, notebook cells), so this module snapshots that
 * and hands it to the worker as one compact string. The worker wraps it in the
 * `<auto_context>` block together with the environment data it can read itself
 * (git state, project instructions, workspace layout) — see
 * src/bos/infrastructure/context/auto_context.ts.
 *
 * Both halves are rebuilt per turn: the agent is reused across messages, so
 * anything cached into the system prompt would describe the first turn forever.
 */
import * as vscode from 'vscode';
import { extractNotebookContext, formatContextForPrompt } from './context';
import { getChatConfig } from './settings';

export interface EditorSnapshot {
  /** Workspace-relative path of the focused file, or null when nothing is focused. */
  filePath: string | null;
  language: string | null;
  lineCount: number;
  /** 1-based cursor line. */
  cursorLine: number | null;
  /** 1-based first/last line of the selection, when there is one. */
  selectionRange: [number, number] | null;
  /** Capped text of the selection. */
  selectionText: string | null;
  isDirty: boolean;
  openFiles: string[];
  workspaceFolders: string[];
}

const MAX_OPEN_FILES = 15;

function relativePath(uri: vscode.Uri): string {
  try {
    if (vscode.workspace.getWorkspaceFolder(uri)) {
      return vscode.workspace.asRelativePath(uri, false);
    }
  } catch { /* fall through to the absolute path */ }
  return uri.fsPath;
}

function collectOpenFiles(): string[] {
  const files: string[] = [];
  const remember = (uri: vscode.Uri | undefined): boolean => {
    if (!uri || uri.scheme !== 'file') return false;
    const rel = relativePath(uri);
    if (!files.includes(rel)) files.push(rel);
    return files.length >= MAX_OPEN_FILES;
  };

  // Tab groups are the honest answer ("what is open"), but the API is newer than
  // some hosts we run in, so both sources are probed defensively.
  try {
    const groups = (vscode.window as { tabGroups?: { all?: unknown } }).tabGroups?.all;
    if (Array.isArray(groups)) {
      for (const group of groups) {
        const tabs = (group as { tabs?: unknown }).tabs;
        if (!Array.isArray(tabs)) continue;
        for (const tab of tabs) {
          const input = (tab as { input?: { uri?: vscode.Uri } }).input;
          if (remember(input?.uri)) return files;
        }
      }
      return files;
    }
  } catch { /* fall through to open documents */ }

  try {
    const documents = (vscode.workspace as { textDocuments?: unknown }).textDocuments;
    if (Array.isArray(documents)) {
      for (const doc of documents as Array<{ uri?: vscode.Uri }>) {
        if (remember(doc.uri)) return files;
      }
    }
  } catch { /* no document list available */ }

  return files;
}

export function collectEditorSnapshot(maxSelectionChars = 1500): EditorSnapshot {
  const folders = (vscode.workspace as { workspaceFolders?: readonly vscode.WorkspaceFolder[] })
    .workspaceFolders ?? [];
  const workspaceFolders = folders.map(f => f.name);
  const openFiles = collectOpenFiles();

  const editor = (vscode.window as { activeTextEditor?: vscode.TextEditor }).activeTextEditor;
  if (!editor) {
    return {
      filePath: null,
      language: null,
      lineCount: 0,
      cursorLine: null,
      selectionRange: null,
      selectionText: null,
      isDirty: false,
      openFiles,
      workspaceFolders,
    };
  }

  const document = editor.document;
  const selection = editor.selection;
  const hasSelection = !selection.isEmpty;
  let selectionText: string | null = null;
  if (hasSelection) {
    const raw = document.getText(selection);
    selectionText = raw.length > maxSelectionChars
      ? `${raw.slice(0, maxSelectionChars)}\n… (truncated)`
      : raw;
  }

  return {
    filePath: relativePath(document.uri),
    language: document.languageId,
    lineCount: document.lineCount,
    cursorLine: selection.active.line + 1,
    selectionRange: hasSelection ? [selection.start.line + 1, selection.end.line + 1] : null,
    selectionText,
    isDirty: document.isDirty,
    openFiles,
    workspaceFolders,
  };
}

/** Compact markdown for the editor snapshot; '' when nothing is open. */
export function formatEditorSnapshot(snapshot: EditorSnapshot): string {
  const lines: string[] = [];

  if (snapshot.workspaceFolders.length > 0) {
    lines.push(`Workspace folder(s): ${snapshot.workspaceFolders.join(', ')}`);
  }

  if (!snapshot.filePath) {
    lines.push('Active editor: none');
  } else {
    const dirty = snapshot.isDirty ? ' (unsaved changes)' : '';
    lines.push(`Active editor: ${snapshot.filePath} [${snapshot.language ?? 'text'}, ${snapshot.lineCount} lines]${dirty}`);
    if (snapshot.cursorLine !== null) lines.push(`Cursor: line ${snapshot.cursorLine}`);
    if (snapshot.selectionRange) {
      const [start, end] = snapshot.selectionRange;
      lines.push(`Selection: lines ${start}-${end}`);
    }
    if (snapshot.selectionText) {
      const language = snapshot.language ?? 'text';
      lines.push('```' + language);
      lines.push(snapshot.selectionText);
      lines.push('```');
    }
  }

  if (snapshot.openFiles.length > 0) {
    lines.push(`Open files: ${snapshot.openFiles.join(', ')}`);
  }

  return lines.join('\n').trim();
}

export interface ExtensionContextOptions {
  /** Char cap for the whole extension-side context. */
  maxChars?: number;
  /** Char cap for the selected text. */
  maxSelectionChars?: number;
}

/**
 * Build the extension-side context string for one chat turn.
 *
 * Returns null when `[context] auto_inject = false`, which is the single switch
 * that turns the whole feature off — the worker honours the same key.
 */
export function buildExtensionContext(options: ExtensionContextOptions = {}): string | null {
  const config = getChatConfig();
  const contextConfig = (config as { context?: Record<string, unknown> }).context ?? {};
  if (contextConfig['auto_inject'] === false) return null;

  const maxChars = options.maxChars ?? 4000;
  const sections: string[] = [];

  const editor = formatEditorSnapshot(collectEditorSnapshot(options.maxSelectionChars ?? 1500));
  if (editor) sections.push(editor);

  const notebookEditor = (vscode.window as { activeNotebookEditor?: unknown }).activeNotebookEditor;
  if (notebookEditor) {
    try {
      const notebook = formatContextForPrompt(extractNotebookContext());
      if (notebook) sections.push(notebook);
    } catch { /* notebook context is optional */ }
  }

  if (sections.length === 0) return null;

  const text = sections.join('\n\n');
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 16).trimEnd()}\n… (truncated)`;
}
