import * as vscode from 'vscode';
import * as os from 'os';
import { registerChatPanel } from './chat/panel';
import { disposeAgent } from './chat/agent';
import { ensureConfigTemplate } from './chat/settings';
import { registerAgentParticipant } from './chat/participant';
import { initTracing } from '@open1s/ezbos';
import {
  promptAgentHostService,
  registerAgentHostCommands,
  startAgentHost,
  stopAgentHost,
} from './bos/infrastructure/ahp';
import { createModuleLogger } from './bos/infrastructure/logging/logger';

const CONFIG_TOML = os.homedir() + '/.bos/conf/config.toml';
const log = createModuleLogger('extension');

export function activate(context: vscode.ExtensionContext): void {
  log.info({
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    nodeVersion: process.version,
    vscodeVersion: vscode.version,
    extensionMode: context.extensionMode,
  }, 'activating Trinno');

  log.info('initializing tracing');
  initTracing();
  log.info('registering chat panel');
  registerChatPanel(context);

  // Trinno as a VS Code chat agent (Agents window / participant). No-op on
  // builds without the chat API.
  registerAgentParticipant(context);

  // Trinno as an AHP agent host, so the Agents window can list and drive it
  // directly. Failure here must not take the extension down: the side panel is
  // still fully usable without a listening socket.
  registerAgentHostCommands(context);
  void startAgentHost(context).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    log.warn({ error: message }, 'agent host did not start');
    void vscode.window.showWarningMessage(`Trinno agent host did not start: ${message}`);
  });
  // The login service is what keeps the host reachable from the Agents window
  // with no Trinno window open; ask once, never again for the same version.
  void promptAgentHostService(context).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    log.warn({ error: message }, 'agent host service prompt failed');
  });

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
      void stopAgentHost();
      disposeAgent();
    }
  });
  log.info('Trinno activation completed');
}
