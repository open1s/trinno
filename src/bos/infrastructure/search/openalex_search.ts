import { SearchResult, SearchQuery, SearchService } from '../../domain/solution/search_port.js';
import { ReferenceSourceType } from '../../domain/solution/external_reference.js';
import {
  SearchUnavailableError,
  classifySearchFailure,
} from './search_errors.js';

export interface OpenAlexConfig {
  baseUrl?: string;
}

/** Backend name carried by every thrown failure. */
const SOURCE = 'openalex';

const DEFAULT_SELECT = 'title,doi,abstract_inverted_index,publication_date,authorships,primary_location';

function reconstructAbstract(invertedIndex: Record<string, number[]> | null | undefined): string {
  if (!invertedIndex || typeof invertedIndex !== 'object') return '';
  const wordPositions: Array<{ word: string; pos: number }> = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    let posList: number[];
    if (Array.isArray(positions) && positions.length > 0 && typeof positions[0] === 'number') {
      posList = positions as number[];
    } else if (Array.isArray(positions)) {
      posList = positions.filter(p => typeof p === 'number') as number[];
    } else {
      continue;
    }
    for (const pos of posList) {
      wordPositions.push({ word, pos });
    }
  }
  wordPositions.sort((a, b) => a.pos - b.pos);
  return wordPositions.map(w => w.word).join(' ');
}

export class OpenAlexSearchService implements SearchService {
  private config: OpenAlexConfig;

  constructor(config: OpenAlexConfig = {}) {
    this.config = config;
  }

  async search(_query: SearchQuery): Promise<SearchResult[]> {
    return [];
  }

  /**
   * Run one `/works` query and return its works.
   *
   * Throws {@link SearchUnavailableError} for a transport failure, a non-2xx
   * status or a body that is not JSON; an empty `results` array is the only
   * path that yields no works, because that is a live backend with no matches.
   */
  private async requestWorks(search: string, maxResults: number, select: string): Promise<any[]> {
    const baseUrl = this.config.baseUrl || 'https://api.openalex.org';
    const url = `${baseUrl}/works?search=${encodeURIComponent(search)}&per_page=${maxResults}&select=${select}`;

    let response: Response;
    try {
      response = await fetch(url);
    } catch (e: unknown) {
      const detail = e instanceof Error ? e.message : String(e);
      throw new SearchUnavailableError(
        SOURCE,
        classifySearchFailure({ message: detail }),
        detail || 'request failed',
        { cause: e },
      );
    }

    if (!response.ok) {
      throw new SearchUnavailableError(
        SOURCE,
        classifySearchFailure({ status: response.status, message: `HTTP ${response.status}` }),
        `HTTP ${response.status} from ${baseUrl}/works`,
      );
    }

    let data: any;
    try {
      data = await response.json();
    } catch (e: unknown) {
      throw new SearchUnavailableError(SOURCE, 'unknown', 'response was not valid JSON', { cause: e });
    }

    return Array.isArray(data?.results) ? data.results : [];
  }

  async searchPatents(query: string, maxResults = 5): Promise<SearchResult[]> {
    // OpenAlex has limited patent support. The `types` filter uses work-type
    // IDs; patent-type works exist but are rare.  Search broadly and let
    // the relevance scoring do the filtering — this gives better coverage
    // than filtering on a narrow type that may not match.
    const works = await this.requestWorks(
      query,
      maxResults,
      `${DEFAULT_SELECT},type`,
    );

    return works.map((w: any) => ({
      title: w.title || 'Unknown',
      url: w.primary_location?.landing_page_url || w.doi || '',
      snippet: reconstructAbstract(w.abstract_inverted_index) || '',
      sourceType: w.type?.toLowerCase().includes('patent') ? 'patent' as ReferenceSourceType : 'paper' as ReferenceSourceType,
      publishedDate: w.publication_date || undefined,
      authors: w.authorships?.map((a: any) => a.author?.display_name).filter(Boolean) || undefined,
    }));
  }

  async searchPapers(query: string, maxResults = 5): Promise<SearchResult[]> {
    const works = await this.requestWorks(query, maxResults, DEFAULT_SELECT);

    return works.map((w: any) => ({
      title: w.title || 'Unknown Paper',
      url: w.primary_location?.landing_page_url || w.doi || '',
      snippet: reconstructAbstract(w.abstract_inverted_index),
      sourceType: 'paper' as ReferenceSourceType,
      publishedDate: w.publication_date || undefined,
      authors: w.authorships?.map((a: any) => a.author?.display_name).filter(Boolean) || undefined,
    }));
  }

  async searchTechSolutions(query: string, maxResults = 5): Promise<SearchResult[]> {
    const works = await this.requestWorks(`${query} engineering solution`, maxResults, DEFAULT_SELECT);

    return works.map((w: any) => ({
      title: w.title || '',
      url: w.primary_location?.landing_page_url || w.doi || '',
      snippet: reconstructAbstract(w.abstract_inverted_index),
      sourceType: 'tech_solution' as ReferenceSourceType,
      publishedDate: w.publication_date || undefined,
      authors: w.authorships?.map((a: any) => a.author?.display_name).filter(Boolean) || undefined,
    }));
  }
}
