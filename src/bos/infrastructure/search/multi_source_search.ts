import { SearchResult, SearchQuery, SearchService } from '../../domain/solution/search_port.js';
import { ReferenceSourceType } from '../../domain/solution/external_reference.js';
import { CrossRefSearchService } from './crossref_search.js';
import { OpenAlexSearchService } from './openalex_search.js';
import { GooglePatentsSearchService } from './google_patents_search.js';
import { UsptoPatentsViewSearchService } from './uspto_patentsview_search.js';
import { DuckDuckGoSearchService } from './duckduckgo_search.js';
import { createModuleLogger } from '../logging/logger.js';
import {
  SearchUnavailableError,
  aggregateSearchFailure,
  classifySearchFailure,
  toSearchUnavailable,
} from './search_errors.js';

const log = createModuleLogger('search');

/** Hard ceiling for any single search HTTP request. */
const SEARCH_TIMEOUT_MS = 15_000;

function searchTimeoutSignal(): AbortSignal {
  return AbortSignal.timeout(SEARCH_TIMEOUT_MS);
}

export interface BraveSearchConfig {
  apiKey: string;
  baseUrl?: string;
}

export interface SerperConfig {
  apiKey: string;
  baseUrl?: string;
}

export interface SemanticScholarConfig {
  baseUrl?: string;
}

export interface MultiSourceSearchConfig {
  brave?: BraveSearchConfig;
  serper?: SerperConfig;
  semanticScholar?: SemanticScholarConfig;
  crossRef?: import('./crossref_search.js').CrossRefConfig;
  openAlex?: import('./openalex_search.js').OpenAlexConfig;
  defaultMaxResults?: number;
}

/** One backend of a multi-source search, named so a failure stays attributable. */
interface SourceJob {
  source: string;
  run: () => Promise<SearchResult[]>;
}

interface SourceRun {
  results: SearchResult[];
  failures: SearchUnavailableError[];
  attempted: number;
}

/**
 * Run every backend concurrently and keep the partial picture.
 *
 * One dead backend must not erase the others' hits, so a rejection is recorded
 * with its source and kind instead of being thrown from here; `collect` decides
 * whether "some failed" is still usable or whether every source is down.
 */
async function runSources(jobs: SourceJob[]): Promise<SourceRun> {
  if (jobs.length === 0) return { results: [], failures: [], attempted: 0 };

  const settled = await Promise.allSettled(jobs.map(job => job.run()));
  const results: SearchResult[] = [];
  const failures: SearchUnavailableError[] = [];

  settled.forEach((outcome, i) => {
    const job = jobs[i]!;
    if (outcome.status === 'fulfilled') {
      results.push(...outcome.value);
      return;
    }
    const failure = toSearchUnavailable(job.source, outcome.reason);
    log.warn({ source: failure.source, kind: failure.kind, err: outcome.reason }, 'search source failed');
    failures.push(failure);
  });

  return { results, failures, attempted: jobs.length };
}

/**
 * Merge hits from several backends: the same work found twice keeps the entry
 * with the richer snippet, and the caller's limit still applies.
 */
