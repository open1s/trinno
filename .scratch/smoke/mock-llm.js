#!/usr/bin/env node
/**
 * Minimal OpenAI-compatible mock that drives the REAL trinno worker without a
 * live model. Its behaviour is scripted from the last user message, and it also
 * answers the engine's own re-prompts ("You did not call todowrite this round",
 * "You appear stuck") the way a well-behaved agent would.
 *
 *   "TOOL: ..."  -> todowrite tool call, then a text reply once the result is in
 *   "SLOW: ..."  -> 60 slow chunks (a window to cancel mid-stream)
 *   anything else -> streamed text
 *
 * Every request is appended to MOCK_LOG as JSON for assertions.
 */
const http = require('http');
const fs = require('fs');

const PORT = Number(process.env.MOCK_PORT || 11500);
const LOG = process.env.MOCK_LOG;
const TOOLS_OUT = process.env.MOCK_TOOLS_OUT;

let seq = 0;

function log(o) {
  if (!LOG) return;
  try { fs.appendFileSync(LOG, JSON.stringify(o) + '\n'); } catch { /* ignore */ }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sse(res, obj) {
  res.write('data: ' + JSON.stringify(obj) + '\n\n');
}

function chunk(delta, finish = null, extra = {}) {
  return {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-model',
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...extra,
  };
}

const textOf = (m) => String(
  (typeof m?.content === 'string' ? m.content : (m?.content || []).map((p) => p?.text || '').join(' ')) || ''
);

/** What the mock "thinks" this request wants. */
function plan(messages) {
  const lastUserIdx = messages.map((m) => m.role).lastIndexOf('user');
  const lastUserText = textOf(messages[lastUserIdx]);
  // Only tool results produced *since the last user message* belong to this turn;
  // earlier turns' results are history and must not re-script the reply.
  const toolResults = messages.slice(lastUserIdx + 1).filter((m) => m.role === 'tool' || m.role === 'function');
  const sawToolResult = toolResults.length > 0;
  const nudgeTodo = /You did not call todowrite/i.test(lastUserText);
  const nudgeStuck = /appear stuck/i.test(lastUserText);

  if (nudgeTodo) return { kind: 'tool', call: 'todo', userText: lastUserText, sawToolResult };
  if (/SLOW:/i.test(lastUserText)) return { kind: 'text', slow: true, userText: lastUserText, sawToolResult };
  if (nudgeStuck) return { kind: 'text', text: 'Distinct answer ' + (++seq) + '.', userText: lastUserText, sawToolResult };
  if (/BASH:/i.test(lastUserText) && !sawToolResult) return { kind: 'tool', call: 'bash', userText: lastUserText, sawToolResult };
  if (/BASH:/i.test(lastUserText)) return { kind: 'text', text: 'Bash finished with the smoke marker.', userText: lastUserText, sawToolResult };
  if (/TOOL:/i.test(lastUserText) && !sawToolResult) return { kind: 'tool', call: 'todo', userText: lastUserText, sawToolResult };
  if (sawToolResult) return { kind: 'text', text: 'Todo list saved with the smoke-test item.', userText: lastUserText, sawToolResult };
  return { kind: 'text', text: 'Hello from mock: one two three.', userText: lastUserText, sawToolResult };
}

const bashCall = () => ({
  id: 'call_bash_' + (++seq),
  type: 'function',
  function: { name: 'bash', arguments: JSON.stringify({ command: 'echo trinno-smoke-ok' }) },
});

const todoCall = () => ({
  id: 'call_todo_' + (++seq),
  type: 'function',
  function: {
    name: 'todowrite',
    arguments: JSON.stringify({
      todos: [{ content: 'smoke test ' + Date.now(), status: 'in_progress', priority: 'high' }],
    }),
  },
});

async function completion(req, res, body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const toolNames = (body.tools || []).map((t) => t?.function?.name || t?.name).filter(Boolean);
  const p = plan(messages);
  const toolResult = messages.slice(messages.map((m) => m.role).lastIndexOf('user')).filter((m) => m.role === 'tool' || m.role === 'function').pop();
  if (TOOLS_OUT && !fs.existsSync(TOOLS_OUT)) {
    try { fs.writeFileSync(TOOLS_OUT, JSON.stringify(body.tools || [], null, 1)); } catch { /* ignore */ }
  }

  log({
    url: req.url,
    stream: body.stream !== false,
    nMessages: messages.length,
    roles: messages.map((m) => m.role),
    // The auto-context block is injected as a prefix on the user turn, so keep a
    // readable head of it plus a boolean the driver can assert on.
    hasAutoContext: p.userText.includes('<auto_context>'),
    autoContextHead: (p.userText.match(/<auto_context>[\s\S]*?<\/auto_context>/) || [''])[0].slice(0, 800),
    lastUserText: p.userText.slice(0, 160),
    // The real user words sit at the end of the turn now that the auto-context
    // block is a prefix, so log the tail too.
    lastUserTextTail: p.userText.slice(-200),
    kind: p.kind,
    nTools: toolNames.length,
    hasTodoWrite: toolNames.includes('todowrite'),
    hasBash: toolNames.includes('bash'),
    sawToolResult: p.sawToolResult,
    toolResultText: p.sawToolResult ? textOf(toolResult).slice(0, 240) : null,
    model: body.model,
  });

  const stream = body.stream !== false;

  if (!stream) {
    const payload = p.kind === 'tool'
      ? {
          id: 'chatcmpl-mock',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: 'mock-model',
          choices: [{
            index: 0,
            message: { role: 'assistant', content: null, tool_calls: [p.call === 'bash' ? bashCall() : todoCall()] },
            finish_reason: 'tool_calls',
          }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }
      : {
          id: 'chatcmpl-mock',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: 'mock-model',
          choices: [{ index: 0, message: { role: 'assistant', content: p.text || 'Hello from mock.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
    return;
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  sse(res, chunk({ role: 'assistant', content: '' }));

  if (p.kind === 'tool') {
    const call = p.call === 'bash' ? bashCall() : todoCall();
    sse(res, chunk({ tool_calls: [{ index: 0, ...call }] }));
    sse(res, chunk({}, 'tool_calls'));
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }

  const text = p.text;
  const pieces = p.slow ? Array.from({ length: 60 }, (_, i) => `t${i} `) : text.match(/.{1,8}/gs) || [text];

  for (const piece of pieces) {
    if (res.writableEnded) return;
    sse(res, chunk({ content: piece }));
    await sleep(p.slow ? 40 : 15);
  }
  if (res.writableEnded) return;
  sse(res, chunk({}, 'stop', {
    usage: { prompt_tokens: 20, completion_tokens: pieces.length, total_tokens: 20 + pieces.length },
  }));
  res.write('data: [DONE]\n\n');
  res.end();
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { /* ignore */ }

    if (req.method === 'GET' && req.url.includes('/models')) {
      log({ url: req.url, method: 'GET' });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }] }));
      return;
    }
    if (req.url.includes('chat/completions')) {
      completion(req, res, body).catch((e) => {
        log({ error: String(e) });
        try { res.writeHead(500); res.end('mock error: ' + e); } catch { /* ignore */ }
      });
      return;
    }
    log({ url: req.url, method: req.method, unhandled: true });
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'unhandled path ' + req.url } }));
  });
});

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write('mock-llm listening on ' + PORT + '\n');
});
