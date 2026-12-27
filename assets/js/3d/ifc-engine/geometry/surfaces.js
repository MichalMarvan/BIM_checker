/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// IFC surfaces as functions of two parameters with their inverse.
import * as THREE from '../../../vendor/three/three.module.js';
import { splitParams } from '../parser/step-parser.js';
import { parseRef, parseRefList, planeAngleScale } from './step-helpers.js';
import { basisAt, expandKnots, knotSpans } from './bspline.js';
import { TURN_SEGMENTS, adaptiveGrid, curve, entity, frame, isGiven, number, params, requireValue, tuple, vector, wrap } from './curves.js';

/**
 * @typedef {object} Surface
 * @property {function(number, number): THREE.Vector3} at
 * @property {function(THREE.Vector3): number[]} [inverse] - exact inverse; otherwise it is searched for
 * @property {function(number, number): number[]} own - IFC parameters → parameters of `at`
 * @property {number[]} periods - length of the period in both directions, 0 = does not close
 * @property {number[]} steps - largest step of a smooth mesh, Infinity = straight
 * @property {number[][]} cuts - parameters of edges in the surface
 * @property {number[][]} domain - range of both parameters, null when unbounded
 * @property {{ axis: number, value: number, point: THREE.Vector3 }[]} poles - sides collapsed into one point
 */

const TAU = 2 * Math.PI;
const STEP = 1 / TURN_SEGMENTS;
const UNIT = [[0, 1], [0, 1]];

/** Step of a mesh that follows the grids; never finer than 1/512. */
function stepOf(grids) {
  let step = Infinity;
  for (const grid of grids) {
    if (grid.length > 2) {
      for (let i = 1; i < grid.length; i++) {
        step = Math.min(step, grid[i] - grid[i - 1]);
      }
    }
  }
  return Math.max(1 / 512, step);
}

/**
 * Shortens the steps of a twisted surface. It may be straight in both
 * directions and still leave the plane of a triangle between them.
 */
function followTwist(s, size) {
  const starts = [0.02, 0.2, 0.4, 0.6, 0.8, 0.98];
  const bulge = steps => {
    const [hu, hv] = steps.map(h => Math.min(1, h));
    return Math.max(...starts.flatMap(a => starts.map(b => {
      const u = a * (1 - hu), v = b * (1 - hv), corner = s.at(u, v);
      const du = s.at(u + hu, v).sub(corner), dv = s.at(u, v + hv).sub(corner);
      const normal = du.clone().cross(dv).normalize();
      return Math.abs(s.at(u + hu, v + hv).sub(corner).sub(du).sub(dv).dot(normal)) / 4;
    })));
  };
  for (let i = 0; i < 12 && bulge(s.steps) > size * 1e-3; i++) {
    const [hu, hv] = s.steps.map(h => Math.min(1, h));
    s.steps = hu >= hv ? [hu / 2, s.steps[1]] : [s.steps[0], hv / 2];
  }
}

/** Closed directions and collapsed sides of a surface over the unit square. */
function describeSides(s) {
  const samples = [0, 0.13, 0.29, 0.5, 0.71, 0.87, 1];
  const size = new THREE.Box3().setFromPoints(samples.flatMap(u => samples.map(v => s.at(u, v)))).getSize(new THREE.Vector3()).length();
  const tolerance = size * 1e-6;
  const side = (axis, value) => samples.map(t => (axis === 0 ? s.at(value, t) : s.at(t, value)));
  s.periods = [0, 1].map(axis => {
    const a = side(axis, 0), b = side(axis, 1);
    return a.every((p, i) => p.distanceTo(b[i]) <= tolerance) && s.at(...(axis ? [0.3, 0.5] : [0.5, 0.3])).distanceTo(s.at(...(axis ? [0.3, 0] : [0, 0.3]))) > tolerance ? 1 : 0;
  });
  followTwist(s, size);
  s.poles = [];
  for (const axis of [0, 1]) {
    for (const value of [0, 1]) {
      const points = side(axis, value);
      if (points.every(p => p.distanceTo(points[0]) <= tolerance)) {
        s.poles.push({ axis, value, point: points[0] });
      }
    }
  }
  return s;
}

