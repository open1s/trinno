import { Agent, BrainOS } from '@open1s/ezbos';
import { getAgentFactory, initAgentFactory } from '../agent-factory.js';
import { getModelConfig } from '../config/model-config.js';
import { streamAgent } from '../ai/streaming.js';
import { degraded, DegradedValue } from '../ai/ai-degraded.js';
import { createModuleLogger } from '../logging/logger.js';
import {
  TRLAssessment,
  TRLEvidence,
  TRLLevel,
  TRLRange,
  TRL_TITLES,
  TRL_DESCRIPTIONS,
} from '../../domain/s_curve/value_objects.js';
import { SCurveStage } from '../../domain/s_curve/value_objects.js';
import { LocaleConfig, DEFAULT_LOCALE, getLanguagePrompt } from '../../domain/shared/i18n.js';
import trlCriteria from '../../domain/triz/trl_criteria.json';
import { buildTrlAssessorPrompt } from '../../prompts/index.js';

const log = createModuleLogger('ai-trl-assessor');

export interface TRLAssessmentInput {
  technologyName: string;
  performanceMetric: string;
  searchResults: Array<{
    title: string;
    snippet: string;
    url: string;
    publishedDate?: string;
  }>;
  userProvidedTRL?: TRLLevel | undefined;
  userReasoning?: string | undefined;
  s1Stage?: SCurveStage | undefined;
  s2Stage?: SCurveStage | undefined;
}

export interface TRLAssessmentResult {
  s1TRL: TRLAssessment;
  s2TRLRange: TRLRange;
  reconciliation: string;
  /** Set when the model produced nothing usable: the levels above are deterministic defaults, not an assessment. */
  degraded?: DegradedValue;
}

function clampTRL(value: number): TRLLevel {
  const clamped = Math.max(1, Math.min(9, Math.round(value)));
  return clamped as TRLLevel;
}

/** Deterministic assessment used when the model reply cannot be read. */
function defaultTrlAssessment(input: TRLAssessmentInput): TRLAssessmentResult {
  const defaultLevel: TRLLevel = input.userProvidedTRL || 3;

  return {
    s1TRL: {
      level: defaultLevel,
      title: TRL_TITLES[defaultLevel],
      description: TRL_DESCRIPTIONS[defaultLevel],
      evidence: [],
      confidence: input.userProvidedTRL ? 0.9 : 0.3,
      reasoning: input.userProvidedTRL
        ? `User-provided TRL ${defaultLevel}. ${input.userReasoning || ''}`
        : 'Default assessment. Provide search results for accurate TRL evaluation.',
      isUserProvided: !!input.userProvidedTRL,
    },
    s2TRLRange: {
      min: 1,
      max: 3,
      mostLikely: 2,
      reasoning: 'Default S2 range. Next-gen technology typically in early TRL stages.',
    },
    reconciliation: 'Insufficient data for reconciliation. Provide search results for detailed analysis.',
  };
}

/** The defaults, marked so no caller mistakes them for a model assessment. */
export function fallbackTrlAssessment(input: TRLAssessmentInput, reason: string): TRLAssessmentResult {
  return { ...defaultTrlAssessment(input), degraded: degraded(reason) };
}

/**
 * Read the model's TRL JSON. Pure, so the fallback is testable without a model.
 * A reply that is missing or unparsable yields marked defaults, never a bare
 * level 3 that reads like a real assessment.
 */
export function parseTrlAssessment(response: string, input: TRLAssessmentInput): TRLAssessmentResult {
  try {
    const jsonMatch = (response || '').match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);

      const s1Level = clampTRL(parsed.s1TRL?.level || 3);
      const s2Min = clampTRL(parsed.s2TRLRange?.min || 1);
      const s2Max = clampTRL(parsed.s2TRLRange?.max || 3);
      const s2MostLikely = clampTRL(parsed.s2TRLRange?.mostLikely || 2);

      return {
        s1TRL: {
          level: s1Level,
          title: TRL_TITLES[s1Level],
          description: TRL_DESCRIPTIONS[s1Level],
          evidence: (parsed.s1TRL?.evidence || []).map((e: any) => ({
            source: e.source || 'AI assessment',
            trlLevelSupported: clampTRL(e.trlLevelSupported || s1Level),
            confidence: Math.max(0, Math.min(1, e.confidence || 0.5)),
            snippet: e.snippet || '',
          })),
          confidence: Math.max(0, Math.min(1, parsed.s1TRL?.confidence || 0.5)),
          reasoning: parsed.s1TRL?.reasoning || 'AI assessment based on available evidence',
          isUserProvided: !!input.userProvidedTRL,
        },
        s2TRLRange: {
          min: s2Min,
          max: s2Max,
          mostLikely: s2MostLikely,
          reasoning: parsed.s2TRLRange?.reasoning || 'AI estimate for next-gen technology',
        },
        reconciliation: parsed.reconciliation || 'TRL and S-Curve stages are aligned',
      };
    }
  } catch (err) {
    log.warn({ err: String(err) }, 'TRL assessor: model output was not valid JSON, using default assessment');
    return fallbackTrlAssessment(input, 'model output was not valid JSON');
  }

  log.warn('TRL assessor: model returned no JSON object, using default assessment');
  return fallbackTrlAssessment(input, 'model returned no JSON object');
}

export class TRLAssessor {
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

    const criteriaSummary = Object.values(trlCriteria)
      .map((c: any) => `TRL ${c.level}: ${c.title} - Keywords: ${c.keywords.slice(0, 4).join(', ')}`)
      .join('\n');

    initAgentFactory(this.brain);

    const factory = getAgentFactory();
    const mc = getModelConfig('extract');
    const builder = factory.create({
      name: 'triz-trl-assessor',
      systemPrompt: buildTrlAssessorPrompt(langPrefix, criteriaSummary),
      temperature: 0.2,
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

  async assess(input: TRLAssessmentInput): Promise<TRLAssessmentResult> {
    await this.ensureAgent();

    const snippets = input.searchResults
      .map(r => `Title: ${r.title}\nSnippet: ${r.snippet}\nURL: ${r.url}\nDate: ${r.publishedDate || 'unknown'}`)
      .join('\n\n');

    const userInput = input.userProvidedTRL
      ? `\nUser provided TRL: ${input.userProvidedTRL}\nUser reasoning: ${input.userReasoning || 'Not provided'}`
      : '';

    const stageContext = input.s1Stage && input.s2Stage
      ? `\nS-Curve stages: S1=${input.s1Stage}, S2=${input.s2Stage}`
      : '';

    const prompt = `Assess TRL for:

Technology: ${input.technologyName}
Performance Metric: ${input.performanceMetric}${stageContext}${userInput}

Search results:
${snippets || 'No search results available. Use domain knowledge to assess.'}

Return JSON with:
{
  "s1TRL": {
    "level": 1-9,
    "evidence": [{"source": "url/title", "trlLevelSupported": 1-9, "confidence": 0-1, "snippet": "..."}],
    "confidence": 0-1,
    "reasoning": "..."
  },
  "s2TRLRange": {
    "min": 1-9,
    "max": 1-9,
    "mostLikely": 1-9,
    "reasoning": "..."
  },
  "reconciliation": "Explain any discrepancies between TRL and S-Curve stages, or confirm alignment."
}

${getLanguagePrompt(this.locale.language)}`;

    const response = await streamAgent(this.agent!, prompt);
    return parseTrlAssessment(response, input);
  }

  async close(): Promise<void> {
    if (this.agent) {
      await this.agent.close();
      this.agent = null;
    }
  }
}
