/**
 * The Trinno agent, as an AHP {@link AgentRunner}.
 *
 * Bridges the Agents window to the existing Trinno worker: the same
 * `sendMessage` path the Trinno side panel drives, so personas, tools, MCP
 * servers, auto-context and model config all behave identically no matter which
 * UI started the turn.
 *
 * Worker session ids are derived from the AHP session id, so each Agents-window
 * session keeps continuous context across its chats and turns without leaking
 * into another session's history.
 */
import { cancelGeneration, sendMessage } from '../../../chat/agent';
import { getChatConfig } from '../../../chat/settings';
import type { AgentRunner, TurnController, TurnEvent, TurnOutcome, TurnRequest } from './host';
import type { SessionModelInfo } from './protocol';

export const TRINNO_PROVIDER = 'trinno';

const DISPLAY_NAME = 'Trinno Research Assist';
const DESCRIPTION =
  'Research assistant with file, search, terminal and notebook tools, plus a scientific-agent skill library.';

interface TrinnoConfig {
  global_model?: { model?: string };
  llm?: Record<string, { model?: string } | undefined>;
}

/** Models Trinno can run, taken from the user's existing Trinno config. */
export function trinnoModels(): SessionModelInfo[] {
  let config: TrinnoConfig = {};
  try {
    config = getChatConfig() as TrinnoConfig;
  } catch {
    config = {};
  }
  const ids = new Set<string>();
  const primary = config.global_model?.model?.trim();
  if (primary) ids.add(primary);
  for (const entry of Object.values(config.llm ?? {})) {
    const model = entry?.model?.trim();
    if (model) ids.add(model);
  }
  return [...ids].map((id) => ({ id, provider: TRINNO_PROVIDER, name: id }));
}

/** Collapse a worker tool token to one progress line. */
function oneLine(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export interface TrinnoRunnerOptions {
  log?: (message: string, detail?: unknown) => void;
}

export function createTrinnoRunner(options: TrinnoRunnerOptions = {}): AgentRunner {
  const log = options.log ?? (() => undefined);

  return {
    provider: TRINNO_PROVIDER,
    displayName: DISPLAY_NAME,
    description: DESCRIPTION,
    models: trinnoModels,
    startTurn(request: TurnRequest, emit: (event: TurnEvent) => void): TurnController {
      const messageId = `ahp-${request.turnId}`;
      // One worker session per AHP session: the worker keys its history on this
      // string, so the Agents window gets the same continuity as the side panel.
      const workerSession = `ahp-${request.sessionId}`;
      let settled = false;
      let resolveOutcome: (outcome: TurnOutcome) => void = () => undefined;
      const done = new Promise<TurnOutcome>((resolve) => {
        resolveOutcome = resolve;
      });
      const settle = (outcome: TurnOutcome): void => {
        if (settled) return;
        settled = true;
        resolveOutcome(outcome);
      };

      log('turn start', {
        turnId: request.turnId,
        sessionId: request.sessionId,
        chatId: request.chatId,
        model: request.model,
        textLength: request.text.length,
      });

      void sendMessage(
        messageId,
        request.text,
        (message) => {
          if (message.type !== 'token') return;
          switch (message.tokenType) {
            case 'Text':
              if (message.text) emit({ kind: 'text', text: message.text });
              return;
            case 'ReasoningContent':
              if (message.text) emit({ kind: 'reasoning', text: message.text });
              return;
            case 'ToolCall': {
              const label = oneLine(message.text ?? '') || 'tool';
              emit({ kind: 'status', text: `⚙ ${label}` });
              return;
            }
            case 'ToolResult': {
              const label = oneLine(message.text ?? '');
              emit({ kind: 'status', text: label ? `✓ ${label}` : '✓ done' });
              return;
            }
            case 'Usage': {
              const inputTokens = message.promptTokens;
              const outputTokens = message.completionTokens;
              if (inputTokens !== undefined || outputTokens !== undefined) {
                emit({
                  kind: 'usage',
                  ...(inputTokens !== undefined ? { inputTokens } : {}),
                  ...(outputTokens !== undefined ? { outputTokens } : {}),
                });
              }
              return;
            }
            default:
              return;
          }
        },
        () => settle({ status: 'complete' }),
        (error) => {
          log('turn error', { turnId: request.turnId, error });
          settle({ status: 'error', message: error });
        },
        undefined,
        undefined,
        undefined,
        workerSession,
        undefined,
        undefined,
        request.model ? { model: request.model } : undefined,
        undefined,
        request.workingDirectory,
      )
        .then(() => undefined)
        .catch((error: unknown) => {
          const text = error instanceof Error ? error.message : String(error);
          settle({ status: 'error', message: text });
        });

      return {
        done,
        cancel: () => {
          log('turn cancel', { turnId: request.turnId });
          try {
            cancelGeneration(messageId);
          } catch (error) {
            log('cancel failed', { error: error instanceof Error ? error.message : String(error) });
          }
          settle({ status: 'cancelled' });
        },
      };
    },
  };
}
