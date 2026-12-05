/**
 * Failure-vs-empty reliability for literature / web search (no live network).
 *
 * Contract under test: a failed backend raises a typed SearchUnavailableError
 * (or an `err` tool result carrying its kind plus a next step), while a live
 * backend that matched nothing still resolves to an empty array.
 */

import { describe, it, afterEach } from 'mocha';
import { strict as assert } from 'assert';
import {
  classifySearchFailure,
  isSearchUnavailable,
  SearchUnavailableError,
} from '../../bos/infrastructure/search/search_errors';
import { searchOpenAlex } from '../../papers/search';
import { MultiSourceSearchService } from '../../bos/infrastructure/search/multi_source_search';
import { createWebsearchTools } from '../../bos/infrastructure/http/websearch_tools';

const realFetch = globalThis.fetch;

type FetchHandler = (url: string, init?: unknown) => Response | Promise<Response>;

/** http_client.ts calls the global fetch, so the whole stack is stubbed here. */
function stubFetch(handler: FetchHandler): void {
  (globalThis as any).fetch = async (input: any, init?: unknown): Promise<Response> => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input);
    return handler(url, init);
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function httpError(status: number): Response {
  return new Response('upstream error', { status, headers: { 'content-type': 'text/plain' } });
}

afterEach(() => {
  (globalThis as any).fetch = realFetch;
});

describe('search_errors: classifySearchFailure', () => {
  it('maps HTTP statuses to kinds', () => {
    assert.equal(classifySearchFailure({ status: 429 }), 'rate_limited');
    assert.equal(classifySearchFailure({ status: 403 }), 'blocked');
    assert.equal(classifySearchFailure({ status: 401 }), 'blocked');
    assert.equal(classifySearchFailure({ status: 451 }), 'blocked');
    assert.equal(classifySearchFailure({ status: 503 }), 'server');
    assert.equal(classifySearchFailure({ status: 500 }), 'server');
  });

  it('maps transport messages, including httpRequest\'s "HTTP <status>" form', () => {
    assert.equal(classifySearchFailure({ message: 'request timed out after 10000ms' }), 'timeout');
    assert.equal(classifySearchFailure({ message: 'connect ETIMEDOUT 1.2.3.4:443' }), 'timeout');
    assert.equal(classifySearchFailure({ message: 'This operation was aborted' }), 'timeout');
    assert.equal(classifySearchFailure({ message: 'getaddrinfo ENOTFOUND api.openalex.org' }), 'network');
    assert.equal(classifySearchFailure({ message: 'read ECONNRESET' }), 'network');
    assert.equal(classifySearchFailure({ message: 'fetch failed' }), 'network');
    assert.equal(classifySearchFailure({ message: 'HTTP 429' }), 'rate_limited');
    assert.equal(classifySearchFailure({ message: 'HTTP 503' }), 'server');
  });

  it('falls back to unknown and never guesses a success', () => {
    assert.equal(classifySearchFailure({ message: 'something odd happened' }), 'unknown');
    assert.equal(classifySearchFailure({}), 'unknown');
    assert.equal(classifySearchFailure({ status: 400 }), 'unknown');
  });

  it('is pure: no throw, stable result for the same input', () => {
    const input = { status: 429, message: 'HTTP 429' };
    assert.equal(classifySearchFailure(input), classifySearchFailure(input));
  });
});

describe('papers/search: searchOpenAlex failure vs empty', () => {
  it('resolves [] for a 2xx response with no works', async () => {
    stubFetch(url => {
      assert.ok(url.includes('api.openalex.org'), `unexpected url: ${url}`);
      return jsonResponse({ meta: { count: 0 }, results: [] });
    });

    const hits = await searchOpenAlex('no such paper exists', 3);
    assert.deepEqual(hits, []);
  });

  it('throws a typed server failure for a 503 instead of returning []', async () => {
    let calls = 0;
    stubFetch(url => {
      assert.ok(url.includes('api.openalex.org'), `unexpected url: ${url}`);
      calls++;
      return httpError(503);
    });

    await assert.rejects(
      () => searchOpenAlex('attention is all you need', 3),
      (e: unknown) => {
        assert.ok(isSearchUnavailable(e), `expected SearchUnavailableError, got ${String(e)}`);
        const failure = e as SearchUnavailableError;
        assert.equal(failure.kind, 'server');
        assert.equal(failure.source, 'openalex');
        assert.match(failure.message, /openalex/);
        assert.match(failure.message, /server/);
        return true;
      },
    );
    // The request is retried before it is declared unavailable.
    assert.ok(calls >= 2, `expected retries, saw ${calls} call(s)`);
  });
});

