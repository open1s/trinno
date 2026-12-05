import { SlashCommand } from './registry.js';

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

    if (config.enabled === false) {
      emit('token', {
        tokenType: 'Text',
        text: [
          '## Auto Context',
          '',
          'Injection is **disabled** (`[context] auto_inject = false` in `~/.bos/conf/config.toml`).',
          'No context block is added to your messages.',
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
      ].join('\n'),
    });
    emit('done', {});
  },
};