function mergeResults(results: SearchResult[], maxResults: number): SearchResult[] {
  const merged = new Map<string, SearchResult>();
  results.forEach((result, index) => {
    const key = (result.url || result.title || '').trim().toLowerCase() || `#${index}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, result);
      return;
    }
    if (!existing.snippet && result.snippet) existing.snippet = result.snippet;
    if (!existing.authors && result.authors) existing.authors = result.authors;
    if (!existing.publishedDate && result.publishedDate) existing.publishedDate = result.publishedDate;
  });
  return [...merged.values()].slice(0, maxResults);
}

export class MultiSourceSearchService implements SearchService {
  private config: MultiSourceSearchConfig;
  private crossRefSearch: CrossRefSearchService;
  private openAlexSearch: OpenAlexSearchService;
  private googlePatentsSearch: GooglePatentsSearchService;
  private usptoPatentsViewSearch: UsptoPatentsViewSearchService;
  private duckduckgoSearch: DuckDuckGoSearchService;

  constructor(config: MultiSourceSearchConfig) {
    this.config = config;
    this.crossRefSearch = new CrossRefSearchService(config.crossRef);
    this.openAlexSearch = new OpenAlexSearchService(config.openAlex);
    this.googlePatentsSearch = new GooglePatentsSearchService();
    this.usptoPatentsViewSearch = new UsptoPatentsViewSearchService();
    this.duckduckgoSearch = new DuckDuckGoSearchService();
  }

  async search(query: SearchQuery): Promise<SearchResult[]> {
    const keywordStr = query.keywords.join(' ');
    const maxResults = query.maxResults || this.config.defaultMaxResults || 10;

    // Each requested source type is one job: a dead family of sources costs its
    // own hits, not the whole result, and only a total outage throws.
    const jobs: SourceJob[] = [];
    if (query.sourceTypes.includes('patent') && this.config.serper) {
      jobs.push({ source: 'patents', run: () => this.searchPatents(keywordStr, maxResults) });
    }
    if (query.sourceTypes.includes('paper') && this.config.semanticScholar) {
      jobs.push({ source: 'papers', run: () => this.searchPapers(keywordStr, maxResults) });
    }
    if (query.sourceTypes.includes('tech_solution') && this.config.brave) {
      jobs.push({ source: 'tech-solutions', run: () => this.searchTechSolutions(keywordStr, maxResults) });
    }
    if (query.sourceTypes.includes('news') && this.config.brave) {
      jobs.push({ source: 'news', run: () => this.searchNews(keywordStr, maxResults) });
    }
    if (query.sourceTypes.includes('blog') && this.config.brave) {
      jobs.push({ source: 'blogs', run: () => this.searchBlogs(keywordStr, maxResults) });
    }

    // Unlimited merge first, then relevance-sort across source types, then cap.
    const merged = await this.collect('multi-source', jobs, Number.POSITIVE_INFINITY);
    merged.sort((a, b) => (b.snippet.length + b.title.length) - (a.snippet.length + a.title.length));
    return merged.slice(0, maxResults);
  }

  /**
   * Merge the sources that answered; throw only when every one of them failed.
   *
   * An empty array therefore means "live backends, no matches" for the query —
   * never "the network was down".
   */
  private async collect(source: string, jobs: SourceJob[], maxResults: number): Promise<SearchResult[]> {
    const { results, failures, attempted } = await runSources(jobs);

    if (attempted > 0 && failures.length === attempted) {
      // A single-source outage is already the whole story; only a genuine
      // multi-source outage needs the aggregate wrapper.
      throw failures.length === 1 ? failures[0]! : aggregateSearchFailure(source, failures);
    }

    const merged = mergeResults(results, maxResults);
    if (failures.length > 0) {
      log.debug(
        { source, failed: failures.map(f => `${f.source}:${f.kind}`), kept: merged.length },
        'partial search results',
      );
    }
    return merged;
  }

  /** Serper patent search; non-2xx is a failure, not "no patents". */
  private async searchSerperPatents(query: string, maxResults: number): Promise<SearchResult[]> {
    const response = await fetch(`${this.config.serper?.baseUrl || 'https://google.serper.dev/patents'}`, {
      method: 'POST',
      headers: {
        'X-API-KEY': this.config.serper?.apiKey || '',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ q: query, num: maxResults }),
      signal: searchTimeoutSignal(),
    });

    if (!response.ok) {
      throw new SearchUnavailableError(
        'serper',
        classifySearchFailure({ status: response.status, message: `HTTP ${response.status}` }),
        `HTTP ${response.status}`,
      );
    }

    const data: any = await response.json();
    const patents = data.patents || data.organic || [];

    return patents.slice(0, maxResults).map((p: any) => ({
      title: p.title || p.snippet?.split('\n')[0] || 'Unknown Patent',
      url: p.link || p.url || '',
      snippet: p.snippet || p.abstract || '',
      sourceType: 'patent' as ReferenceSourceType,
      publishedDate: p.date || p.publicationDate,
      authors: p.inventors ? [p.inventors].flat() : undefined,
    }));
  }

  async searchPatents(query: string, maxResults = 5): Promise<SearchResult[]> {
    log.debug({ query, maxResults }, 'searchPatents');
    const jobs: SourceJob[] = [];
    if (this.config.serper) {
      jobs.push({ source: 'serper', run: () => this.searchSerperPatents(query, maxResults) });
    }
    // Free Google Patents, free USPTO PatentsView, then OpenAlex as last resort.
    jobs.push({ source: 'google-patents', run: () => this.googlePatentsSearch.searchPatents(query, maxResults) });
    jobs.push({ source: 'uspto', run: () => this.usptoPatentsViewSearch.searchPatents(query, maxResults) });
    jobs.push({ source: 'openalex', run: () => this.openAlexSearch.searchPatents(query, maxResults) });

    return this.collect('patents', jobs, maxResults);
  }

  /** Semantic Scholar paper search; non-2xx is a failure, not "no papers". */
  private async searchSemanticScholarPapers(query: string, maxResults: number): Promise<SearchResult[]> {
    const baseUrl = this.config.semanticScholar?.baseUrl || 'https://api.semanticscholar.org/graph/v1';

    const response = await fetch(
      `${baseUrl}/paper/search?query=${encodeURIComponent(query)}&limit=${maxResults}&fields=title,abstract,authors,year,externalIds,url`,
      { signal: searchTimeoutSignal() },
    );

    if (!response.ok) {
      throw new SearchUnavailableError(
        'semantic-scholar',
        classifySearchFailure({ status: response.status, message: `HTTP ${response.status}` }),
        `HTTP ${response.status}`,
      );
    }

    const data: any = await response.json();
    const papers = data.data || [];

    return papers.slice(0, maxResults).map((p: any) => ({
      title: p.title || 'Unknown Paper',
      url: p.url || `https://www.semanticscholar.org/paper/${p.paperId}`,
      snippet: p.abstract || '',
      sourceType: 'paper' as ReferenceSourceType,
      publishedDate: p.year ? String(p.year) : undefined,
      authors: p.authors ? p.authors.map((a: any) => a.name) : undefined,
    }));
  }

  async searchPapers(query: string, maxResults = 5): Promise<SearchResult[]> {
    log.debug({ query, maxResults }, 'searchPapers');
    const jobs: SourceJob[] = [
      { source: 'semantic-scholar', run: () => this.searchSemanticScholarPapers(query, maxResults) },
      { source: 'crossref', run: () => this.crossRefSearch.searchPapers(query, maxResults) },
    ];
    return this.collect('papers', jobs, maxResults);
  }

  /** Brave web search for tech solutions; non-2xx is a failure, not "no hits". */
  private async searchBraveTechSolutions(query: string, maxResults: number): Promise<SearchResult[]> {
    const response = await fetch(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query + ' technical solution engineering')}&count=${maxResults}`,
      {
        signal: searchTimeoutSignal(),
        headers: {
          'Accept': 'application/json',
          'Accept-Encoding': 'gzip',
          'X-Subscription-Token': this.config.brave?.apiKey || '',
        },
      },
    );

    if (!response.ok) {
      throw new SearchUnavailableError(
        'brave',
        classifySearchFailure({ status: response.status, message: `HTTP ${response.status}` }),
        `HTTP ${response.status}`,
      );
    }

    const data: any = await response.json();
    const results = data.web?.results || [];

    return results.slice(0, maxResults).map((r: any) => ({
      title: r.title || '',
      url: r.url || '',
      snippet: r.description || '',
      sourceType: 'tech_solution' as ReferenceSourceType,
      publishedDate: r.page_age,
    }));
  }

  async searchTechSolutions(query: string, maxResults = 5): Promise<SearchResult[]> {
    log.debug({ query, maxResults }, 'searchTechSolutions');
    const jobs: SourceJob[] = [];
    if (this.config.brave) {
      jobs.push({ source: 'brave', run: () => this.searchBraveTechSolutions(query, maxResults) });
    }
    jobs.push({ source: 'duckduckgo', run: () => this.duckduckgoSearch.searchTechSolutions(query, maxResults) });
    jobs.push({ source: 'openalex', run: () => this.openAlexSearch.searchTechSolutions(query, maxResults) });

    return this.collect('tech-solutions', jobs, maxResults);
  }

  async searchNews(query: string, maxResults = 5): Promise<SearchResult[]> {
    if (!this.config.brave) return [];

    const response = await fetch(
      `https://api.search.brave.com/res/v1/news/search?q=${encodeURIComponent(query)}&count=${maxResults}`,
      {
        signal: searchTimeoutSignal(),
        headers: {
          'Accept': 'application/json',
          'Accept-Encoding': 'gzip',
          'X-Subscription-Token': this.config.brave.apiKey,
        },
      },
    );

    if (!response.ok) return [];

    const data: any = await response.json();
    const results = data.results || [];

    return results.slice(0, maxResults).map((r: any) => ({
      title: r.title || '',
      url: r.url || '',
      snippet: r.description || '',
      sourceType: 'news' as ReferenceSourceType,
      publishedDate: r.page_age,
    }));
  }

  async searchBlogs(query: string, maxResults = 5): Promise<SearchResult[]> {
    if (!this.config.brave) return [];

    const response = await fetch(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query + ' blog')}&count=${maxResults}`,
      {
        signal: searchTimeoutSignal(),
        headers: {
          'Accept': 'application/json',
          'Accept-Encoding': 'gzip',
          'X-Subscription-Token': this.config.brave.apiKey,
        },
      },
    );

    if (!response.ok) return [];

    const data: any = await response.json();
    const results = data.web?.results || [];

    return results.slice(0, maxResults).map((r: any) => ({
      title: r.title || '',
      url: r.url || '',
      snippet: r.description || '',
      sourceType: 'blog' as ReferenceSourceType,
      publishedDate: r.page_age,
    }));
  }
}
