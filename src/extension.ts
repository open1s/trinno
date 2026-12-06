import * as vscode from 'vscode';
import { registerChatPanel } from './chat/panel';
import { disposeAgent } from './chat/agent';
import { ensureConfigTemplate } from './chat/settings';
import { registerAgentParticipant } from './chat/participant';
import { initTracing } from '@open1s/ezbos';

const CONFIG_TOML = require('os').homedir() + '/.bos/conf/config.toml';

export function activate(context: vscode.ExtensionContext): void {
  initTracing();
  registerChatPanel(context);

  // Trinno as a VS Code chat agent (Agents window / participant). No-op on
  // builds without the chat API.
  registerAgentParticipant(context);

  context.subscriptions.push(vscode.commands.registerCommand('trinno-chat.openConfig', () => {
    ensureConfigTemplate(CONFIG_TOML);
    void vscode.workspace.openTextDocument(CONFIG_TOML).then(doc => {
      void vscode.window.showTextDocument(doc, { preview: false });
    }, (err: unknown) => {
      void vscode.window.showErrorMessage(`Failed to open config: ${err instanceof Error ? err.message : String(err)}`);
    });
  }));

  context.subscriptions.push({
    dispose() {
      disposeAgent();
    }
  });
}
