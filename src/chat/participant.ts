/**
 * Trinno as a first-class VS Code agent.
 *
 * `contributes.chatSessions` (package.json) publishes the `trinno` session type,
 * which is what makes Trinno selectable in the Agents window / chat agent
 * picker next to Copilot, Claude and Codex. VS Code registers that session type
 * as a dynamic chat agent, and this module attaches the implementation to it
 * with the stable `chat.createChatParticipant` API — the main-thread guard
 * accepts a participant whose id matches a declared chat session type, so no
 * proposed API is needed.
 *
 * Turns are served by the same worker transport the sidebar panel uses
 * (`chat/agent.ts`), so tools, skills, slash commands and the research
 * pipeline behave identically in both surfaces.
 */
import * as vscode from 'vscode';

import { createModuleLogger } from '../bos/infrastructure/logging/logger';
import {
  type ApprovalCallback,
  cancelGeneration,
  sendMessage,
  sendSetWorkspaceRoot,
  sendSlashRequest,
  sendToolApproval,
  setFallbackApprovalUiCallback,
} from './agent';
import { conversationSessionId, createTurnStream, type StreamStep } from './agent_stream';
import type { ExtToWebViewMessage } from './messages';

const log = createModuleLogger('agent-participant');

/** Must match `contributes.chatSessions[].type` and `[].name` in package.json. */
export const PARTICIPANT_ID = 'trinno';

function applySteps(stream: vscode.ChatResponseStream, steps: readonly StreamStep[]): void {
  for (const step of steps) {
    if (step.kind === 'markdown') stream.markdown(step.text);
    else stream.progress(step.text);
  }
}

/** Tool approvals in the agent window: modal prompt, routed back to the worker. */
const requestToolApproval: ApprovalCallback = (id, toolName, args, metadata) => {
  const risk = metadata?.dangerous ? 'dangerous tool' : 'tool';
  const detail = metadata?.description ? `\n\n${metadata.description}` : '';
  const argPreview = Object.keys(args ?? {}).length > 0 ? `\n\nArguments: ${JSON.stringify(args).slice(0, 400)}` : '';
  void vscode.window
    .showWarningMessage(
      `Trinno wants to run the ${risk} "${toolName}".${detail}${argPreview}`,
      { modal: true },
      'Approve',
      'Reject',
    )
    .then(choice => sendToolApproval(id, choice === 'Approve'));
};
function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

const handler: vscode.ChatRequestHandler = async (request, chatContext, stream, token) => {
  const prompt = (request.prompt ?? '').trim();
  const command = request.command?.trim();
  if (!prompt && !command) {
    stream.markdown('Ask Trinno a research question, or use a slash command such as `/search` or `/ariz`.');
    return {};
  }

  const historyPrompts = chatContext.history
    .filter((turn): turn is vscode.ChatRequestTurn => 'prompt' in turn)
    .map(turn => turn.prompt);
  const sessionId = conversationSessionId(historyPrompts, prompt);
  const messageId = `agent_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const turn = createTurnStream();
  const root = workspaceRoot();

  const onToken = (msg: ExtToWebViewMessage): void => {
    if (msg.type !== 'token') return;
    applySteps(stream, turn.push({
      tokenType: msg.tokenType,
      text: msg.text ?? '',
      ...(msg.promptTokens !== undefined ? { promptTokens: msg.promptTokens } : {}),
      ...(msg.completionTokens !== undefined ? { completionTokens: msg.completionTokens } : {}),
    }));
  };

  const finished = new Promise<void>(resolve => {
    const done = (): void => {
      applySteps(stream, turn.end());
      resolve();
    };
    const fail = (err: string): void => {
      applySteps(stream, turn.end());
      stream.markdown(`\n\n**Trinno error:** ${err}`);
      resolve();
    };

    const cancellation = token.onCancellationRequested(() => {
      cancelGeneration(messageId);
      applySteps(stream, turn.end());
      stream.markdown('\n\n_Stopped._');
      resolve();
    });

    void (async () => {
      try {
        if (root) await sendSetWorkspaceRoot(root).catch(() => { /* best-effort priming */ });
        if (command) {
          const slashText = prompt ? `/${command} ${prompt}` : `/${command}`;
          await sendSlashRequest(messageId, slashText, onToken, () => { cancellation.dispose(); done(); }, fail, undefined, root);
          return;
        }
        await sendMessage(
          messageId,
          prompt,
          onToken,
          () => { cancellation.dispose(); done(); },
          err => { cancellation.dispose(); fail(err); },
          undefined, // approvals flow through the module-level fallback handler
          undefined,
          undefined,
          sessionId,
          undefined,
          undefined,
          undefined,
          undefined,
          root,
        );
      } catch (err) {
        cancellation.dispose();
        fail(err instanceof Error ? err.message : String(err));
      }
    })();
  });

  await finished;
  log.debug({ sessionId, command, promptLength: prompt.length }, 'agent turn completed');
  return {};
};

/**
 * Register Trinno as a chat participant / agent.
 *
 * Returns undefined when the running VS Code build has no chat API (for
 * example a bare install without the chat view); the sidebar panel keeps
 * working in that case.
 */
export function registerAgentParticipant(context: vscode.ExtensionContext): vscode.ChatParticipant | undefined {
  const chat = (vscode as unknown as { chat?: typeof vscode.chat }).chat;
  if (!chat || typeof chat.createChatParticipant !== 'function') {
    log.warn('chat API unavailable — Trinno runs in the sidebar panel only');
    return undefined;
  }

  let participant: vscode.ChatParticipant;
  try {
    participant = chat.createChatParticipant(PARTICIPANT_ID, handler);
  } catch (err) {
    // Thrown when the id is neither a declared chat session type nor a
    // declared chat participant — i.e. package.json lost its contribution.
    log.error({ err }, 'failed to register Trinno as a chat agent');
    return undefined;
  }

  participant.iconPath = new vscode.ThemeIcon('beaker');
  context.subscriptions.push(participant);

  // Turns started here have no approval card to click (the sidebar webview may
  // not even be resolved), so register the modal fallback.
  setFallbackApprovalUiCallback(requestToolApproval);
  context.subscriptions.push({ dispose: () => setFallbackApprovalUiCallback(null) });

  log.info({ participantId: PARTICIPANT_ID }, 'Trinno registered as a VS Code chat agent');
  return participant;
}
