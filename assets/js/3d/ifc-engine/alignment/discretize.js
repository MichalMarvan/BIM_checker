// Phase 6.8.2 — Alignment discretization to polyline + station→point lookup.
//
// For each parsed alignment element (line / curve / spiral), generate sample
// points along the arc length. Resolution targets a max chord deviation
// (default 0.05 m / 5 cm) so curves look smooth and linear interpolation is
// accurate for station-to-point lookups.
//
// Output:
//   sampleAlignment(alignment, opts) → {
//     points: [[x,y,z], ...],
//     stations: [number, ...],   // station for each point (parallel array)
//     tangents: [[dx,dy,dz], ...], // unit tangent at each point
//     elementIndex: [number, ...], // which element each point belongs to
//   }

import { elevationAt } from './vertical-profile.js';

import { applyStationing } from './stationing.js';

const DEFAULT_CHORD_TOL = 0.05;     // 5 cm chord deviation for curves/spirals
const MIN_SAMPLES_PER_ELEMENT = 8;  // even short elements get >=8 samples
const MAX_SAMPLES_PER_ELEMENT = 1000;

export function sampleAlignment(alignment, opts = {}) {
  // IFC 4.3 geometrická vrstva: parser dodává hotové vzorky (gradient curve
  // s niveletou) — business elementy pak slouží jen jako metadata.
  if (alignment.presampled?.points?.length) return alignment.presampled;

  const tol = opts.chordTol || DEFAULT_CHORD_TOL;
  const points = [];
  const stations = [];
  const tangents = [];
  const elementIndex = [];

  // Přímky dělíme na víc vzorků jen tehdy, když osa má vertikální profil
  // (niveletu) — jinak by rovný úsek zbytečně nafukoval paměť. Bez profilu
  // zůstává původní chování: 2 body na přímku.
  const subdivideLines = !!alignment.verticalProfile;

  let prevHeading = null; // tečný azimut konce předchozího elementu (spojitost)
  for (let ei = 0; ei < alignment.elements.length; ei++) {
    const el = alignment.elements[ei];
    const samples = sampleElement(el, tol, subdivideLines, prevHeading);
    // Skip the first sample of every element after the first (avoids duplicates
    // at element boundaries).
    const startIdx = ei === 0 ? 0 : 1;
    for (let i = startIdx; i < samples.length; i++) {
      points.push(samples[i].point);
      stations.push(samples[i].station);
      tangents.push(samples[i].tangent);
      elementIndex.push(ei);
    }
    if (samples.length) {
      const t = samples[samples.length - 1].tangent;
      prevHeading = Math.atan2(t[1], t[0]);
    }
  }

  // Niveleta (vertikální profil): pokud osa má profil, přepiš výšku (Z)
  // každého vzorku výškou z nivelety na jeho staničení. Rovinná geometrie
  // z CoordGeom tak dostane návrhový výškový průběh.
  if (alignment.verticalProfile) {
    for (let i = 0; i < points.length; i++) {
      points[i][2] = elevationAt(alignment.verticalProfile, stations[i]);
    }
  }

  return applyStationing({ points, stations, tangents, elementIndex }, alignment.stationing || []);
}

function sampleElement(el, tol, subdivideLines, prevHeading) {
  if (el.type === 'line') return sampleLine(el, subdivideLines);
  if (el.type === 'curve') return sampleCurve(el, tol);
  if (el.type === 'spiral') return sampleSpiral(el, tol, prevHeading);
  return [];
}

function sampleLine(el, subdivideLines) {
  const dx = el.end[0] - el.start[0];
  const dy = el.end[1] - el.start[1];
  const dz = (el.end[2] || 0) - (el.start[2] || 0);
  const len = Math.max(el.length, 1e-9);
  const t = [dx / len, dy / len, dz / len];
  const sz = el.start[2] || 0;
  // Bez nivelety stačí krajní body (2 vzorky) — chování se nemění.
  // S niveletou přímku vzorkujeme po ≤5 m, aby výškové oblouky nivelety
  // (aplikují se po vzorku dle staničení) nebyly fasetované — 8 dílků na
  // 851m přímce znamenalo 106m tětivy přes parabolické zaoblení.
  const steps = subdivideLines
    ? Math.max(MIN_SAMPLES_PER_ELEMENT, Math.min(MAX_SAMPLES_PER_ELEMENT, Math.ceil(len / 5)))
    : 1;
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    out.push({
      point: [el.start[0] + dx * u, el.start[1] + dy * u, sz + dz * u],
      station: el.startStation + (el.endStation - el.startStation) * u,
      tangent: t,
    });
  }
  return out;
}

