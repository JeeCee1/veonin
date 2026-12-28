// Veonin — v0.117.0
//
// The temperature of an unheated space, from its own heat balance.
//
// WHY THIS MODULE EXISTS, AND WHY IT IS NOT A LOOKUP TABLE
//
// Veonin used to carry one unheated temperature for the whole project and
// apply it to every element facing anything unheated: an attic, a cellar
// and an unheated room alike. Jeroen asked whether those should be split
// by category, and the measurements said something more specific than yes.
//
// Splitting by category does not work, because the category carries no
// temperature. An attic insulated in the roof plane sits inside the
// insulated envelope and runs warm; the same attic insulated in its floor
// sits outside it and runs cold. Same word, opposite answers. A building
// can carry insulation in BOTH planes, and that is the case where neither
// default applies and the temperature falls out of the ratio instead.
//
// This was not reasoned into place, it was measured. Taking a textbook
// cold attic at -7 C and a cellar at 10 C -- physically defensible values
// -- and checking them against a reference printout made the agreement
// worse, from 5,6 % to 10,9 % per room, with every attic room landing
// about 13 % too heavy. A category default would have shipped that error
// wearing the label "physically correct". Fitting one temperature to the
// same file wanted roughly 6 C, which is what two comparable resistances
// in series produce, and that is the balance below rather than a guess.
//
// So: no table, no category defaults. Describe the space and the
// temperature follows. Where it is not described, this module refuses and
// says which input is missing, and the project-wide figure stays as the
// stated-by-hand alternative.

import { PROVENANCE, SEVERITY } from './valves.js';

/**
 * Volumetric heat capacity of air, W·h/(m³·K), as EN 12831-1 uses it for
 * ventilation heat loss. The same constant the ventilation side uses.
 */
export const AIR_CAPACITY = 0.34;

/**
 * A heat loss coefficient of this or less to the outside means the space
 * is barely coupled to outdoors, and the balance would return something
 * indistinguishable from the indoor temperature. That is not a result, it
 * is a space whose envelope has not been described.
 */
export const MIN_OUTWARD_H = 0.1;

/**
 * The temperature of one unheated space, in steady state.
 *
 *   sum A_i U_i (theta_i - theta_u) = (sum A_e U_e + H_ve) (theta_u - theta_e)
 *
 * The left side is what the heated rooms push into the space; the right is
 * what it loses outward, through its own envelope and through the air it
 * exchanges. Solving for theta_u:
 *
 *   theta_u = (sum A_i U_i theta_i + H_out theta_e) / (sum A_i U_i + H_out)
 *
 * toHeated carries one entry per element between this space and a heated
 * room, each with its own room temperature, because rooms differ: a
 * bathroom at 24 and a hall at 15 both push into the same attic.
 *
 * Ventilation is NOT defaulted. Leaving it out would bias every unheated
 * space warm, which makes the rooms beside it too light -- the direction
 * that under-sizes emitters. Passing airChangePerHour: 0 is a statement
 * that the space is sealed, and is honoured; passing nothing is not.
 */