function splineSurface(index, p, rational) {
  const controls = splitParams(p[2].slice(1, -1)).map(row => parseRefList(row).map(id => vector(index, id)));
  const nu = controls.length, nv = controls[0]?.length, du = number(p[0]), dv = number(p[1]);
  requireValue(nu >= 2 && nv >= 2 && nu * nv <= 250000 && controls.every(row => row.length === nv));
  const ku = expandKnots(tuple(p[7]), tuple(p[9]), du, nu), kv = expandKnots(tuple(p[8]), tuple(p[10]), dv, nv);
  const weights = rational ? splitParams(p[12].slice(1, -1)).map(tuple) : null;
  requireValue(ku && kv && (!weights || (weights.length === nu && weights.every(row => row.length === nv && row.every(w => w > 0)))), 'Invalid spline');
  // Point and both derivatives.
  const jet = (u, v) => {
    const bu = basisAt(u, du, ku, nu), bv = basisAt(v, dv, kv, nv);
    const sums = [0, 1, 2].map(() => ({ p: new THREE.Vector3(), w: 0 }));
    for (let i = 0; i <= du; i++) {
      const row = controls[bu.first + i], rowWeights = weights?.[bu.first + i];
      for (let j = 0; j <= dv; j++) {
        const w = rowWeights ? rowWeights[bv.first + j] : 1, point = row[bv.first + j];
        const factors = [bu.values[i] * bv.values[j] * w, bu.slopes[i] * bv.values[j] * w, bu.values[i] * bv.slopes[j] * w];
        factors.forEach((f, k) => {
          sums[k].p.addScaledVector(point, f);
          sums[k].w += f;
        });
      }
    }
    const [s, su, sv] = sums, point = s.p.divideScalar(s.w);
    return [point, su.p.addScaledVector(point, -su.w).divideScalar(s.w), sv.p.addScaledVector(point, -sv.w).divideScalar(s.w)];
  };
  const s = { jet, domain: UNIT };
  s.at = (u, v) => jet(s.periods?.[0] ? wrap(u) : u, s.periods?.[1] ? wrap(v) : v)[0];
  const across = [0.06, 0.25, 0.5, 0.75, 0.94];
  const u = knotSpans(ku, du, nu), v = knotSpans(kv, dv, nv);
  s.steps = [
    stepOf(across.map(t => adaptiveGrid(x => s.at(x, t), u.spans))),
    stepOf(across.map(t => adaptiveGrid(x => s.at(t, x), v.spans)))
  ];
  s.cuts = [u.sharp, v.sharp];
  s.seedCount = [Math.min(48, Math.max(12, u.spans.length * 2)), Math.min(48, Math.max(12, v.spans.length * 2))];
  s.own = (a, b) => [(a - ku[du]) / (ku[nu] - ku[du]), (b - kv[dv]) / (kv[nv] - kv[dv])];
  return describeSides(s);
}

function sweptSurface(index, type, p, trimPoints) {
  // SweptCurve is a profile: https://standards.buildingsmart.org/IFC/RELEASE/IFC4_3/HTML/lexical/IfcSurfaceOfLinearExtrusion.htm
  const profile = splitParams(entity(index, parseRef(p[0])).params);
  const c = curve(index, parseRef(profile[2]));
  requireValue(!c.unbounded);
  const m = frame(index, p[1]);
  const own = c.fromParameter || (t => t / c.span);
  if (type === 'IFCSURFACEOFLINEAREXTRUSION') {
    const direction = vector(index, parseRef(p[2]), 'IFCDIRECTION'), depth = number(p[3]);
    requireValue(direction.lengthSq() > 0 && depth !== 0);
    direction.normalize();
    // The face, not the depth, decides how far the surface reaches.
    let lo = Math.min(0, depth), hi = Math.max(0, depth);
    if (trimPoints?.length) {
      const inverse = m.clone().invert(), along = trimPoints.map(q => q.clone().applyMatrix4(inverse).dot(direction));
      const range = c.grid.map(t => c.at(t).dot(direction));
      lo = Math.min(...along) - Math.max(...range);
      hi = Math.max(...along) - Math.min(...range);
    }
    requireValue(hi > lo);
    return describeSides({
      at: (u, v) => c.at(c.periodic ? wrap(u) : u).addScaledVector(direction, lo + v * (hi - lo)).applyMatrix4(m),
      own: (a, b) => [own(a), (b * depth - lo) / (hi - lo)],
      steps: [stepOf([c.grid]), Infinity], cuts: [c.breaks, []], domain: UNIT, seedCount: [Math.min(96, c.grid.length * 2), 2]
    });
  }
  const axis = params(index, parseRef(p[2]), 'IFCAXIS1PLACEMENT'), origin = vector(index, parseRef(axis[0]));
  const direction = isGiven(axis[1]) ? vector(index, parseRef(axis[1]), 'IFCDIRECTION') : new THREE.Vector3(0, 0, 1);
  requireValue(direction.lengthSq() > 0);
  direction.normalize();
  const scale = planeAngleScale(index);
  const revolved = at => describeSides({
    at, own: (a, b) => [a * scale / TAU, own(b)],
    steps: [STEP, stepOf([c.grid])], cuts: [[], c.breaks], domain: UNIT, seedCount: [24, Math.min(96, c.grid.length * 2)]
  });
  const profileAt = v => c.at(c.periodic ? wrap(v) : v);
  const s = revolved((u, v) => profileAt(v).sub(origin).applyAxisAngle(direction, u * TAU).add(origin).applyMatrix4(m));
  if (!trimPoints?.length || carries(s, trimPoints)) {
    return s;
  }
  // Some exporters place only the profile and give the axis in the coordinates of the face.
  const other = revolved((u, v) => profileAt(v).applyMatrix4(m).sub(origin).applyAxisAngle(direction, u * TAU).add(origin));
  return carries(other, trimPoints) ? other : s;
}