function sampleCurve(el, tol) {
  const cx = el.center[0], cy = el.center[1];
  const sx = el.start[0], sy = el.start[1];
  const ex = el.end[0], ey = el.end[1];
  const sz = el.start[2] || 0;
  const ez = el.end[2] || 0;
  const angStart = Math.atan2(sy - cy, sx - cx);
  let angEnd = Math.atan2(ey - cy, ex - cx);
  let delta = angEnd - angStart;
  // Normalize per rotation direction
  if (el.rotation === 'cw') {
    while (delta > 0) delta -= 2 * Math.PI;
    while (delta < -2 * Math.PI) delta += 2 * Math.PI;
  } else {
    while (delta < 0) delta += 2 * Math.PI;
    while (delta > 2 * Math.PI) delta -= 2 * Math.PI;
  }
  // Sample step size from chord deviation: maxChord = 2*r*sin(step/2) ~ r*step for small step
  // chord deviation = r - r*cos(step/2) ~ r*step²/8 → step ≈ sqrt(8*tol/r)
  const radius = el.radius;
  const stepAng = Math.min(0.5, Math.sqrt(8 * tol / Math.max(radius, 0.1)));
  const stepCount = Math.max(
    MIN_SAMPLES_PER_ELEMENT,
    Math.min(MAX_SAMPLES_PER_ELEMENT, Math.ceil(Math.abs(delta) / stepAng))
  );
  const out = [];
  for (let i = 0; i <= stepCount; i++) {
    const u = i / stepCount;
    const ang = angStart + delta * u;
    const x = cx + radius * Math.cos(ang);
    const y = cy + radius * Math.sin(ang);
    const z = sz + (ez - sz) * u;
    // Tangent: perpendicular to radius vector, oriented per rotation
    const tx = -Math.sin(ang) * (delta < 0 ? -1 : 1);
    const ty = Math.cos(ang) * (delta < 0 ? -1 : 1);
    out.push({
      point: [x, y, z],
      station: el.startStation + el.length * u,
      tangent: [tx, ty, 0],
    });
  }
  return out;
}

/**
 * Clothoid sampling. We integrate numerically: parameterize by arc length s
 * from element start. Curvature κ(s) varies linearly from κ_start to κ_end.
 * Heading θ(s) = θ_start + ∫₀ˢ κ(t) dt.
 * Position from numerical integration of (cos θ, sin θ).
 *
 * Then place into world coords using the element's start point + initial
 * heading derived from the local frame.
 */
