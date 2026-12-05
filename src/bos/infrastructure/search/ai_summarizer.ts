import { Agent, BrainOS } from '@open1s/ezbos';
import { getAgentFactory, initAgentFactory } from '../agent-factory.js';
import { getModelConfig } from '../config/model-config.js';
import { streamAgent } from '../ai/streaming.js';
import { degraded, DegradedValue } from '../ai/ai-degraded.js';
import { createModuleLogger } from '../logging/logger.js';
import { LocaleConfig, DEFAULT_LOCALE, getLanguagePrompt } from '../../domain/shared/i18n.js';
import { buildSummarizerPrompt } from '../../prompts/index.js';

const log = createModuleLogger('ai-summarizer');

export interface SummarizationResult {
  summary: string;
  keyFindings: string[];
  relevanceToProblem: string;
  trizPrinciples: string[];
  confidence?: number;
  /** Set when the model returned nothing usable: the fields above are then not model output. */
  degraded?: DegradedValue;
}

/**
 * Parse the model's relevance answer into a score, or say the score is
 * unavailable. Pure, so the fallback is testable without a model.
 */
export function parseRelevanceScore(response: string): number | DegradedValue {
  const match = (response || '').match(/\d+/);
  if (!match) {
    return degraded('Summarizer returned no numeric relevance score');
  }
  const score = parseInt(match[0], 10);
  if (!Number.isFinite(score)) {
    return degraded(`Summarizer relevance score was not a number: "${match[0]}"`);
  }
  return Math.min(100, score);
}

/**
 * Turn a raw summarizer reply into a result.
 *
 * A reply with no usable text is marked degraded with empty fields instead of
 * being dressed up as a summary with a "Not specified" relevance: an empty
 * answer is not a finding about the document.
 */
export function parseSummarization(response: string): SummarizationResult {
  const trimmed = (response || '').trim();
  const emptyReply = trimmed.length === 0
    || ['{}', '[]', 'null', 'undefined'].includes(trimmed.toLowerCase());
  if (emptyReply) {
    return {
      summary: '',
      keyFindings: [],
      relevanceToProblem: '',
      trizPrinciples: [],
      degraded: degraded('Summarizer returned no usable text'),
    };
  }

  const lines = (response || '').split('\n').filter(l => l.trim());

  let summary = '';
  const keyFindings: string[] = [];
  let relevanceToProblem = '';
  const trizPrinciples: string[] = [];

  let section = 'summary';
  for (const line of lines) {
    const lower = line.toLowerCase();
    if (lower.includes('summary') || lower.includes('overview')) {
      section = 'summary';
      summary += line.replace(/^.*?:\s*/, '') + ' ';
    } else if (lower.includes('key finding') || lower.includes('finding') || lower.includes('bullet')) {
      section = 'findings';
    } else if (lower.includes('relevance') || lower.includes('relates')) {
      section = 'relevance';
      relevanceToProblem += line.replace(/^.*?:\s*/, '') + ' ';
    } else if (lower.includes('triz') || lower.includes('principle')) {
      section = 'principles';
      trizPrinciples.push(line.replace(/^.*?:\s*/, '').replace(/^[-*•]\s*/, ''));
    } else if (line.startsWith('-') || line.startsWith('*') || line.startsWith('•')) {
      if (section === 'findings') {
        keyFindings.push(line.replace(/^[-*•]\s*/, ''));
      } else if (section === 'principles') {
        trizPrinciples.push(line.replace(/^[-*•]\s*/, ''));
      } else {
        summary += line + ' ';
      }
    } else {
      if (section === 'summary') summary += line + ' ';
      else if (section === 'relevance') relevanceToProblem += line + ' ';
    }
  }

  return {
    summary: summary.trim() || trimmed.slice(0, 200),
    keyFindings: keyFindings.length > 0 ? keyFindings : [trimmed.slice(0, 100)],
    relevanceToProblem: relevanceToProblem.trim() || 'Not specified',
    trizPrinciples,
  };
}

export interface SummarizeOptions {
  onThinking?: (text: string) => void;
  showThinking?: boolean;
}

export class AISummarizer {
  private agent: Agent | null = null;
  /** In-flight lazy start, so two callers cannot start two agents. */
  private initializing: Promise<void> | null = null;
  private brain: BrainOS | null = null;
  private locale: LocaleConfig;

  constructor(brain?: BrainOS, locale?: LocaleConfig) {
    this.brain = brain || null;
    this.locale = locale || DEFAULT_LOCALE;
  }

