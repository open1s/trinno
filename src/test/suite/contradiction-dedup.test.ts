import { describe, it } from 'mocha';
import { strict as assert } from 'assert';
import {
  normalizeParamName,
  contradictionKey,
  dedupeContradictions,
  formatDedupeSummary,
  type ContradictionRow,
} from '../../bos/infrastructure/triz/contradiction_dedup.js';

function rows(...entries: ContradictionRow[]): ContradictionRow[] {
  return entries;
}

describe('Contradiction dedup: parameter normalization', () => {
  it('collapses case, whitespace and punctuation variants', () => {
    const variants = [
      'Weight of moving object',
      'weight of moving object',
      '  WEIGHT   of moving object  ',
      'Weight  of  moving  object.',
      'the weight of moving object',
    ];
    const expected = normalizeParamName('Weight of moving object');
    for (const variant of variants) {
      assert.equal(normalizeParamName(variant), expected, `variant "${variant}"`);
    }
  });

  it('strips a "parameter"/"参数" keyword and a leading parameter number', () => {
    const canonical = normalizeParamName('Weight of moving object');
    assert.equal(normalizeParamName('Parameter 1 - Weight of moving object'), canonical);
    assert.equal(normalizeParamName('参数 2 - Weight of moving object'), canonical);
    assert.equal(normalizeParamName('#7 Weight of moving object'), canonical);
    assert.equal(normalizeParamName('TRIZ parameter 39: Weight of moving object'), canonical);
    // Wording wins over the index: a stray number never renames the parameter.
    assert.notEqual(normalizeParamName('参数 2 - Weight of moving object'), normalizeParamName('参数 2'));
  });

  it('folds a bare classic parameter index onto the canonical 39-name table', () => {
    assert.equal(normalizeParamName('9'), normalizeParamName('Speed'));
    assert.equal(normalizeParamName('参数 9'), normalizeParamName('Speed'));
    assert.equal(normalizeParamName('Parameter 22'), normalizeParamName('Loss of energy'));
  });

  it('keeps unknown wording instead of inventing a canonical name', () => {
    assert.equal(normalizeParamName('Battery mass'), 'battery mass');
    assert.equal(normalizeParamName('  '), '');
    assert.equal(normalizeParamName('99'), '99');
  });
});

describe('Contradiction dedup: contradiction keys', () => {
  it('gives wording variants of the same pair one key', () => {
    assert.equal(
      contradictionKey('Speed', 'Loss of energy'),
      contradictionKey('参数 9 - speed', 'loss of ENERGY'),
    );
  });

  it('keeps (A, B) and (B, A) distinct', () => {
    assert.notEqual(contradictionKey('Speed', 'Force'), contradictionKey('Force', 'Speed'));
  });
});

describe('Contradiction dedup: merging rows', () => {
  it('unions overlapping principles, sums counts and keeps the first wording', () => {
    const input = rows(
      { improving: 'Speed', worsening: 'Loss of energy', principles: [35, 27], count: 2 },
      { improving: 'speed', worsening: 'loss of energy', principles: [27, 10], count: 3 },
    );
    const result = dedupeContradictions(input);

    assert.equal(result.merged, 1);
    assert.equal(result.rows.length, 1);
    assert.deepEqual(result.rows[0]!.principles, [35, 27, 10]);
    assert.equal(result.rows[0]!.count, 5);
    assert.equal(result.rows[0]!.improving, 'Speed');
    assert.equal(result.rows[0]!.worsening, 'Loss of energy');
    assert.deepEqual(result.duplicates, [
      { key: contradictionKey('Speed', 'Loss of energy'), survivorIndex: 0, mergedIndices: [1], mergedCount: 1 },
    ]);
    assert.equal(formatDedupeSummary(result.merged), '1 duplicate contradictions merged');
  });

  it('never drops a principle and sums a "frequency" alias too', () => {
    const result = dedupeContradictions(rows(
      { improving: 'Speed', worsening: 'Force', principles: [1, 2], frequency: 4 },
      { improving: 'Speed ', worsening: 'Force', principles: [2, 3], frequency: 1 },
    ));
    assert.deepEqual([...result.rows[0]!.principles!].sort(), [1, 2, 3]);
    assert.equal(result.rows[0]!.frequency, 5);
    assert.equal(result.merged, 1);
  });

  it('merges a row with an empty principle list into its duplicate', () => {
    const result = dedupeContradictions(rows(
      { improving: 'Speed', worsening: 'Stability', principles: [11] },
      { improving: '参数 9 - Speed', worsening: 'stability', principles: [] },
      { improving: 'Speed', worsening: 'Stability' },
    ));
    assert.equal(result.merged, 2);
    assert.equal(result.rows.length, 1);
    assert.deepEqual(result.rows[0]!.principles, [11]);
  });

  it('merges rows that carry no principles at all', () => {
    const result = dedupeContradictions(rows(
      { improving: 'Speed', worsening: 'Loss of time' },
      { improving: 'speed', worsening: 'loss of time' },
    ));
    assert.equal(result.merged, 1);
    assert.equal(result.rows.length, 1);
  });

  it('keeps the order of surviving rows stable', () => {
    const result = dedupeContradictions(rows(
      { improving: 'Speed', worsening: 'Force', principles: [1] },
      { improving: 'Reliability', worsening: 'Device complexity', principles: [2] },
      { improving: 'speed', worsening: 'force', principles: [3] },
      { improving: 'Productivity', worsening: 'Loss of time', principles: [4] },
    ));
    assert.deepEqual(result.rows.map(r => r.improving), ['Speed', 'Reliability', 'Productivity']);
    assert.deepEqual(result.duplicates.map(d => d.mergedIndices), [[2]]);
  });

  it('is idempotent: deduping deduped rows changes nothing', () => {
    const first = dedupeContradictions(rows(
      { improving: 'Speed', worsening: 'Loss of energy', principles: [35, 27], count: 1 },
      { improving: '参数 9 - speed', worsening: 'loss of energy', principles: [27, 10], count: 2 },
      { improving: 'Speed', worsening: 'Force', principles: [18], count: 1 },
    ));
    const second = dedupeContradictions(first.rows);
    assert.equal(second.merged, 0);
    assert.deepEqual(second.duplicates, []);
    assert.deepEqual(second.rows, first.rows);
  });

  it('does not mutate the input rows', () => {
    const input = rows(
      { improving: 'Speed', worsening: 'Force', principles: [1] },
      { improving: 'speed', worsening: 'force', principles: [2] },
    );
    dedupeContradictions(input);
    assert.deepEqual(input[0]!.principles, [1]);
    assert.deepEqual(input[1]!.principles, [2]);
  });

  it('returns an empty result for an empty matrix', () => {
    const result = dedupeContradictions([]);
    assert.deepEqual(result.rows, []);
    assert.equal(result.merged, 0);
    assert.deepEqual(result.duplicates, []);
    assert.equal(formatDedupeSummary(0), '0 duplicate contradictions merged');
  });
});
