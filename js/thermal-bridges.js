/**
 * Veonin — js/thermal-bridges.js — v0.70.0
 *
 * The thermal bridge allowance ΔU_WB, as a choice rather than a blank field.
 *
 * IT DOES NOT FOLLOW FROM THE BUILDING YEAR, and that is the useful thing to
 * know. It follows from what can be DEMONSTRATED about the junctions. A 1960s
 * house whose junctions were reworked to the Beiblatt 2 examples may use the
 * reduced figure; a new build where nobody documented them may not. Age is
 * evidence about insulation levels, which is why era-defaults.js exists, but
 * it is not evidence about junction detailing.
 *
 * So this is a list of the recognised cases, and the user picks the one they
 * are in. That is answerable — "did anyone do an equivalence proof?" — where
 * "what is your ΔU?" is not.
 *
 * GERMANY. The values are fixed by GEG and DIN 4108 Beiblatt 2:
 *   0,15  massive construction with INTERNAL insulation
 *   0,10  no proof at all — the default, and deliberately punitive
 *   0,05  equivalence proof, category A (also the GEG reference building)
 *   0,03  equivalence proof, category B
 *   below detailed calculation per junction, individually
 *
 * NETHERLANDS — A DIFFERENT QUANTITY, NOT A DIFFERENT TABLE. The first
 * version of this file got this wrong and treated it as a lending problem.
 *
 *   Germany:     ΔU_WB in W/(m²·K), added to EVERY U, over the whole envelope
 *   Netherlands: ψ     in W/(m·K),  per junction type, times its LENGTH
 *
 * NTA 8800 Bijlage I is normative and tabulates forfaitaire ψ values for a
 * large number of connection details, derived from the ISSO reference
 * details with an allowance added. They are per running metre, so the Dutch
 * method needs junction LENGTHS, which the German one never asks for.
 *
 * A German ΔU on a Dutch project is therefore the wrong UNIT, not a figure
 * from elsewhere that could be labelled and used. No label makes it right,
 * so the module refuses it and names the quantity that country wants.
 *
 * The ψ table is not held, as with every national annex. The METHOD is, and
 * knowing the Dutch answer is a length times a line coefficient is most of
 * what a user needs to go and find it.
 */

import { PROVENANCE, SEVERITY } from './valves.js';
import { COUNTRY } from './project.js';

/** The recognised German cases, hardest to easiest to justify. */
export const BRIDGE_CASE = Object.freeze({
  INTERNAL_INSULATION: 'internalInsulation',
  NO_PROOF: 'noProof',
  EQUIVALENCE_A: 'equivalenceA',
  EQUIVALENCE_B: 'equivalenceB',
  DETAILED: 'detailed',
});

export const BRIDGE_VALUES = Object.freeze({
  [BRIDGE_CASE.INTERNAL_INSULATION]: 0.15,
  [BRIDGE_CASE.NO_PROOF]: 0.10,
  [BRIDGE_CASE.EQUIVALENCE_A]: 0.05,
  [BRIDGE_CASE.EQUIVALENCE_B]: 0.03,
  [BRIDGE_CASE.DETAILED]: null, // computed per junction; the user supplies it
});

/**
 * The allowance for a case, with the country handled honestly.
 *
 * Refuses outright for any country but Germany: the quantity itself is
 * wrong there. Flagging a wrong unit does not make it usable.
 */