/** True when the points lie on the surface; a few of them are enough to tell. */
function carries(s, points) {
  const tolerance = Math.max(1e-6, new THREE.Box3().setFromPoints(points).getSize(new THREE.Vector3()).length() * 1e-3);
  try {
    for (let i = 0; i < points.length; i += Math.ceil(points.length / 8)) {
      parametersOf(s, points[i], null, tolerance);
    }
    return true;
  } catch {
    return false;
  }
}

function elementarySurface(index, type, p) {
  const m = frame(index, p[0]), inverse = m.clone().invert(), scale = planeAngleScale(index);
  const make = (at, back, own, rest) => ({
    at: (u, v) => at(u, v).applyMatrix4(m), inverse: point => back(point.clone().applyMatrix4(inverse)), own,
    cuts: [[], []], poles: [], ...rest
  });
  const angle = q => Math.atan2(q.y, q.x) / TAU;
  if (type === 'IFCPLANE') {
    return make((u, v) => new THREE.Vector3(u, v, 0), q => [q.x, q.y], (a, b) => [a, b],
      { periods: [0, 0], steps: [Infinity, Infinity], domain: null });
  }
  const r = number(p[1]);
  requireValue(r > 0);
  const around = (radius, u, z) => new THREE.Vector3(radius * Math.cos(u * TAU), radius * Math.sin(u * TAU), z);
  switch (type) {
    case 'IFCCYLINDRICALSURFACE':
      return make((u, v) => around(r, u, v), q => [angle(q), q.z], (a, b) => [a * scale / TAU, b],
        { periods: [1, 0], steps: [STEP, Infinity], domain: null });
    case 'IFCCONICALSURFACE': {
      // Not in every IFC schema. The apex is where the radius drops to zero.
      const slope = Math.tan(number(p[2]) * scale);
      requireValue(Number.isFinite(slope));
      const poles = slope ? [{ axis: 1, value: -r / slope, point: new THREE.Vector3(0, 0, -r / slope).applyMatrix4(m) }] : [];
      return make((u, v) => around(r + v * slope, u, v), q => [angle(q), q.z], (a, b) => [a * scale / TAU, b],
        { periods: [1, 0], steps: [STEP, Infinity], domain: null, poles });
    }
    case 'IFCSPHERICALSURFACE':
      return make((u, v) => around(r * Math.cos(v * TAU), u, r * Math.sin(v * TAU)),
        q => [angle(q), Math.atan2(q.z, Math.hypot(q.x, q.y)) / TAU], (a, b) => [a * scale / TAU, b * scale / TAU],
        { periods: [1, 0], steps: [STEP, STEP], domain: [[0, 1], [-0.25, 0.25]],
          poles: [-1, 1].map(end => ({ axis: 1, value: end / 4, point: new THREE.Vector3(0, 0, end * r).applyMatrix4(m) })) });
    default: {
      const minor = number(p[2]);
      requireValue(type === 'IFCTOROIDALSURFACE' && minor > 0 && minor < r, 'Only ring tori supported');
      return make((u, v) => around(r + minor * Math.cos(v * TAU), u, minor * Math.sin(v * TAU)),
        q => [angle(q), Math.atan2(q.z, Math.hypot(q.x, q.y) - r) / TAU], (a, b) => [a * scale / TAU, b * scale / TAU],
        { periods: [1, 1], steps: [STEP, STEP], domain: UNIT });
    }
  }
}

/**
 * @param {EntityIndex} index
 * @param {number} id
 * @param {THREE.Vector3[]} [trimPoints] - points of the face, they extend a surface of extrusion as needed
 * @returns {Surface}
 */