  async initialize(): Promise<void> {
    if (this.agent) return;
    if (!this.brain) {
      this.brain = new BrainOS();
      await this.brain.start();
    }

    const langPrefix = this.locale.language === 'zh'
      ? '【中文模式】你必须用中文进行所有思考、推理和输出。\n\n'
      : '';

    initAgentFactory(this.brain);

    const factory = getAgentFactory();
    const mc = getModelConfig('extract');
    const builder = factory.create({
      name: 'triz-summarizer',
      systemPrompt: buildSummarizerPrompt(langPrefix),
      temperature: 0.3,
      ...(mc.model ? { model: mc.model } : {}),
      ...(mc.baseUrl ? { baseUrl: mc.baseUrl } : {}),
      ...(mc.apiKey ? { apiKey: mc.apiKey } : {}),
      ...(mc.apiMode ? { apiMode: mc.apiMode } : {}),
      ...(mc.reasoningEffort ? { reasoningEffort: mc.reasoningEffort } : {}),
    });

    this.agent = await builder.start();
  }

  async dispose(): Promise<void> {
    if (this.agent) {
      try { await this.agent.stop(); } catch { }
      this.agent = null;
    }
  }

  /**
   * The started agent, starting it if needed - once.
   * Two tool calls in one turn can ask at the same moment; without this the
   * second start would replace the agent the first is already streaming on.
   */
  private async ensureAgent(): Promise<Agent> {
    if (!this.agent) {
      if (!this.initializing) {
        this.initializing = this.initialize().finally(() => {
          this.initializing = null;
        });
      }
      await this.initializing;
    }
    return this.agent!;
  }

  async summarizeSnippet(
    title: string,
    snippet: string,
    problemDescription: string,
    options?: SummarizeOptions,
  ): Promise<SummarizationResult> {
    await this.ensureAgent();

    const hasContent = snippet && snippet.trim().length > 10;
    const showThinking = options?.showThinking ?? false;

    const prompt = hasContent
      ? `Summarize this search result in the context of the given problem.

Problem: ${problemDescription}

Title: ${title}
Snippet: ${snippet}

Provide:
1. Summary (2-3 sentences, be specific and technical)
2. Key findings (bullet points of concrete technical details)
3. Relevance: How this specifically helps solve the problem
4. TRIZ principles demonstrated (if the technology maps to any of the 40 inventive principles)

${getLanguagePrompt(this.locale.language)}`
      : `WARNING: This search result has NO snippet content.

Problem: ${problemDescription}

Title: ${title}

CRITICAL INSTRUCTIONS:
- You have NO snippet or abstract to work with.
- DO NOT fabricate, speculate, or guess what the document contains.
- Your response MUST be limited to a brief statement acknowledging the lack of data.

Respond with EXACTLY:
1. Summary: "No content available. A search result was found with the title above, but no abstract or full text is accessible for analysis."
2. Key findings: "No key findings — insufficient data. The title suggests this may relate to the topic, but without content, no specific findings can be reported."
3. Relevance: "Cannot assess relevance without document content. The title appears related to the problem domain, but concrete assessment requires abstract or full text."
4. TRIZ principles: [none]

If you see actual content in the snippet field, respond normally. Otherwise, follow the instructions above exactly.

${getLanguagePrompt(this.locale.language)}`;

    const response = await streamAgent(this.agent!, prompt, {
      onThinking: options?.onThinking,
      showThinking,
    } as any);
    return this.parseResponse(response);
  }

  async summarizeFullContent(
    title: string,
    content: string,
    problemDescription: string,
    options?: SummarizeOptions,
  ): Promise<SummarizationResult> {
    await this.ensureAgent();

    const truncated = content.slice(0, 8000);

    const prompt = `Summarize this full document in the context of the given problem.

Problem: ${problemDescription}

Title: ${title}
Content: ${truncated}

Provide:
1. Summary (2-3 sentences)
2. Key findings (bullet points)
3. Relevance to the problem
4. TRIZ principles demonstrated (if any)

${getLanguagePrompt(this.locale.language)}`;

    const response = await streamAgent(this.agent!, prompt, {
      onThinking: options?.onThinking,
    } as any);
    return this.parseResponse(response);
  }

  async assessRelevance(
    snippet: string,
    problemDescription: string,
  ): Promise<number | DegradedValue> {
    await this.ensureAgent();

    const prompt = `Rate the relevance of this content to the problem on a scale of 0-100.

Problem: ${problemDescription}
Content: ${snippet}

Return ONLY a number between 0 and 100.`;

    const response = await streamAgent(this.agent!, prompt);
    const score = parseRelevanceScore(response);
    if (typeof score !== 'number') {
      // No score, no substitute: the caller must decide what to do with an
      // unmeasured relevance rather than rank on an invented number.
      log.warn({ reason: score.reason }, 'Summarizer relevance: model returned no usable score');
    }
    return score;
  }

  private parseResponse(response: string): SummarizationResult {
    return parseSummarization(response);
  }

  async close(): Promise<void> {
    if (this.agent) {
      await this.agent.close();
      this.agent = null;
    }
  }
}
