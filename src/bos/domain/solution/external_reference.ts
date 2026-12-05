export type ReferenceSourceType = 'patent' | 'paper' | 'tech_solution' | 'news' | 'blog';

export interface ExternalReference {
  url: string;
  title: string;
  sourceType: ReferenceSourceType;
  snippet: string;
  summary?: string;
  /** Absent when the relevance could not be measured (see `degraded`). */
  relevanceScore?: number;
  /**
   * Set when the value could not be produced, so no caller reads a guess as a
   * measurement. Structurally the `DegradedValue` marker from
   * infrastructure/ai/ai-degraded.ts, spelled out here so the domain layer does
   * not import infrastructure.
   */
  degraded?: { degraded: true; reason: string };
  publishedDate?: string;
  authors?: string[];
  fetchFullContent?: boolean;
}

export function createReference(
  url: string,
  title: string,
  sourceType: ReferenceSourceType,
  snippet: string,
  relevanceScore?: number,
  publishedDate?: string,
  authors?: string[],
): ExternalReference {
  return {
    url,
    title,
    sourceType,
    snippet,
    ...(relevanceScore !== undefined ? { relevanceScore } : {}),
    ...(publishedDate !== undefined ? { publishedDate } : {}),
    ...(authors !== undefined ? { authors } : {}),
  };
}

export function enrichReferenceWithSummary(
  ref: ExternalReference,
  summary: string,
): ExternalReference {
  return { ...ref, summary };
}
