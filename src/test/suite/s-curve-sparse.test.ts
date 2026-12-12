import { describe, it } from 'mocha';
import { strict as assert } from 'assert';
import { CurveFittingService, StageDetectionService } from '../../bos/domain/s_curve/services';
import { SvgCurveGenerator } from '../../bos/domain/s_curve/svg_generator';
import { SCurve } from '../../bos/domain/s_curve/entity';

/**
 * Regression: estimateFromSparseData computed L as currentY * 1.3 with no
 * floor, so a single data point with y=0 produced L=0. The stage detector then
 * divided by it ("NaN% of theoretical max", misclassified as decline) and
 * SvgCurveGenerator rendered an all-NaN path (1211 NaN occurrences measured).
 */
describe('s_curve sparse-data regression: zero-valued single point', () => {
  const svc = new CurveFittingService();

  it('fit() with a single y=0 point yields a positive finite L', () => {
    const r = svc.fit([{ x: 2024, y: 0 }]);
    assert.ok(Number.isFinite(r.parameters.L), `L was ${r.parameters.L}`);
    assert.ok(r.parameters.L > 0, `L was ${r.parameters.L}`);
  });

  it('fit() with a single non-finite y falls back to a finite L', () => {
    const r = svc.fit([{ x: 2024, y: NaN }]);
    assert.ok(Number.isFinite(r.parameters.L), `L was ${r.parameters.L}`);
    assert.ok(r.parameters.L > 0);
  });

  it('stage detection is an early phase and contains no NaN', () => {
    const { parameters } = svc.fit([{ x: 2024, y: 0 }]);
    const det = new StageDetectionService().detect(parameters, 2026, [{ x: 2024, y: 0 }]);
    assert.notEqual(det.stage, 'decline');
    assert.notEqual(det.stage, 'maturity');
    assert.ok(!det.reasoning.includes('NaN'), `reasoning was: ${det.reasoning}`);
  });

  it('the generated SVG contains no NaN', () => {
    const { parameters } = svc.fit([{ x: 2024, y: 0 }]);
    const s2 = { L: parameters.L * 1.5, k: parameters.k * 1.2, t0: parameters.t0 + 10 };
    const c = new SCurve('test tech', 'publications', parameters, s2, 'infancy', 'infancy', true, true, [{ x: 2024, y: 0 }]);
    const svg = new SvgCurveGenerator().generate(c);
    assert.ok(!svg.includes('NaN'), 'SVG contains NaN coordinates');
  });

  it('normal sparse data is unaffected', () => {
    const r = svc.fit([{ x: 2024, y: 42 }]);
    assert.equal(r.parameters.L, 54.6);
  });
});
