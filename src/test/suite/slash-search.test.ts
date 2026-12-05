/**
 * `/search`: one fan-out per *requested* source, and every hit reported under
 * the source that actually produced it.
 *
 * The regression this guards: the command used to build all three source
 * promises eagerly (so `/search patents …` also ran the paper and tech
 * fan-outs - up to four backends each - and discarded their answers), and it
 * read results back by position in a fixed three-entry array, so a single-source
 * run labelled one source's hits with another source's name.
 */

import { describe, it } from 'mocha';
import { strict as assert } from 'assert';
import { searchCommand } from '../../bos/slash-commands/search';

type Call = { method: string; query: string; limit?: number };

interface Harness {
  run: (args: string) => Promise<string>;
  calls: Call[];
  saved: any[];
}

/** A search service whose one hit is named after the method that produced it. */
function harness(fail: string[] = []): Harness {
  const calls: Call[] = [];
  const saved: any[] = [];
  const out: string[] = [];

  const stub = (method: string) => async (query: string, limit?: number) => {
    calls.push({ method, query, ...(limit !== undefined ? { limit } : {}) });
    if (fail.includes(method)) throw new Error(`${method} backend down`);
    return [{ title: `${method} hit`, url: `https://example.org/${method}` }];
  };

  const deps = {
    searchService: {
      searchPatents: stub('patents'),
      searchPapers: stub('papers'),
      searchTechSolutions: stub('tech'),
    },
    phaseWriter: {
      write: (arg: any) => {
        saved.push(arg);
        return null;
      },
    },
  };

  const run = async (args: string): Promise<string> => {
    await searchCommand.execute(
      args,
      deps as any,
      (type: string, data: any) => {
        if (type === 'token' && typeof data?.text === 'string') out.push(data.text);
      },
      new AbortController().signal,
    );
    return out.join('');
  };

  return { run, calls, saved };
}

describe('/search: one fan-out per requested source', () => {
  it('does not search papers or tech when only patents were asked for', async () => {
    const h = harness();
    await h.run('patents shape memory alloy');
    assert.deepEqual(h.calls.map(c => c.method), ['patents']);
    assert.equal(h.calls[0]!.query, 'shape memory alloy');
  });

  it('searches all three sources for `all`', async () => {
    const h = harness();
    await h.run('all solid state battery');
    assert.deepEqual(h.calls.map(c => c.method).sort(), ['papers', 'patents', 'tech']);
  });

  it('saves only the sources that ran', async () => {
    const h = harness();
    await h.run('papers hydrogen storage');
    assert.equal(h.saved.length, 1, 'expected one saved artifact');
    const data = h.saved[0].data;
    assert.equal(data.results.papers.length, 1);
    assert.deepEqual(data.results.patents, []);
    assert.deepEqual(data.results.tech, []);
    assert.equal(data.errors.papers, null);
  });
});

describe('/search: each section names the source that produced it', () => {
  it('labels a single-source run with that source', async () => {
    const h = harness();
    const text = await h.run('papers shape memory alloy');
    assert.match(text, /### Papers \(1 found\)/);
    assert.match(text, /papers hit/);
    assert.doesNotMatch(text, /### Patents/);
    assert.doesNotMatch(text, /patents hit/, 'a paper run must not report patent hits');
  });

  it('labels every section of an `all` run', async () => {
    const h = harness();
    const text = await h.run('all shape memory alloy');
    assert.match(text, /### Patents \(1 found\)/);
    assert.match(text, /### Papers \(1 found\)/);
    assert.match(text, /### Technical Solutions \(1 found\)/);
  });

  it('reports a dead source under its own heading and keeps the live ones', async () => {
    const h = harness(['papers']);
    const text = await h.run('all shape memory alloy');
    assert.match(text, /### Papers \(error\)/);
    assert.match(text, /papers search failed: papers backend down/);
    assert.match(text, /### Patents \(1 found\)/);
    assert.match(text, /### Technical Solutions \(1 found\)/);
  });
});