export function unheatedSpaceTemp({
  toHeated = [],
  toOutdoor = [],
  airChangePerHour = null,
  volumeM3 = null,
  outdoorDesignTemp = null,
} = {}) {
  const findings = [];
  if (outdoorDesignTemp == null) {
    findings.push({ code: 'need.outdoorDesignTemp', severity: SEVERITY.NOT_PERMITTED, params: {} });
  }

  let hIn = 0;
  let hInTheta = 0;
  for (const e of toHeated) {
    if (e.area == null || e.u == null || e.indoorTemp == null) {
      findings.push({ code: 'unheated.elementIncomplete', severity: SEVERITY.NOT_PERMITTED, params: { element: e.name ?? '?' } });
      continue;
    }
    hIn += e.area * e.u;
    hInTheta += e.area * e.u * e.indoorTemp;
  }

  let hOut = 0;
  for (const e of toOutdoor) {
    if (e.area == null || e.u == null) {
      findings.push({ code: 'unheated.elementIncomplete', severity: SEVERITY.NOT_PERMITTED, params: { element: e.name ?? '?' } });
      continue;
    }
    hOut += e.area * e.u;
  }

  if (!toOutdoor.length) {
    findings.push({ code: 'unheated.noOutwardEnvelope', severity: SEVERITY.NOT_PERMITTED, params: {} });
  }

  let hVent = null;
  if (airChangePerHour != null && volumeM3 != null) {
    hVent = AIR_CAPACITY * airChangePerHour * volumeM3;
  } else {
    findings.push({
      code: 'unheated.ventilationUnknown',
      severity: SEVERITY.NOT_PERMITTED,
      params: { hasRate: airChangePerHour != null, hasVolume: volumeM3 != null },
    });
  }

  if (findings.length) return { temp: null, findings, hIn, hOut, hVent };

  const hTotalOut = hOut + hVent;
  if (hIn + hTotalOut <= 0) {
    return { temp: null, findings: [{ code: 'unheated.noCoupling', severity: SEVERITY.NOT_PERMITTED, params: {} }], hIn, hOut, hVent };
  }
  if (hTotalOut < MIN_OUTWARD_H) {
    return {
      temp: null,
      findings: [{ code: 'unheated.barelyCoupledOutward', severity: SEVERITY.NOT_PERMITTED, params: { hOut: Math.round(hTotalOut * 100) / 100, limit: MIN_OUTWARD_H } }],
      hIn, hOut, hVent,
    };
  }

  const temp = (hInTheta + hTotalOut * outdoorDesignTemp) / (hIn + hTotalOut);

  /**
   * Where the answer sits between the two ends, reported so a reader can
   * see at a glance whether the space is effectively indoors or outdoors
   * rather than having to work it back out of a bare temperature.
   */
  const span = [];
  const warmest = toHeated.reduce((a, e) => Math.max(a, e.indoorTemp ?? -Infinity), -Infinity);
  if (Number.isFinite(warmest) && warmest > outdoorDesignTemp) {
    span.push({
      code: 'unheated.computed',
      severity: SEVERITY.INFORMATIONAL,
      params: {
        temp: Math.round(temp * 10) / 10,
        fractionOutward: Math.round((hTotalOut / (hIn + hTotalOut)) * 100),
        ventShare: hTotalOut > 0 ? Math.round((hVent / hTotalOut) * 100) : 0,
      },
    });
  }

  return {
    temp,
    findings: span,
    hIn,
    hOut,
    hVent,
    provenance: PROVENANCE.COMPUTED,
  };
}

/**
 * Every unheated space in a project, resolved to a temperature.
 *
 * The heated side of each balance is collected ACROSS rooms: an attic is
 * warmed by every room beneath it, so no single room holds the answer and
 * this has to run at building level before any room is computed.
 *
 * Returns a Map of space id to { temp, findings }. A space that cannot be
 * resolved is in the Map with temp null and the reason attached, rather
 * than missing from it -- a caller must be able to tell "refused, and
 * here is why" from "no such space".
 */
export function resolveUnheatedSpaces(project, outdoorDesignTemp = null) {
  const out = new Map();
  const spaces = project?.unheatedSpaces ?? [];
  if (!spaces.length) return out;

  const toHeatedBySpace = new Map(spaces.map((s) => [s.id, []]));
  for (const room of project.rooms ?? []) {
    for (const el of room.envelope ?? []) {
      if (el.unheatedSpace == null) continue;
      const bucket = toHeatedBySpace.get(el.unheatedSpace);
      if (!bucket) continue;
      bucket.push({ name: el.name ?? el.nameCode ?? '?', area: el.area, u: el.u, indoorTemp: room.indoorTemp });
    }
  }

  for (const space of spaces) {
    /**
     * A temperature typed in for this space wins over the balance. Not a
     * fallback: someone who has measured the attic knows better than any
     * calculation, and the stated figure is recorded as stated.
     */
    if (space.temp != null) {
      out.set(space.id, {
        temp: space.temp,
        findings: [{ code: 'unheated.stated', severity: SEVERITY.INFORMATIONAL, params: { name: space.name ?? space.id, temp: space.temp } }],
        provenance: PROVENANCE.MANUAL,
      });
      continue;
    }
    const r = unheatedSpaceTemp({
      toHeated: toHeatedBySpace.get(space.id) ?? [],
      toOutdoor: space.envelope ?? [],
      airChangePerHour: space.airChangePerHour ?? null,
      volumeM3: space.volumeM3 ?? null,
      outdoorDesignTemp,
    });
    out.set(space.id, {
      temp: r.temp,
      // The space's own name travels with the finding, or a reader sees a
      // refusal without knowing which space refused.
      findings: r.findings.map((f) => ({ ...f, params: { ...f.params, name: space.name ?? space.id } })),
      provenance: r.provenance ?? null,
    });
  }
  return out;
}

