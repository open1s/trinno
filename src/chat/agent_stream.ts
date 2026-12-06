/**
 * Pure mapping from Trinno worker tokens to chat-response "steps".
 *
 * The worker streams one token per LLM delta (Text / ReasoningContent /
 * ToolCall / ToolResult / Usage). A VS Code chat participant can only push
 * markdown, progress or references into its ChatResponseStream, so the mapping
 * is kept here as a plain function with no `vscode` import: it runs in the
 * extension host *and* in the VS Code-free mocha suites.
 */
import type { TokenType } from './messages';

export interface AgentStreamToken {
  tokenType: TokenType;
  text: string;
  toolId?: string;
  promptTokens?: number;
  completionTokens?: number;
}

export type StreamStep =
  | { kind: 'markdown'; text: string }
  | { kind: 'progress'; text: string };

export interface TurnStream {
  /** Map one worker token to the stream parts it should produce. */
  push(token: AgentStreamToken): StreamStep[];
  /** Flush anything buffered (reasoning, usage footer) at the end of a turn. */
  end(): StreamStep[];
}

const TOOL_RESULT_MAX = 140;

function oneLine(value: string, max = TOOL_RESULT_MAX): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * Reasoning deltas arrive one token at a time; pushing each of them as a
 * markdown part floods the chat view with fragments. Buffer them and emit one
 * collapsible block right before the first visible content.
 */
export function createTurnStream(): TurnStream {
  let reasoning = '';
  let usage: { input: number; output: number } | null = null;

  const takeReasoning = (): StreamStep[] => {
    if (!reasoning.trim()) {
      reasoning = '';
      return [];
    }
    const block = `<details><summary>Reasoning</summary>\n\n${reasoning.trim()}\n\n</details>\n\n`;
    reasoning = '';
    return [{ kind: 'markdown', text: block }];
  };

  return {
    push(token: AgentStreamToken): StreamStep[] {
      switch (token.tokenType) {
        case 'Text':
          if (!token.text) return [];
          return [...takeReasoning(), { kind: 'markdown', text: token.text }];
        case 'ReasoningContent':
          reasoning += token.text;
          return [];
        case 'ToolCall': {
          const label = oneLine(token.text, 80) || 'tool';
          return [...takeReasoning(), { kind: 'progress', text: `⚙ ${label}` }];
        }
        case 'ToolResult': {
          const label = oneLine(token.text ?? '');
          return [{ kind: 'progress', text: label ? `✓ ${label}` : '✓ done' }];
        }
        case 'Usage':
          usage = {
            input: token.promptTokens ?? 0,
            output: token.completionTokens ?? 0,
          };
          return [];
        default:
          return [];
      }
    },

    end(): StreamStep[] {
      const steps = takeReasoning();
      if (usage && (usage.input > 0 || usage.output > 0)) {
        steps.push({
          kind: 'markdown',
          text: `\n\n_${usage.input} in / ${usage.output} out tokens_`,
        });
      }
      // End is called once per terminal event (done / error / cancel); clearing
      // keeps a second call from repeating the footer.
      usage = null;
      return steps;
    },
  };
}

/**
 * FNV-1a. Deterministic, dependency-free, and only used to derive a stable
 * worker session id from the first turn of a chat conversation.
 */
function hashKey(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Derive the worker session id for a chat turn.
 *
 * `ChatRequest` has no session id in the stable API, so the conversation is
 * identified by its first user prompt: on turn 1 that is the prompt itself, on
 * later turns it is `history[0].prompt`, which is the same string — so the
 * worker keeps one continuous context per chat thread and separate threads do
 * not share history.
 */
export function conversationSessionId(historyPrompts: readonly string[], prompt: string): string {
  const first = historyPrompts.find(p => p.trim().length > 0);
  const seed = (first ?? prompt).trim();
  return `agent-${hashKey(seed)}`;
}