export function bridgeAllowance({ bridgeCase, country = COUNTRY.DE }) {
  const findings = [];
  if (bridgeCase == null) {
    return {
      value: null,
      findings: [{ code: 'bridge.needCase', severity: SEVERITY.NOT_PERMITTED, params: {} }],
    };
  }
  if (!(bridgeCase in BRIDGE_VALUES)) {
    return {
      value: null,
      findings: [{ code: 'bridge.unknownCase', severity: SEVERITY.NOT_PERMITTED, params: { bridgeCase } }],
    };
  }
  if (bridgeCase === BRIDGE_CASE.DETAILED) {
    return {
      value: null,
      findings: [{ code: 'bridge.detailedIsYours', severity: SEVERITY.INFORMATIONAL, params: {} }],
    };
  }

  if (country !== COUNTRY.DE) {
    return {
      value: null,
      method: 'psi',
      findings: [{ code: 'bridge.netherlandsUsesPsi', severity: SEVERITY.NOT_PERMITTED, params: {} }],
    };
  }

  const value = BRIDGE_VALUES[bridgeCase];
  findings.push({ code: 'bridge.fromGerman', severity: SEVERITY.INFORMATIONAL, params: { value, bridgeCase } });
  if (bridgeCase === BRIDGE_CASE.NO_PROOF) {
    findings.push({ code: 'bridge.noProofIsPunitive', severity: SEVERITY.INFORMATIONAL, params: { value } });
  }
  return {
    value,
    method: 'deltaU',
    findings,
    basis: [{
      what: 'thermal bridge allowance',
      provenance: PROVENANCE.GENERIC,
      source: 'GEG / DIN 4108 Beiblatt 2',
    }],
  };
}

/**
 * What the choice costs, so it can be weighed instead of guessed at.
 *
 * ΔU is added to EVERY U in the envelope, so on a large envelope the gap
 * between 0,10 and 0,05 is not a detail. Showing the watts makes the value of
 * an equivalence proof visible before anyone commissions one.
 */
export function bridgeCost({ envelopeAreaM2, deltaT, from = 0.10, to = 0.05 }) {
  if (envelopeAreaM2 == null || deltaT == null) {
    return { watts: null, findings: [{ code: 'bridge.needEnvelope', severity: SEVERITY.NOT_PERMITTED, params: {} }] };
  }
  const watts = (from - to) * envelopeAreaM2 * deltaT;
  return {
    watts,
    findings: [{
      code: 'bridge.whatTheProofIsWorth',
      severity: SEVERITY.INFORMATIONAL,
      params: { watts: Math.round(watts), from, to, area: Math.round(envelopeAreaM2) },
    }],
  };
}

/**
 * The Dutch route: a line coefficient times a junction length.
 *
 * Φ_bridge = Σ ψ·l·Δθ, with ψ per detail from NTA 8800 Bijlage I. That table
 * is normative and not held here, so ψ comes from the user per junction —
 * but the ARITHMETIC is ours, and a junction length is something a user can
 * measure, unlike a blanket allowance they can only guess at.
 */
export function psiBridges({ junctions = [], deltaT }) {
  if (deltaT == null) {
    return { watts: null, findings: [{ code: 'bridge.needDeltaT', severity: SEVERITY.NOT_PERMITTED, params: {} }] };
  }
  if (!junctions.length) {
    return { watts: 0, findings: [{ code: 'bridge.noJunctions', severity: SEVERITY.NOT_RECOMMENDED, params: {} }] };
  }

  let watts = 0;
  let missing = 0;
  for (const j of junctions) {
    if (j.psi == null || j.lengthM == null) { missing += 1; continue; }
    watts += j.psi * j.lengthM * deltaT;
  }
  if (missing) {
    return {
      watts: null,
      findings: [{
        code: 'bridge.junctionsIncomplete',
        severity: SEVERITY.NOT_PERMITTED,
        params: { missing, total: junctions.length },
      }],
    };
  }
  return {
    watts,
    method: 'psi',
    findings: [{
      code: 'bridge.psiTotal',
      severity: SEVERITY.INFORMATIONAL,
      params: {
        watts: Math.round(watts),
        count: junctions.length,
        metres: Number(junctions.reduce((s, j) => s + j.lengthM, 0).toFixed(1)),
      },
    }],
    basis: [
      { what: 'psi values', provenance: PROVENANCE.MANUAL, source: 'NTA 8800 Bijlage I — niet in bezit' },
      { what: 'junction lengths', provenance: PROVENANCE.MANUAL },
      { what: 'bridge loss', provenance: PROVENANCE.COMPUTED },
    ],
  };
}

/** Which quantity a country's method asks for. */
export function bridgeMethod(country) {
  return country === COUNTRY.DE ? 'deltaU' : 'psi';
}
