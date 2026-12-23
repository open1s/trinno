import { ContradictionMatrix } from '../contradiction/matrix.js';
import { getPrincipleByIndex } from '../principle/entity.js';
import { PrincipleEngine } from '../principle/services.js';
import { getParameterByIndex } from '../principle/parameters.js';
import type { ArizResult } from './engine.js';
import { ARIZ_STAGE_BLUEPRINT, SEPARATION_PRINCIPLES } from './stages.js';

/**
 * Proof-carrying ARIZ: every TRIZ claim the engine emits is re-checked here by
 * a pure checker that reads only the public ArizResult (not engine internals),
 * so a bug in the prover cannot certify itself. Three-valued on purpose:
 *
 *   proved   — the witness was verified against the rule;
 *   unproved — the claim is honest but open (an input the analyst still owes);
 *   refuted  — a rule is violated; the analysis must not be used as certified.
 *
 * The checker is the trusted computing base. It never calls AI and never
 * consults the engine's notes to decide a status.
 */

export type ObligationStatus = 'proved' | 'unproved' | 'refuted';

export interface ArizObligation {
  id: string;
  /** The rule that must hold. */
  statement: string;
  status: ObligationStatus;
  /** Witness when proved, missing input when unproved, counter-example when refuted. */
  evidence: string;
}

export interface ArizProof {
  verdict: ObligationStatus;
  obligations: ArizObligation[];
  proved: number;
  unproved: number;
  refuted: number;
}

const validParam = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 39;

function obligation(
  id: string,
  statement: string,
  status: ObligationStatus,
  evidence: string,
): ArizObligation {
  return { id, statement, status, evidence };
}

function findingsOf(result: ArizResult, id: ArizResult['stages'][number]['id']): string[] {
  return result.stages.find(stage => stage.id === id)?.findings ?? [];
}

/** The certified parameter pair, or undefined when the pair is absent/invalid/repeated. */
function certifiedPair(result: ArizResult): { improving: number; worsening: number } | undefined {
  const i = result.input.improvingParameter;
  const w = result.input.worseningParameter;
  return validParam(i) && validParam(w) && i !== w ? { improving: i, worsening: w } : undefined;
}