export function surface(index, id, trimPoints) {
  const e = entity(index, id), p = splitParams(e.params);
  switch (e.type) {
    case 'IFCBSPLINESURFACEWITHKNOTS':
      return splineSurface(index, p, false);
    case 'IFCRATIONALBSPLINESURFACEWITHKNOTS':
      return splineSurface(index, p, true);
    case 'IFCSURFACEOFLINEAREXTRUSION':
    case 'IFCSURFACEOFREVOLUTION':
      return sweptSurface(index, e.type, p, trimPoints);
    case 'IFCRECTANGULARTRIMMEDSURFACE':
    case 'IFCCURVEBOUNDEDPLANE':
    case 'IFCCURVEBOUNDEDSURFACE':
      return surface(index, parseRef(p[0]), trimPoints);
    case 'IFCPLANE':
    case 'IFCCYLINDRICALSURFACE':
    case 'IFCCONICALSURFACE':
    case 'IFCSPHERICALSURFACE':
    case 'IFCTOROIDALSURFACE':
      return elementarySurface(index, e.type, p);
    default:
      throw new Error(`Unsupported surface ${e.type}`);
  }
}

/** Point and derivatives, numerical where the surface has none of its own. */
function jetOf(s, uv) {
  if (s.jet) {
    return s.jet(...uv.map((t, k) => (s.periods[k] ? wrap(t) : t)));
  }
  const slope = k => {
    const a = uv.slice(), b = uv.slice();
    a[k] -= 1e-6;
    b[k] += 1e-6;
    if (!s.periods[k] && s.domain) {
      a[k] = Math.max(s.domain[k][0], a[k]);
      b[k] = Math.min(s.domain[k][1], b[k]);
    }
    return s.at(...b).sub(s.at(...a)).divideScalar(b[k] - a[k]);
  };
  return [s.at(...uv), slope(0), slope(1)];
}

/** Unit normal of the surface at the given parameters. */
export function normalAt(s, uv) {
  const [, u, v] = jetOf(s, uv);
  return u.cross(v).normalize();
}

function closest(s, point, start, tolerance) {
  let uv = start, [q, du, dv] = jetOf(s, uv), distance = q.distanceTo(point);
  for (let i = 0; i < 40 && distance > tolerance * 1e-3; i++) {
    const error = point.clone().sub(q);
    const a = du.dot(du), b = du.dot(dv), c = dv.dot(dv), det = a * c - b * b;
    const eu = du.dot(error), ev = dv.dot(error);
    const delta = Math.abs(det) > 1e-14 * a * c && det !== 0
      ? [(c * eu - b * ev) / det, (a * ev - b * eu) / det]
      : [a ? eu / a : 0, c ? ev / c : 0];
    let better = null;
    for (let scale = 1; scale >= 1 / 256 && !better; scale /= 2) {
      const next = uv.map((t, k) => (s.periods[k] ? t + scale * delta[k] : Math.max(0, Math.min(1, t + scale * delta[k]))));
      const d = s.at(...next).distanceTo(point);
      if (d < distance) {
        better = next;
        distance = d;
      }
    }
    if (!better) {
      break;
    }
    uv = better;
    [q, du, dv] = jetOf(s, uv);
  }
  return { uv, distance };
}

/**
 * Parameters of a point lying on the surface.
 * @param {number[]} [previous] - parameters of the neighbouring point; the result continues from it across a seam
 */
export function parametersOf(s, point, previous, tolerance) {
  let uv;
  if (s.inverse) {
    uv = s.inverse(point);
    requireValue(uv.every(Number.isFinite) && s.at(...uv).distanceTo(point) <= tolerance, 'Trim is off surface');
  } else {
    let found = previous && closest(s, point, previous, tolerance);
    if (!found || found.distance > tolerance * 0.01) {
      if (!s.seeds) {
        const [nu, nv] = s.seedCount;
        s.seeds = Array.from({ length: (nu + 1) * (nv + 1) }, (_, i) => {
          const seed = [(i % (nu + 1)) / nu, Math.floor(i / (nu + 1)) / nv];
          return { uv: seed, point: s.at(...seed) };
        });
      }
      const near = s.seeds.map(seed => ({ seed, d: seed.point.distanceToSquared(point) })).sort((a, b) => a.d - b.d).slice(0, 4);
      for (const { seed } of near) {
        const candidate = closest(s, point, seed.uv, tolerance);
        if (!found || candidate.distance < found.distance) {
          found = candidate;
        }
        if (found.distance <= tolerance * 0.01) {
          break;
        }
      }
    }
    requireValue(found.distance <= tolerance, 'Trim is off surface');
    uv = found.uv;
  }
  return previous ? uv.map((t, k) => (s.periods[k] ? t + Math.round((previous[k] - t) / s.periods[k]) * s.periods[k] : t)) : uv;
}
