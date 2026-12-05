import { SlashCommand } from './registry.js';
import { TrizDeps } from '../infrastructure/config/di.js';

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 25;

type SourceKey = 'patents' | 'papers' | 'tech';
type SearchHitLike = { title: string; url: string; publishedDate?: string; authors?: string[] };

function formatHits(label: string, hits: SearchHitLike[]): string {
  if (hits.length === 0) {
    return `### ${label} (0 found)\n\n_No results._\n\n`;
  }
  const lines: string[] = [`### ${label} (${hits.length} found)\n\n`];
  for (const h of hits) {
    const authors = h.authors?.length ? h.authors.slice(0, 3).join(', ') + (h.authors.length > 3 ? ' et al' : '') : 'N/A';
    const date = h.publishedDate || 'n.d.';
    lines.push(`- **${h.title}**\n  ${authors} | ${date}\n  ${h.url}\n\n`);
  }
  return lines.join('');
}

export const searchCommand: SlashCommand = {
  name: 'search',
  description: 'Search patents, papers, and technical solutions from real databases',
  usage: '/search [patents|papers|tech|all] <search query> [limit N]',
  async execute(args: string, deps: TrizDeps, emit: (type: string, data: any) => void, signal: AbortSignal) {
    let searchType: SourceKey | 'all' = 'all';
    let query = args;
    let limit = DEFAULT_LIMIT;

    const tokens = args.split(/\s+/);
    if (tokens.length > 0) {
      const first = tokens[0]?.toLowerCase();
      if (first === 'patents' || first === 'papers' || first === 'tech' || first === 'all') {
        searchType = first as SourceKey | 'all';
        query = tokens.slice(1).join(' ');
      }
    }

    const limitMatch = query.match(/\s+limit\s+(\d+)\s*$/i);
    if (limitMatch) {
      const parsed = parseInt(limitMatch[1] ?? '0', 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        limit = Math.min(MAX_LIMIT, parsed);
      }
      query = query.replace(limitMatch[0], '').trim();
    }

    if (!query) {
      emit('token', { tokenType: 'Text', text: 'Please provide a search query.\n\nUsage: /search [patents|papers|tech|all] <query> [limit N]\n\nExample: /search patents lithium ion battery\nExample: /search papers TRIZ inventive principles\nExample: /search all electric vehicle efficiency limit 10' });
      emit('done', {});
      return;
    }

    emit('token', { tokenType: 'Text', text: `## Search Results\n\n**Query:** ${query}\n**Type:** ${searchType}\n**Limit:** ${limit} per source\n\n---\n\n` });

    const sourceOrder: SourceKey[] = searchType === 'all' ? ['patents', 'papers', 'tech'] : [searchType];

    // Lazy per source: `/search patents …` must not fire the paper and tech
    // fan-outs (two to four backends each) only to throw their answers away.
    const runners: Record<SourceKey, () => Promise<SearchHitLike[]>> = {
      patents: () => deps.searchService.searchPatents(query, limit).catch(err => { throw wrapSearchError('patents', err); }),
      papers: () => deps.searchService.searchPapers(query, limit).catch(err => { throw wrapSearchError('papers', err); }),
      tech: () => deps.searchService.searchTechSolutions(query, limit).catch(err => { throw wrapSearchError('tech', err); }),
    };

    // One settled entry per requested source, in `sourceOrder` - indexing this by
    // position is what keeps a hit labelled with the source that produced it.
    const settled = await Promise.allSettled(sourceOrder.map(source => runners[source]()));

    if (signal.aborted) {
      emit('token', { tokenType: 'Text', text: '\n\n_Search cancelled._' });
      emit('done', {});
      return;
    }

    const labels: Record<SourceKey, string> = { patents: 'Patents', papers: 'Papers', tech: 'Technical Solutions' };

    // What each source produced, keyed by source rather than by position: a
    // source that was not requested simply never appears in `outcome`.
    const outcome = {} as Record<SourceKey, { hits: SearchHitLike[]; error: string | null }>;
    sourceOrder.forEach((source, i) => {
      const result = settled[i]!;
      outcome[source] = result.status === 'fulfilled'
        ? { hits: result.value, error: null }
        : { hits: [], error: result.reason instanceof Error ? result.reason.message : String(result.reason) };
    });

    const hitsOf = (source: SourceKey): SearchHitLike[] => outcome[source]?.hits ?? [];
    const errorOf = (source: SourceKey): string | null => outcome[source]?.error ?? null;

    for (const source of sourceOrder) {
      const { hits, error } = outcome[source]!;
      if (error === null) {
        emit('token', { tokenType: 'Text', text: formatHits(labels[source], hits) });
      } else {
        emit('token', { tokenType: 'Text', text: `### ${labels[source]} (error)\n\n_${error}_\n\n` });
      }
    }

    const saved = deps.phaseWriter.write({
      phase: '06_References',
      name: `search_${searchType}`,
      suffix: query.slice(0, 40),
      data: {
        query,
        type: searchType,
        limit,
        results: {
          patents: hitsOf('patents'),
          papers: hitsOf('papers'),
          tech: hitsOf('tech'),
        },
        errors: {
          patents: errorOf('patents'),
          papers: errorOf('papers'),
          tech: errorOf('tech'),
        },
      },
    });
    if (saved) {
      emit('token', { tokenType: 'Text', text: `\n_Saved to \`${saved.filePath}\`_\n` });
    }

    emit('done', {});
  },
};

function wrapSearchError(source: string, err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  return new Error(`${source} search failed: ${msg}`);
}