/** Parameter numbers or principle numbers the narrative cites outside the certified set. */
export function checkArizNarrative(result: ArizResult, narrative: string): string[] {
  const violations: string[] = [];
  const certifiedPrinciples = new Set(result.principles.map(p => p.index));
  const pair = certifiedPair(result);
  const certifiedParams = new Set<number>(pair ? [pair.improving, pair.worsening] : []);

  // Numeric citations in English and Chinese: "principle #15", "原理15", "参数 9".
  for (const match of narrative.matchAll(/(?:\bprinciples?|原理)\s*#?\s*(\d{1,2})\b/gi)) {
    const n = Number.parseInt(match[1]!, 10);
    if (!certifiedPrinciples.has(n)) {
      violations.push(`${match[0].trim()} is not among the certified principles (${[...certifiedPrinciples].join(', ') || 'none'})`);
    }
  }
  for (const match of narrative.matchAll(/(?:\bparameters?|参数)\s*#?\s*(\d{1,2})\b/gi)) {
    const n = Number.parseInt(match[1]!, 10);
    if (!certifiedParams.has(n)) {
      violations.push(`${match[0].trim()} is not among the certified parameter pair (${pair ? `#${pair.improving} vs #${pair.worsening}` : 'none supplied'})`);
    }
  }
  return violations;
}

/**
 * Discharge (or fail) the ARIZ proof obligations over a finished analysis.
 * `narrative` is checked as an extra obligation only when supplied — an AI
 * narrative must stay inside the certified parameter pair and principle set.
 */
export function checkArizProof(result: ArizResult, narrative?: string | null): ArizProof {
  const obligations: ArizObligation[] = [];

  // O1 — the walk is complete: all 8 stages, in blueprint order, every stage says something.
  const expectedIds = ARIZ_STAGE_BLUEPRINT.map(s => s.id);
  const actualIds = result.stages.map(s => s.id);
  const emptyStages = result.stages.filter(s => s.findings.length === 0).map(s => s.id);
  const walkOk = expectedIds.length === actualIds.length && expectedIds.every((id, i) => id === actualIds[i]);
  obligations.push(obligation(
    'stages_complete',
    'All 8 ARIZ stages are present in order and each carries at least one finding.',
    walkOk && emptyStages.length === 0 ? 'proved' : 'refuted',
    walkOk
      ? (emptyStages.length === 0 ? `8/8 stages filled (${actualIds.join(' -> ')})` : `stages with no findings: ${emptyStages.join(', ')}`)
      : `stage order ${actualIds.join(' -> ')} differs from the ARIZ blueprint`,
  ));

  // O2 — the technical contradiction is a real one: two different TRIZ parameters in 1..39.
  const pair = certifiedPair(result);
  const iRaw = result.input.improvingParameter;
  const wRaw = result.input.worseningParameter;
  const iName = pair ? getParameterByIndex(pair.improving)?.name ?? `#${pair.improving}` : '';
  const wName = pair ? getParameterByIndex(pair.worsening)?.name ?? `#${pair.worsening}` : '';
  obligations.push(obligation(
    'contradiction_pair',
    'The technical contradiction is stated as two distinct TRIZ parameters in 1..39.',
    pair ? 'proved' : 'unproved',
    pair
      ? `#${pair.improving} (${iName}) vs #${pair.worsening} (${wName})`
      : `no certified pair: improving=${String(iRaw)}, worsening=${String(wRaw)}` +
        (iRaw !== undefined && wRaw !== undefined && validParam(iRaw) && validParam(wRaw) && iRaw === wRaw ? ' (same parameter)' : ''),
  ));

  // O3 — every cited principle is traceable to its real source: the matrix cell or a keyword fallback.
  const traceProblems: string[] = [];
  const matrix = ContradictionMatrix.getInstance();
  const keywordCertified = new Set(
    new PrincipleEngine().searchPrinciples((result.input.problem || '').trim(), { limit: 6 }).map(p => p.index),
  );
  const matrixCell = pair ? matrix.lookup(pair.improving, pair.worsening) : [];
  for (const ref of result.principles) {
    if (!getPrincipleByIndex(ref.index)) {
      traceProblems.push(`#${ref.index} is not one of the 40 inventive principles`);
      continue;
    }
    if (ref.rationale.includes('Contradiction matrix cell')) {
      if (!pair) {
        traceProblems.push(`#${ref.index} claims a matrix cell with no certified pair`);
      } else if (!matrixCell.includes(ref.index)) {
        traceProblems.push(`#${ref.index} claims cell (${pair.improving} vs ${pair.worsening}) but is not in it`);
      }
    } else if (ref.rationale.includes('Keyword match')) {
      if (!keywordCertified.has(ref.index)) {
        traceProblems.push(`#${ref.index} claims a keyword match the problem statement does not support`);
      }
    } else {
      traceProblems.push(`#${ref.index} has no recognised provenance (${ref.rationale})`);
    }
  }
  if (pair && matrixCell.length > 0) {
    const cited = new Set(result.principles.map(p => p.index));
    const missing = matrixCell.filter(n => !cited.has(n) && getPrincipleByIndex(n));
    if (missing.length > 0) traceProblems.push(`matrix cell principles not cited: ${missing.map(n => `#${n}`).join(', ')}`);
  }
  const principlesStatus: ObligationStatus =
    traceProblems.length > 0 ? 'refuted'
    : result.principles.length === 0 ? 'unproved'
    : 'proved';
  obligations.push(obligation(
    'principles_certified',
    'Every candidate principle exists in the 40-principle catalogue and is traceable to the matrix cell or to a keyword fallback the statement supports.',
    principlesStatus,
    traceProblems.length > 0
      ? traceProblems.join('; ')
      : result.principles.length === 0
        ? 'no candidate principles produced'
        : `${result.principles.length} principle(s) traced: ${result.principles.map(p => `#${p.index}`).join(', ')}`,
  ));

  // O4 — the IFR puts the function on the object itself, with no extra tooling, cost or harm.
  const ifr = findingsOf(result, 'ifr').join(' ');
  const subject = result.input.product || 'the object itself';
  const ifrOk = /IFR:/.test(ifr) && /without cost or harm/i.test(ifr) && (result.input.product ? ifr.includes(result.input.product) : true);
  obligations.push(obligation(
    'ifr_self',
    'The Ideal Final Result assigns the function to the object itself without extra tooling, cost or harm.',
    ifrOk ? 'proved' : 'refuted',
    ifrOk ? `IFR subject: ${subject}` : `IFR stage does not state the ideal form for "${subject}"`,
  ));

  // O5 — the physical contradiction names one element and demands A and not-A of it.
  const pc = findingsOf(result, 'physical_contradiction').join(' ');
  const element = result.input.product || result.input.system;
  const pcNamed = !element || pc.includes(element);
  const pcFormulated = /Element in conflict: \S/.test(pc) && (/must be both A and not-A/i.test(pc) || /at the same time/i.test(pc));
  obligations.push(obligation(
    'physical_contradiction',
    'The physical contradiction names the single element in conflict and states opposite requirements on it.',
    element && pcNamed && pcFormulated ? 'proved' : element ? 'refuted' : 'unproved',
    element
      ? (pcNamed && pcFormulated ? `element: ${element}` : `conflict element "${element}" or the opposite-state requirement missing`)
      : 'no product/system supplied — the analyst must name the element in conflict',
  ));

  // O6 — all four separation principles are offered.
  const kinds = result.separation.map(s => s.kind);
  const expectedKinds = SEPARATION_PRINCIPLES.map(s => s.kind);
  const sepOk = kinds.length === expectedKinds.length && expectedKinds.every((k, i) => k === kinds[i])
    && findingsOf(result, 'separation').length === expectedKinds.length;
  obligations.push(obligation(
    'separation_cover',
    'The four separation principles (time, space, condition, whole/parts) are all present.',
    sepOk ? 'proved' : 'refuted',
    sepOk ? 'time, space, condition, whole_parts' : `separation kinds found: ${kinds.join(', ') || 'none'}`,
  ));

  // O7 — the Su-Field class matches the components that were actually supplied.
  const su = result.suField;
  if (!su) {
    obligations.push(obligation(
      'sufield_consistent',
      'The Su-Field model is classed consistently with the supplied components.',
      'unproved',
      'Su-Field not modelled — supply tool (S1), product (S2) and field',
    ));
  } else {
    // Blank (whitespace-only) components are not components: match the
    // Su-Field service, which trims before classifying.
    const supplied = (value: string | undefined): boolean => typeof value === 'string' && value.trim().length > 0;
    const complete = supplied(result.input.tool) && supplied(result.input.product) && supplied(result.input.field);
    const classOk = complete ? su.type !== 'incomplete' : su.type === 'incomplete';
    const solutionsOk = su.standardSolutions.length > 0;
    obligations.push(obligation(
      'sufield_consistent',
      'The Su-Field class matches the components supplied, and the class carries standard solutions.',
      classOk && solutionsOk ? 'proved' : 'refuted',
      classOk && solutionsOk
        ? `class ${su.type} with ${su.standardSolutions.length} standard solution(s)`
        : `class ${su.type} is inconsistent with ${complete ? 'complete' : 'partial'} components` +
          (solutionsOk ? '' : ' and has no standard solutions'),
    ));
  }

  // O8 — the ideality rule is stated (ratio, offset denominator, no added part).
  const ideality = findingsOf(result, 'ideality').join(' ');
  const idealityOk = /Benefits \/ \(Costs \+ Harms\)/.test(ideality) && /add 1 to the denominator/i.test(ideality) && /adding a component/i.test(ideality);
  obligations.push(obligation(
    'ideality_rule',
    'The ideality check states Ideality = Benefits / (Costs + Harms) with the zero-cost offset and rejects added components.',
    idealityOk ? 'proved' : 'refuted',
    idealityOk ? 'ratio + offset + no-added-part rule stated' : 'ideality stage is missing the formula, the offset or the added-component rule',
  ));

  // O9 — the plan ends in a measurable first experiment tied to the pair.
  const plan = findingsOf(result, 'plan').join(' ');
  const planTest = /measurable acceptance test/i.test(plan);
  const planExperiment = pair
    ? /First experiment:/.test(plan) && plan.includes(iName) && plan.includes(wName)
    : /baseline/i.test(plan);
  obligations.push(obligation(
    'plan_measurable',
    'The plan names a measurable acceptance test and a first experiment against the certified pair.',
    planTest && planExperiment ? 'proved' : 'refuted',
    planTest && planExperiment
      ? (pair ? `first experiment on ${iName} while ${wName} does not worsen` : 'baseline + threshold recorded')
      : `acceptance test=${planTest}, first experiment against the pair=${planExperiment}`,
  ));

  // O10 — the AI narrative may compress the stages but must not invent sources.
  if (typeof narrative === 'string' && narrative.trim().length > 0) {
    const violations = checkArizNarrative(result, narrative);
    obligations.push(obligation(
      'narrative_grounded',
      'The AI narrative cites only the certified parameter pair and certified principles.',
      violations.length === 0 ? 'proved' : 'refuted',
      violations.length === 0 ? 'no uncertified parameter or principle cited' : violations.join('; '),
    ));
  }

  const refuted = obligations.filter(o => o.status === 'refuted').length;
  const unproved = obligations.filter(o => o.status === 'unproved').length;
  const proved = obligations.filter(o => o.status === 'proved').length;
  const verdict: ObligationStatus = refuted > 0 ? 'refuted' : unproved > 0 ? 'unproved' : 'proved';
  return { verdict, obligations, proved, unproved, refuted };
}