/**
 * ROOF SHAPES, AND WHY THE QUESTION IS AN ANGLE AND NOT A LENGTH
 *
 * The roof over an attic is never in a printout -- a printout lists what
 * bounds HEATED rooms. But its FOOTPRINT is: it is the sum of the ceilings
 * below it, which the import already links to the space. So the one thing
 * missing is how much bigger the roof is than the floor under it.
 *
 * From a footprint AREA alone, a pitch angle answers that and a length does
 * not. Area over cos(pitch) needs no width; a ridge height or a rafter
 * length needs the span as well: one and the same footprint area can be a
 * long narrow plan or a squat one, and those take different lengths for the
 * same roof. So the angle is asked for, and anyone who knows the area
 * outright can type that instead.
 *
 * The same division over the cosine serves a gable and a mono-pitch: two
 * slopes at the same angle over half the span each come to exactly what one
 * slope over the whole span does.
 */
export const ROOF_SHAPE = Object.freeze({
  FLAT: 'flat',
  PITCHED: 'pitched',
});

/** A pitch at or past this is not a roof any more, it is a wall. */
export const MAX_PITCH_DEG = 85;

export function roofAreaFromFootprint({ footprintM2 = null, shape = null, pitchDeg = null } = {}) {
  const findings = [];
  if (footprintM2 == null || !(footprintM2 > 0)) {
    findings.push({ code: 'roof.needFootprint', severity: SEVERITY.NOT_PERMITTED, params: {} });
    return { area: null, findings };
  }
  if (shape === ROOF_SHAPE.FLAT) {
    return {
      area: footprintM2,
      findings: [{ code: 'roof.flatEqualsFootprint', severity: SEVERITY.INFORMATIONAL, params: { area: Math.round(footprintM2 * 10) / 10 } }],
    };
  }
  if (shape !== ROOF_SHAPE.PITCHED) {
    findings.push({ code: 'roof.needShape', severity: SEVERITY.NOT_PERMITTED, params: {} });
    return { area: null, findings };
  }
  if (pitchDeg == null) {
    findings.push({ code: 'roof.needPitch', severity: SEVERITY.NOT_PERMITTED, params: {} });
    return { area: null, findings };
  }
  if (!(pitchDeg >= 0) || pitchDeg >= MAX_PITCH_DEG) {
    findings.push({ code: 'roof.pitchOutOfRange', severity: SEVERITY.NOT_PERMITTED, params: { pitchDeg, limit: MAX_PITCH_DEG } });
    return { area: null, findings };
  }
  const area = footprintM2 / Math.cos((pitchDeg * Math.PI) / 180);
  return {
    area,
    findings: [{
      code: 'roof.pitchedFromFootprint',
      severity: SEVERITY.INFORMATIONAL,
      params: {
        footprint: Math.round(footprintM2 * 10) / 10,
        pitchDeg,
        area: Math.round(area * 10) / 10,
        extra: Math.round((area / footprintM2 - 1) * 100),
      },
    }],
  };
}

/**
 * The footprint of an unheated space: the area of everything between it and
 * the heated rooms. For an attic that is the ceilings below it, which is
 * exactly the roof's plan area; for a cellar it is the floors above.
 *
 * Measured from the project, never typed, because the import already knows
 * it -- and a number the data holds should not be asked for again.
 */
export function footprintOfSpace(project, spaceId) {
  let total = 0;
  for (const room of project?.rooms ?? []) {
    for (const el of room.envelope ?? []) {
      if (el.unheatedSpace === spaceId && el.area != null) total += el.area;
    }
  }
  return total > 0 ? total : null;
}
