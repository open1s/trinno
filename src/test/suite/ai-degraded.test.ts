import { describe, it } from 'mocha';
import { strict as assert } from 'assert';
import { degraded, isDegraded } from '../../bos/infrastructure/ai/ai-degraded.js';
import { parseRelevanceScore, parseSummarization } from '../../bos/infrastructure/search/ai_summarizer.js';
import { parseTrlAssessment, TRLAssessmentInput } from '../../bos/infrastructure/triz/trl_assessor.js';
import { parseEstimate } from '../../bos/infrastructure/s_curve/ai_estimator.js';
import { parseExtractedData } from '../../bos/infrastructure/s_curve/ai_data_extractor.js';

const trlInput: TRLAssessmentInput = {
  technologyName: 'solid-state batteries',
  performanceMetric: 'Wh/kg',
  searchResults: [],
};

describe('ai degraded marker', () => {
  it('marks a value with a reason and nothing else', () => {
    const marker = degraded('model returned no JSON');
    assert.deepEqual(marker, { degraded: true, reason: 'model returned no JSON' });
    assert.equal(marker.degraded, true);
    assert.equal(marker.reason, 'model returned no JSON');
  });

  it('recognises only well-formed markers', () => {
    assert.equal(isDegraded(degraded('no score')), true);
    assert.equal(isDegraded({ degraded: true, reason: 'x' }), true);

    // Anything a caller could mistake for a real measurement is not degraded.
    for (const value of [50, 0, '50', '', null, undefined, {}, [], { degraded: true }]) {
      assert.equal(isDegraded(value), false, `${JSON.stringify(value)} must not read as degraded`);
    }
  });
});

describe('model fallbacks are marked, not invented', () => {
  it('reports an unparsable relevance answer as degraded instead of a default score', () => {
    const result = parseRelevanceScore('The content looks quite relevant, I would say.');
    assert.equal(isDegraded(result), true);
    assert.equal(typeof result, 'object', 'a missing score must not come back as a number');
    assert.match((result as { reason: string }).reason, /no numeric relevance score/);

    assert.equal(isDegraded(parseRelevanceScore('')), true);
  });

  it('still parses a real relevance answer and clamps it', () => {
    assert.equal(parseRelevanceScore('85'), 85);
    assert.equal(parseRelevanceScore('Relevance: 72/100'), 72);
    assert.equal(parseRelevanceScore('120'), 100);
  });

  it('marks an empty summarizer reply instead of returning it as a summary', () => {
    const empty = parseSummarization('');
    assert.equal(isDegraded(empty.degraded), true);
    assert.equal(empty.summary, '');
    assert.deepEqual(empty.keyFindings, []);
    assert.equal(empty.relevanceToProblem, '', 'an absent relevance must not read as "Not specified"');

    assert.equal(isDegraded(parseSummarization('   ').degraded), true);
    assert.equal(isDegraded(parseSummarization('{}').degraded), true);
  });

  it('leaves a real summarizer reply unmarked', () => {
    const real = parseSummarization('Summary: Solid electrolytes raise energy density.\nKey findings:\n- Sulfide electrolytes conduct well\nRelevance: directly addresses the metric');
    assert.equal(real.degraded, undefined);
    assert.match(real.summary, /Solid electrolytes/);
    assert.equal(real.keyFindings.length, 1);
  });

  it('marks a TRL assessment built from an unreadable reply', () => {
    const result = parseTrlAssessment('I am unable to assess this technology.', trlInput);
    assert.equal(isDegraded(result.degraded), true);
    assert.match(result.degraded!.reason, /no JSON object/);
    assert.equal(result.s1TRL.level, 3, 'the deterministic default is kept, but flagged');

    const invalid = parseTrlAssessment('{ "s1TRL": { "level": 4 ', trlInput);
    assert.equal(isDegraded(invalid.degraded), true, 'a truncated object is a degradation, not an assessment');
  });

  it('does not mark a TRL assessment parsed from real JSON', () => {
    const result = parseTrlAssessment('{"s1TRL":{"level":6,"confidence":0.8,"reasoning":"pilot plant"},"s2TRLRange":{"min":2,"max":4,"mostLikely":3}}', trlInput);
    assert.equal(result.degraded, undefined);
    assert.equal(result.s1TRL.level, 6);
    assert.equal(result.s2TRLRange.mostLikely, 3);
  });

  it('marks an unreadable S-curve estimate and says why in its reasoning', () => {
    const result = parseEstimate('No estimate can be produced from this.', 'solid-state batteries');
    assert.equal(isDegraded(result.degraded), true);
    assert.match(result.reasoning, /LLM failure/);
    assert.equal(result.estimatedParameters.L, 100, 'defaults stay plottable but are flagged as defaults');

    const real = parseEstimate('{"L":180,"k":0.4,"t0":2031,"estimatedStage":"growth","s2Offset":12}', 'solid-state batteries');
    assert.equal(real.degraded, undefined);
    assert.equal(real.estimatedParameters.L, 180);
  });

  it('marks failed S-curve data extraction so empty data is not read as "no data exists"', () => {
    const failed = parseExtractedData('Here is what I found: nothing I can parse.', []);
    assert.equal(isDegraded(failed.degraded), true);
    assert.deepEqual(failed.dataPoints, []);
    assert.match(failed.reasoning, /LLM failure/);

    // A readable reply with no data points is a valid answer, so it is NOT degraded.
    const empty = parseExtractedData('{"dataPoints":[],"milestones":[],"reasoning":"none found"}', []);
    assert.equal(empty.degraded, undefined);
    assert.deepEqual(empty.dataPoints, []);
  });
});