describe('multi_source_search: partial and total failure', () => {
  const papersService = () => new MultiSourceSearchService({ semanticScholar: {}, crossRef: {} });

  it('keeps the hits of the source that answered when the other one rejects', async () => {
    stubFetch(url => {
      if (url.includes('semanticscholar')) {
        return jsonResponse({
          data: [{
            paperId: 'p1',
            title: 'A surviving paper',
            url: 'https://example.org/p1',
            abstract: 'kept',
            year: 2021,
            authors: [{ name: 'A. Author' }],
          }],
        });
      }
      throw new TypeError('fetch failed');
    });

    const hits = await papersService().searchPapers('shape memory alloy', 5);
    assert.equal(hits.length, 1, `expected 1 surviving hit, got ${hits.length}`);
    assert.equal(hits[0]!.title, 'A surviving paper');
  });

  it('throws one aggregate failure naming every dead source', async () => {
    stubFetch(() => {
      throw new TypeError('fetch failed');
    });

    await assert.rejects(
      () => papersService().searchPapers('shape memory alloy', 5),
      (e: unknown) => {
        assert.ok(isSearchUnavailable(e), `expected SearchUnavailableError, got ${String(e)}`);
        const failure = e as SearchUnavailableError;
        assert.equal(failure.kind, 'network');
        assert.match(failure.message, /semantic-scholar/);
        assert.match(failure.message, /crossref/);
        return true;
      },
    );
  });

  it('keeps a working source type alive when another one is down', async () => {
    stubFetch(url => {
      if (url.includes('semanticscholar')) {
        return jsonResponse({
          data: [{ paperId: 'p2', title: 'Second paper', url: 'https://example.org/p2', abstract: 'x', year: 2019, authors: [] }],
        });
      }
      throw new TypeError('fetch failed');
    });

    const hits = await papersService().search({
      keywords: ['shape memory alloy'],
      sourceTypes: ['paper'],
      maxResults: 3,
    });
    assert.equal(hits.length, 1, `expected 1 hit through search(), got ${hits.length}`);
    assert.equal(hits[0]!.title, 'Second paper');
  });

  it('reports a non-2xx answer from every loud source as unavailable, not empty', async () => {
    // Both paper backends a 503 here: Semantic Scholar throws (loud source) and
    // CrossRef's adapter is still silent, so the merged answer is empty but the
    // run must not be mistaken for "every source is down".
    stubFetch(url => {
      if (url.includes('crossref')) throw new TypeError('fetch failed');
      return httpError(503);
    });

    await assert.rejects(
      () => papersService().searchPapers('shape memory alloy', 5),
      (e: unknown) => {
        assert.ok(isSearchUnavailable(e), `expected SearchUnavailableError, got ${String(e)}`);
        assert.match((e as SearchUnavailableError).message, /semantic-scholar/);
        return true;
      },
    );
  });
});

describe('websearch tool: failure is loud and actionable', () => {
  it('returns err text with the classified kind and a Next step', async () => {
    stubFetch(() => httpError(429));

    const [websearch] = createWebsearchTools();
    const out = await websearch!.callback({ query: 'titanium alloy fatigue' });

    assert.ok(out.startsWith('Error:'), `expected an error result, got: ${out.slice(0, 160)}`);
    assert.match(out, /rate_limited/);
    assert.match(out, /Next:/);
    assert.ok(!/\bat .*\.(ts|js):\d+/.test(out), 'a raw stack must not reach the model');
  });

  it('returns ok with the hits when a backend answers', async () => {
    stubFetch(() => jsonResponse({
      Heading: 'DuckDuckGo answer',
      AbstractText: 'A useful abstract about titanium fatigue.',
      AbstractURL: 'https://example.org/titanium',
      RelatedTopics: [],
    }));

    const [websearch] = createWebsearchTools();
    const out = await websearch!.callback({ query: 'titanium alloy fatigue' });

    assert.ok(!out.startsWith('Error:'), `unexpected failure: ${out.slice(0, 160)}`);
    const parsed = JSON.parse(out);
    const payload = parsed.data ?? parsed;
    assert.equal(payload.count, 1);
    assert.equal(payload.results[0].url, 'https://example.org/titanium');
  });
});
