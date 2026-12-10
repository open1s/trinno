import { SlashCommand } from './registry.js';
import { describeToolOffer, formatToolOffer } from '../infrastructure/ai/tool-offer.js';
import { DEFAULT_CHAT_MAX_TOKENS } from '../infrastructure/agent-factory.js';

/**
 * The tool section of `/context`: what the running agent registers, what the
 * model is actually offered, and what the engine withheld from the request.
 */
function toolOfferSection(): string[] {
  const agent = (globalThis as any).__TRP_LAST_AGENT;
  const runShape = (globalThis as any).__TRP_LAST_RUN_SHAPE as
    | { maxSteps?: number; toolOutputCap?: number; contextBudget?: number; maxTokens?: number }
    | undefined;
  if (!agent) return [];

  const offer = describeToolOffer(agent);
  const lines = [
    '## Tool Offer',
    '',
    formatToolOffer(offer),
  ];
  if (runShape) {
    lines.push(
      `Run shape: ${runShape.maxSteps ?? '?'} steps · ${runShape.toolOutputCap ?? '?'}-char tool results · ` +
        `context budget ${runShape.contextBudget ? `${runShape.contextBudget} tokens` : 'off'} · ` +
        `output ${runShape.maxTokens ?? DEFAULT_CHAT_MAX_TOKENS} tokens`,
    );
  }
  if (offer.withheld.length) {
    lines.push(
      '',
      `Withheld from the request but still callable by name (${offer.withheld.length}):`,
      offer.withheld.map((n) => `- \`${n}\``).join('\n'),
    );
  }
  if (offer.hosted.length) {
    lines.push('', `Added by the engine, not registered here: ${offer.hosted.map((n) => `\`${n}\``).join(', ')}`);
  }
  if (offer.registered.length === 0) {
    lines.push('', '_No tools are registered yet — the agent may still be connecting MCP servers._');
  }
  return lines;
}

/**
 * `/context` — show the `<auto_context>` block that was injected into the most
 * recent turn. The block is produced per turn in worker.ts; this reads the copy
 * it left on globalThis, so what you see is exactly what the model saw.
 */
export const contextCommand: SlashCommand = {
  name: 'context',
  description: 'Show the auto-injected context block for the last turn',
  usage: '/context',
  execute: async (_args, _deps, emit) => {
    const last = (globalThis as any).__TRP_LAST_AUTO_CONTEXT as
      | { text: string; sections: string[]; chars: number; at: number }
      | null
      | undefined;
    const config = ((globalThis as any).__TRP_AUTO_CONTEXT_CONFIG || {}) as { enabled?: boolean };
    // Appended to every branch: the tool offer is independent of injection.
    const tools = toolOfferSection();
    const toolBlock = tools.length ? ['', ...tools] : [];

    if (config.enabled === false) {
      emit('token', {
        tokenType: 'Text',
        text: [
          '## Auto Context',
          '',
          'Injection is **disabled** (`[context] auto_inject = false` in `~/.bos/conf/config.toml`).',
          'No context block is added to your messages.',
          ...toolBlock,
        ].join('\n'),
      });
      emit('done', {});
      return;
    }

    if (!last || !last.text) {
      emit('token', {
        tokenType: 'Text',
        text: [
          '## Auto Context',
          '',
          'Nothing injected yet in this worker session — send a message first.',
          '',
          '_The block is rebuilt on every turn, so it always reflects the editor, git state and',
          'workspace layout at the moment you sent the message._',
          ...toolBlock,
        ].join('\n'),
      });
      emit('done', {});
      return;
    }

    const when = new Date(last.at).toISOString();
    emit('token', {
      tokenType: 'Text',
      text: [
        '## Auto Context',
        '',
        `Sections: ${last.sections.join(' → ')}`,
        `Size: ${last.chars} chars`,
        `Built at: ${when}`,
        '',
        // Four-backtick fence: section bodies contain their own ``` blocks.
        '````xml',
        last.text,
        '````',
        ...toolBlock,
      ].join('\n'),
    });
    emit('done', {});
  },
};
