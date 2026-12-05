import { defineTool, ok, err } from '@open1s/ezbos';
import { z } from 'zod';
import { httpRequest } from './http_client.js';
import {
  aggregateSearchFailure,
  classifySearchFailure,
  SearchUnavailableError,
  toSearchUnavailable,
} from '../search/search_errors.js';

/** Backend name used in every failure message this tool returns. */
const SOURCE = 'web';

const USER_AGENT = 'TRIZ-Research/1.0 (+https://github.com/triz-tool)';
const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/** One concrete next step appended to every failure, so the model can act. */
const NEXT_STEP = 'retry once with a narrower query, or use triz_search for domain literature.';

interface WebHit {
  title: string;
  url: string;
  snippet: string;
}

interface WebEndpoint {
  name: string;
  url: string;
  accept: string;
  userAgent: string;
  headers?: Record<string, string>;
  parse: (body: string) => WebHit[];
}

function stripHtml(str: string): string {
  return str
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function parseDuckDuckGoJson(body: string, max: number): WebHit[] {
  let data: any;
  try {
    data = JSON.parse(body);
  } catch {
    return [];
  }
  const hits: WebHit[] = [];
  if (typeof data?.AbstractText === 'string' && data.AbstractText.length > 10) {
    hits.push({
      title: data.Heading || 'Result',
      url: data.AbstractURL || data.AbstractSource || '',
      snippet: data.AbstractText.slice(0, 500),
    });
  }
  if (Array.isArray(data?.RelatedTopics)) {
    for (const topic of data.RelatedTopics) {
      if (hits.length >= max) break;
      const text = topic?.Text;
      if (typeof text !== 'string' || text.length < 10) continue;
      const title = text.split(' - ')[0]?.slice(0, 80) || topic?.FirstURL?.slice(0, 80) || 'Related result';
      hits.push({ title, url: topic?.FirstURL || '', snippet: text.slice(0, 500) });
    }
  }
  return hits.slice(0, max);
}

function parseDuckDuckGoHtml(body: string, max: number): WebHit[] {
  const links = [...body.matchAll(/<a[^>]*class="result__a"[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi)];
  const snippets = [...body.matchAll(/<a[^>]*class="result__snippet"[^>]*>(.*?)<\/a>/gi)];
  const hits: WebHit[] = [];
  for (let i = 0; i < Math.min(links.length, max); i++) {
    const title = stripHtml(links[i]?.[2] || '');
    const url = links[i]?.[1] || '';
    const snippet = stripHtml(snippets[i]?.[1] || '');
    if (title && url) hits.push({ title, url, snippet });
  }
  return hits;
}

function parseBingHtml(body: string, max: number): WebHit[] {
  const hits: WebHit[] = [];
  const blocks = body.split('<li class="b_algo"');
  for (let i = 1; i < blocks.length && hits.length < max; i++) {
    const block = blocks[i] as string;
    const linkMatch = block.match(/<h2[^>]*>.*?<a[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/i);
    const snippetMatch = block.match(/<p[^>]*class="b_lineclamp2"[^>]*>(.*?)<\/p>/i);
    if (!linkMatch?.[1] || !linkMatch[2]) continue;
    const title = stripHtml(linkMatch[2]);
    if (!title) continue;
    hits.push({
      title,
      url: linkMatch[1],
      snippet: snippetMatch?.[1] ? stripHtml(snippetMatch[1]) : '',
    });
  }
  return hits;
}

/**
 * Fetch one endpoint's body. A non-2xx status is a failure (typed), never an
 * empty document, so a 503 cannot be mistaken for "no results".
 */
async function getBody(endpoint: WebEndpoint): Promise<string> {
  const res = await httpRequest({
    url: endpoint.url,
    timeoutMs: 8_000,
    userAgent: endpoint.userAgent,
    accept: endpoint.accept,
    maxRetries: 1,
    retryBackoffMs: 200,
    ...(endpoint.headers ? { headers: endpoint.headers } : {}),
  });

  if (res.status < 200 || res.status >= 300) {
    throw new SearchUnavailableError(
      endpoint.name,
      classifySearchFailure({ status: res.status, message: `HTTP ${res.status}` }),
      `HTTP ${res.status}`,
    );
  }

  return res.body.toString('utf-8');
}

/**
 * Try the web backends in turn. Hits from the first working backend win; when
 * every backend fails this throws an aggregate typed failure, while a backend
 * that answers with no matches returns `[]` (a genuine empty result).
 */
async function searchWeb(query: string, max: number): Promise<WebHit[]> {
  const q = encodeURIComponent(query);
  const endpoints: WebEndpoint[] = [
    {
      name: 'duckduckgo',
      url: `https://api.duckduckgo.com/?q=${q}&format=json&no_html=1&skip_disambig=1`,
      accept: 'application/json',
      userAgent: USER_AGENT,
      parse: body => parseDuckDuckGoJson(body, max),
    },
    {
      name: 'duckduckgo-html',
      url: `https://html.duckduckgo.com/html/?q=${q}`,
      accept: 'text/html',
      userAgent: BROWSER_UA,
      parse: body => parseDuckDuckGoHtml(body, max),
    },
    {
      name: 'bing',
      url: `https://cn.bing.com/search?q=${q}&count=${max}`,
      accept: 'text/html,application/xhtml+xml',
      userAgent: BROWSER_UA,
      headers: { 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
      parse: body => parseBingHtml(body, max),
    },
  ];

  const failures: SearchUnavailableError[] = [];
  let answered = 0;

  for (const endpoint of endpoints) {
    try {
      const body = await getBody(endpoint);
      answered++;
      const hits = endpoint.parse(body);
      if (hits.length > 0) return hits;
    } catch (e: unknown) {
      // Name the endpoint in the failure so an aggregated message says which
      // backend is down, not just that "web search" failed.
      failures.push(toSearchUnavailable(endpoint.name, e));
    }
  }

  if (answered === 0 && failures.length > 0) {
    throw aggregateSearchFailure(SOURCE, failures);
  }
  return [];
}

/** `web search unavailable (kind): detail. Next: <one concrete action>` */
function failureText(e: unknown): string {
  const failure = toSearchUnavailable(SOURCE, e);
  const head = failure.message.endsWith('.') ? failure.message.slice(0, -1) : failure.message;
  return `${head}. Next: ${NEXT_STEP}`;
}

export function createWebsearchTools() {
  // Typed zod form (ezbos 2.x): schema drives the model-facing JSON Schema
  // AND runtime argument validation.
  const websearch = defineTool({
    name: 'websearch',
    description:
      'Search the web for current information, news, or general topics when domain knowledge is uncertain. Returns title, URL, and snippet for each result. Importance-weight results before quoting. Use before triz_search when you are unsure; never fabricate data — if search is unavailable, say so and use domain knowledge with explicit "illustrative" labels.',
    parameters: z.object({
      query: z.string().describe('Search query'),
      maxResults: z
        .number()
        .int()
        .min(1)
        .max(10)
        .optional()
        .describe('Max results (1-10, default 5)'),
    }),
    execute: async ({ query, maxResults }) => {
      try {
        const capped = Math.min(Math.max(maxResults ?? 5, 1), 10);
        const results = await searchWeb(query, capped);
        return ok({
          query,
          count: results.length,
          results: results.map(r => ({
            title: r.title,
            url: r.url,
            snippet: r.snippet,
          })),
        });
      } catch (e: unknown) {
        // Typed kind + one next step; never a raw stack or a bare "fetch failed".
        return err(failureText(e));
      }
    },
  });

  return [websearch];
}