function sampleSpiral(el, tol, prevHeading = null) {
  const L = el.length;
  if (L <= 0) return [];
  const k0 = el.radiusStart === Infinity ? 0 : (1 / el.radiusStart);
  const k1 = el.radiusEnd === Infinity ? 0 : (1 / el.radiusEnd);
  const sign = el.rotation === 'cw' ? -1 : 1;

  // Počáteční azimut — GEOMETRIE MÁ PŘEDNOST PŘED ATRIBUTY (dir konvence se
  // mezi exportéry liší: LandXML spec = bearing od severu CW, ale např. ProVI
  // píše úhel, kde skutečný azimut = π/2 + dir — klasické S-JTSK osy).
  // PI je průsečík tečen ⇒ Start→PI je přesná tečna začátku, bez konvencí.
  let theta0;
  if (el._useRawDir && el.dirStart !== null && el.dirStart !== undefined) {
    // IFC: StartDirection už je v radiánech od +X CCW — žádná konverze.
    theta0 = el.dirStart;
  } else if (el.pi) {
    theta0 = Math.atan2(el.pi[1] - el.start[1], el.pi[0] - el.start[0]);
  } else if (el.dirStart !== null && el.dirStart !== undefined) {
    // LandXML dirStart: angle in radians from +Y (north), clockwise (per spec)
    // Convert to math convention (from +X, counter-clockwise)
    theta0 = Math.PI / 2 - el.dirStart;
  } else if (prevHeading !== null && prevHeading !== undefined) {
    theta0 = prevHeading;
  } else {
    theta0 = Math.atan2(el.end[1] - el.start[1], el.end[0] - el.start[0]);
  }

  // Pojistka tečné spojitosti: osy jsou tečně spojité z definice — když se
  // odvozený azimut liší od konce předchozího elementu o >25°, jde o chybnou
  // dir konvenci exportéru → věř spojitosti. (Neplatí pro IFC _useRawDir.)
  if (!el._useRawDir && prevHeading !== null && prevHeading !== undefined) {
    let dd = theta0 - prevHeading;
    while (dd > Math.PI) dd -= 2 * Math.PI;
    while (dd < -Math.PI) dd += 2 * Math.PI;
    if (Math.abs(dd) > (25 * Math.PI / 180)) {
      console.warn(`[discretize] spirála na staničení ${el.startStation?.toFixed?.(1)}: azimut z atributů (${(theta0 * 180 / Math.PI).toFixed(1)}°) odporuje tečné spojitosti (${(prevHeading * 180 / Math.PI).toFixed(1)}°) — použita spojitost`);
      theta0 = prevHeading;
    }
  }

  // Sample density: clothoid heading change is sigma·s²/2; pick steps small
  // enough that chord deviation < tol. For pragmatic MVP use fixed N + tol.
  const N = Math.max(MIN_SAMPLES_PER_ELEMENT, Math.min(MAX_SAMPLES_PER_ELEMENT,
    Math.ceil(L / Math.max(0.5, Math.sqrt(tol * 8 / Math.max(Math.abs(k1), 0.001))))));

  const out = [];
  let x = el.start[0], y = el.start[1];
  const sz = el.start[2] || 0;
  const ez = el.end[2] || 0;
  const ds = L / N;
  let theta = theta0;
  out.push({ point: [x, y, sz], station: el.startStation, tangent: [Math.cos(theta), Math.sin(theta), 0] });

  for (let i = 1; i <= N; i++) {
    const s = i * ds;
    // Curvature at this s (linear interp)
    const kappa = sign * (k0 + (k1 - k0) * (s / L));
    // Midpoint heading for better integration
    const sMid = s - ds / 2;
    const kappaMid = sign * (k0 + (k1 - k0) * (sMid / L));
    // dθ over this step (using mid-step κ)
    const dTheta = kappaMid * ds;
    // Use mid-step heading for position increment
    const thetaMid = theta + dTheta / 2;
    x += Math.cos(thetaMid) * ds;
    y += Math.sin(thetaMid) * ds;
    theta += dTheta;
    out.push({
      point: [x, y, sz + (ez - sz) * (s / L)],
      station: el.startStation + s,
      tangent: [Math.cos(theta), Math.sin(theta), 0],
    });
  }

  // Fix endpoint drift: nudge last point to el.end if known and close enough
  if (el.end) {
    const last = out[out.length - 1];
    last.point[0] = el.end[0];
    last.point[1] = el.end[1];
    last.point[2] = el.end[2] || 0;
  }
  return out;
}

/**
 * Point and tangent at a station of a sampled alignment. Outside the alignment it is the nearer end;
 * a station that a station equation skips has no point. A repeated station means its first occurrence.
 *
 * @param {ReturnType<typeof sampleAlignment>} sampled
 * @param {number} station
 * @returns {{point:[x,y,z], tangent:[dx,dy,dz]} | null}
 */
export function pointAtStation(sampled, station) {
  const { points, stations, tangents } = sampled;
  if (points.length === 0) return null;
  const { min, max } = stationRange(sampled);
  const wanted = Math.min(Math.max(station, min), max);
  for (let i = 1; i < stations.length; i++) {
    const from = stations[i - 1], to = stations[i];
    if ((wanted - from) * (wanted - to) > 0) continue;
    const a = points[i - 1], b = points[i];
    if (a.every((v, k) => v === b[k])) continue;
    const t = (wanted - from) / (to - from);
    const mix = (p, q) => p.map((v, k) => v + t * (q[k] - v));
    return { point: mix(a, b), tangent: mix(tangents[i - 1], tangents[i]) };
  }
  const exact = stations.indexOf(wanted);
  if (exact >= 0) return { point: [...points[exact]], tangent: [...tangents[exact]] };
  return null;
}

/** Lowest and highest station of a sampled alignment; station equations can put them anywhere on it. */
export function stationRange({ stations }) {
  let min = Infinity, max = -Infinity;
  for (const s of stations) {
    if (s < min) min = s;
    if (s > max) max = s;
  }
  return stations.length ? { min, max } : { min: 0, max: 0 };
}
