/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// IFC curves as functions of a parameter running from 0 to 1, for edges of
// boundary representations, directrices of swept solids and profile outlines.
import * as THREE from '../../../vendor/three/three.module.js';
import { splitParams } from '../parser/step-parser.js';
import { parseRef, parseRefList, parseWrappedNum, planeAngleScale } from './step-helpers.js';
import { basisAt, expandKnots, knotSpans } from './bspline.js';

const TAU = 2 * Math.PI;
export const TURN_SEGMENTS = 64;
const MAX_CONTROL_POINTS = 20000;

export function requireValue(ok, reason = 'Invalid or unsupported geometry') {
  if (!ok) {
    throw new Error(reason);
  }
}
export function entity(index, id, type) {
  const e = index.byExpressId(id);
  requireValue(e && (!type || e.type === type), `Missing/invalid ${type || 'entity'} #${id}`);
  return e;
}
export const params = (index, id, type) => splitParams(entity(index, id, type).params);
export function number(raw) {
  const n = parseWrappedNum(raw);
  requireValue(n && Number.isFinite(n.value));
  return n.value;
}
export const tuple = raw => splitParams(raw.slice(1, -1)).map(number);
export const isGiven = raw => raw !== undefined && raw !== '$' && raw !== '*';

/** Coordinates of a point or a direction, z = `z` when it is two-dimensional. */
export function vector(index, id, type = 'IFCCARTESIANPOINT', z = 0) {
  const a = tuple(params(index, id, type)[0]);
  requireValue(a.length === 2 || a.length === 3);
  return new THREE.Vector3(a[0], a[1], a[2] ?? z);
}

/** IfcAxis2Placement2D/3D as a matrix. */
export function frame(index, raw, z = 0) {
  if (!isGiven(raw)) {
    return new THREE.Matrix4();
  }
  const id = parseRef(raw), e = entity(index, id), p = splitParams(e.params);
  const origin = vector(index, parseRef(p[0]), 'IFCCARTESIANPOINT', z);
  const direction = (ref, fallback) => {
    const v = isGiven(ref) ? vector(index, parseRef(ref), 'IFCDIRECTION') : fallback;
    requireValue(v.lengthSq() > 1e-18);
    return v.normalize();
  };
  let axis = new THREE.Vector3(0, 0, 1), x;
  if (e.type === 'IFCAXIS2PLACEMENT2D') {
    x = direction(p[1], new THREE.Vector3(1, 0, 0));
  } else {
    requireValue(e.type === 'IFCAXIS2PLACEMENT3D');
    axis = direction(p[1], axis);
    x = direction(p[2], Math.abs(axis.x) > 1 - 1e-9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0));
    x.addScaledVector(axis, -x.dot(axis));
    requireValue(x.lengthSq() > 1e-18);
    x.normalize();
  }
  return new THREE.Matrix4().makeBasis(x, new THREE.Vector3().crossVectors(axis, x), axis).setPosition(origin);
}

export const wrap = t => t - Math.floor(t);
const uniform = n => Array.from({ length: n + 1 }, (_, i) => i / n);

/** Sampling of a smooth function: every span gets as many parts as its direction turns. */
export function adaptiveGrid(at, spans, turn = TAU / TURN_SEGMENTS) {
  const grid = [0];
  for (let i = 1; i < spans.length; i++) {
    const a = spans[i - 1], b = spans[i];
    const points = uniform(8).map(t => at(a + (b - a) * t));
    let total = 0, previous = null;
    for (let k = 1; k < points.length; k++) {
      const d = points[k].clone().sub(points[k - 1]);
      if (d.lengthSq() > 0) {
        total += previous ? previous.angleTo(d) : 0;
        previous = d;
      }
    }
    // Eight chords see 7/8 of the turning.
    const parts = total < 1e-6 ? 1 : Math.min(64, Math.max(2, Math.ceil(total * 8 / 7 / turn)));
    for (let k = 1; k <= parts; k++) {
      grid.push(a + (b - a) * k / parts);
    }
  }
  return grid;
}

function lineCurve(a, b) {
  return { at: t => a.clone().lerp(b, t), grid: [0, 1], breaks: [], span: 1 };
}

function conic(matrix, a, b, scale) {
  const inverse = matrix.clone().invert();
  return {
    periodic: true, grid: uniform(TURN_SEGMENTS), breaks: [], span: TAU / scale,
    at: t => new THREE.Vector3(a * Math.cos(t * TAU), b * Math.sin(t * TAU), 0).applyMatrix4(matrix),
    fromParameter: u => u * scale / TAU,
    inverse: point => {
      const q = point.clone().applyMatrix4(inverse);
      return wrap(Math.atan2(q.y / b, q.x / a) / TAU);
    }
  };
}

function splineCurve(controls, degree, knots, weights) {
  const count = controls.length, { spans, sharp } = knotSpans(knots, degree, count);
  const at = t => {
    const { first, values } = basisAt(t, degree, knots, count);
    const point = new THREE.Vector3();
    let total = 0;
    values.forEach((value, i) => {
      const w = value * (weights ? weights[first + i] : 1);
      point.addScaledVector(controls[first + i], w);
      total += w;
    });
    return point.divideScalar(total);
  };
  const from = knots[degree], range = knots[count] - from;
  return { at, grid: adaptiveGrid(at, spans), breaks: sharp, span: range, fromParameter: u => (u - from) / range };
}

/** Several curves one after another; every part gets the same share of the parameter. */
function chain(parts) {
  requireValue(parts.length > 0);
  const n = parts.length, grid = [0], breaks = [];
  parts.forEach((part, i) => {
    grid.push(...part.grid.slice(1).map(t => (i + t) / n));
    breaks.push(...part.breaks.map(t => (i + t) / n));
    if (i > 0) {
      breaks.push(i / n);
    }
  });
  const spans = parts.map(part => part.span);
  return {
    at: t => {
      const s = Math.max(0, Math.min(n, t * n)), i = Math.min(n - 1, Math.floor(s));
      return parts[i].at(s - i);
    },
    grid, breaks: breaks.sort((a, b) => a - b), span: spans.reduce((a, b) => a + b, 0),
    fromParameter: u => {
      let i = 0;
      while (i < n - 1 && u > spans[i]) {
        u -= spans[i++];
      }
      return (i + u / spans[i]) / n;
    }
  };
}

const reversed = c => ({
  at: t => c.at(1 - t), grid: c.grid.map(t => 1 - t).reverse(), breaks: c.breaks.map(t => 1 - t).reverse(), span: c.span
});

/** Part of a curve between two of its parameters; `b` may lie past the end of a periodic one, or before `a`. */
export function section(c, a, b) {
  const at = t => c.at(c.periodic ? wrap(a + (b - a) * t) : a + (b - a) * t);
  const own = list => {
    const out = [], lo = Math.min(a, b), hi = Math.max(a, b);
    for (let turn = c.periodic ? Math.floor(lo) : 0; turn <= (c.periodic ? Math.floor(hi) : 0); turn++) {
      for (const t of list) {
        if (t + turn > lo + 1e-9 && t + turn < hi - 1e-9) {
          out.push((t + turn - a) / (b - a));
        }
      }
    }
    return [...new Set(out)].sort((p, q) => p - q);
  };
  return { at, grid: [0, ...own(c.grid), 1], breaks: own(c.breaks), span: c.span * Math.abs(b - a) };
}

function arcThrough(a, b, c) {
  const ab = b.clone().sub(a), ac = c.clone().sub(a), normal = new THREE.Vector3().crossVectors(ab, ac);
  if (normal.lengthSq() <= 1e-18 * ab.lengthSq() * ac.lengthSq()) {
    return chain([lineCurve(a, b), lineCurve(b, c)]);
  }
  const center = new THREE.Vector3().crossVectors(ac, normal).multiplyScalar(ab.lengthSq())
    .add(new THREE.Vector3().crossVectors(normal, ab).multiplyScalar(ac.lengthSq()))
    .divideScalar(2 * normal.lengthSq()).add(a);
  const x = a.clone().sub(center), radius = x.length();
  const matrix = new THREE.Matrix4().makeBasis(x.divideScalar(radius), new THREE.Vector3().crossVectors(normal.normalize(), x), normal)
    .setPosition(center);
  const circle = conic(matrix, radius, radius, 1);
  return section(circle, 0, circle.inverse(c) || 1);
}

function indexedPolyCurve(index, p, z) {
  const list = entity(index, parseRef(p[0]));
  requireValue(['IFCCARTESIANPOINTLIST2D', 'IFCCARTESIANPOINTLIST3D'].includes(list.type));
  const points = splitParams(splitParams(list.params)[0].slice(1, -1)).map(raw => {
    const a = tuple(raw);
    return new THREE.Vector3(a[0], a[1], a[2] ?? z);
  });
  const lines = run => run.slice(1).map((b, i) => lineCurve(run[i], b));
  if (!isGiven(p[1])) {
    return chain(lines(points));
  }
  return chain(splitParams(p[1].slice(1, -1)).flatMap(raw => {
    const m = /^IFC(LINE|ARC)INDEX\((\([^()]*\))\)$/.exec(raw.trim());
    requireValue(m);
    const run = tuple(m[2]).map(i => points[i - 1]);
    requireValue(run.length >= 2 && run.every(Boolean) && (m[1] === 'LINE' || run.length === 3));
    return m[1] === 'ARC' ? [arcThrough(...run)] : lines(run);
  }));
}

/** Parameter 0–1 of the point on the curve closest to `point`. */
export function parameterOf(c, point) {
  if (c.inverse) {
    return c.inverse(point);
  }
  c.samples ||= (c.grid.length < 65 ? [...new Set([...uniform(64), ...c.grid])].sort((a, b) => a - b) : c.grid)
    .map(t => ({ t, point: c.at(t) }));
  let best = 0;
  c.samples.forEach((s, i) => {
    if (s.point.distanceToSquared(point) < c.samples[best].point.distanceToSquared(point)) {
      best = i;
    }
  });
  let lo = c.samples[Math.max(0, best - 1)].t, hi = c.samples[Math.min(c.samples.length - 1, best + 1)].t;
  for (let i = 0; i < 60 && hi - lo > 1e-13; i++) {
    const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
    if (c.at(a).distanceToSquared(point) < c.at(b).distanceToSquared(point)) {
      hi = b;
    } else {
      lo = a;
    }
  }
  const t = (lo + hi) / 2, sample = c.samples[best];
  return sample.point.distanceToSquared(point) <= c.at(t).distanceToSquared(point) ? sample.t : t;
}

function trimmedCurve(index, p, z, depth) {
  // (BasisCurve, Trim1, Trim2, SenseAgreement, MasterRepresentation)
  const basis = curve(index, parseRef(p[0]), z, depth + 1);
  const preferPoint = (p[4] || '').trim() === '.CARTESIAN.';
  const parameter = raw => {
    const ref = /#(\d+)/.exec(raw), value = /IFCPARAMETERVALUE\(\s*([-+0-9.eE]+)\s*\)/i.exec(raw);
    if (value && !(ref && preferPoint)) {
      return basis.fromParameter ? basis.fromParameter(Number(value[1])) : Number(value[1]) / basis.span;
    }
    requireValue(ref);
    return parameterOf(basis, vector(index, Number(ref[1]), 'IFCCARTESIANPOINT', z));
  };
  const a = parameter(p[1]), forward = p[3] !== '.F.';
  let b = parameter(p[2]);
  if (basis.periodic) {
    while (forward && b <= a + 1e-9) {
      b += 1;
    }
    while (!forward && b >= a - 1e-9) {
      b -= 1;
    }
  }
  requireValue(Math.abs(b - a) > 0);
  return section(basis, a, b);
}

/**
 * @param {EntityIndex} index
 * @param {number} id - any bounded IfcCurve, IfcLine or a conic
 * @param {number} z - height of two-dimensional curves
 * @returns {{ at: function(number): THREE.Vector3, grid: number[], breaks: number[], span: number, periodic?: boolean }}
 *   `grid` = parameters of a smooth polyline, `breaks` = possible corners, `span` = length of the IFC parameter range
 */
export function curve(index, id, z = 0, depth = 0) {
  requireValue(depth < 8);
  const c = resolve(index, id, z, depth);
  c.periodic ??= !c.unbounded && closes(c);
  return c;
}

function resolve(index, id, z, depth) {
  const e = entity(index, id), p = splitParams(e.params);
  switch (e.type) {
    case 'IFCSURFACECURVE':
    case 'IFCSEAMCURVE':
    case 'IFCINTERSECTIONCURVE':
      return curve(index, parseRef(p[0]), z, depth + 1);
    case 'IFCLINE': {
      const origin = vector(index, parseRef(p[0]), 'IFCCARTESIANPOINT', z), v = params(index, parseRef(p[1]), 'IFCVECTOR');
      const step = vector(index, parseRef(v[0]), 'IFCDIRECTION').normalize().multiplyScalar(number(v[1]));
      requireValue(step.lengthSq() > 0);
      return {
        at: t => origin.clone().addScaledVector(step, t), grid: [0, 1], breaks: [], span: 1, unbounded: true,
        fromParameter: u => u, inverse: point => point.clone().sub(origin).dot(step) / step.lengthSq()
      };
    }
    case 'IFCCIRCLE':
    case 'IFCELLIPSE': {
      const a = number(p[1]), b = e.type === 'IFCCIRCLE' ? a : number(p[2]);
      requireValue(a > 0 && b > 0);
      return conic(frame(index, p[0], z), a, b, planeAngleScale(index));
    }
    case 'IFCPOLYLINE': {
      const points = parseRefList(p[0]).map(ref => vector(index, ref, 'IFCCARTESIANPOINT', z))
        .filter((q, i, all) => i === 0 || q.distanceToSquared(all[i - 1]) > 0);
      requireValue(points.length >= 2);
      return chain(points.slice(1).map((b, i) => lineCurve(points[i], b)));
    }
    case 'IFCINDEXEDPOLYCURVE':
      return indexedPolyCurve(index, p, z);
    case 'IFCBSPLINECURVEWITHKNOTS':
    case 'IFCRATIONALBSPLINECURVEWITHKNOTS': {
      const controls = parseRefList(p[1]).map(ref => vector(index, ref, 'IFCCARTESIANPOINT', z));
      requireValue(controls.length >= 2 && controls.length <= MAX_CONTROL_POINTS);
      const degree = number(p[0]), knots = expandKnots(tuple(p[5]), tuple(p[6]), degree, controls.length);
      const weights = e.type.startsWith('IFCRATIONAL') ? tuple(p[8]) : null;
      requireValue(knots && (!weights || (weights.length === controls.length && weights.every(w => w > 0))), 'Invalid spline');
      return splineCurve(controls, degree, knots, weights);
    }
    case 'IFCTRIMMEDCURVE':
      return trimmedCurve(index, p, z, depth);
    case 'IFCCOMPOSITECURVE':
    case 'IFCCOMPOSITECURVEONSURFACE':
    case 'IFCBOUNDARYCURVE':
    case 'IFCOUTERBOUNDARYCURVE': {
      return chain(parseRefList(p[0]).map(ref => {
        const segment = entity(index, ref), s = splitParams(segment.params);
        requireValue(segment.type.endsWith('COMPOSITECURVESEGMENT'), `Unsupported segment ${segment.type}`);
        const part = curve(index, parseRef(s[2]), z, depth + 1);
        requireValue(!part.unbounded);
        return s[1] === '.F.' ? reversed(part) : part;
      }));
    }
    default:
      throw new Error(`Unsupported curve ${e.type}`);
  }
}

/** True when the curve ends where it begins. */
export function closes(c) {
  const start = c.at(0), size = Math.max(...c.grid.map(t => c.at(t).distanceTo(start)));
  return c.at(1).distanceTo(start) <= size * 1e-6;
}

/** The whole curve as points. */
export const curvePoints = c => c.grid.map(t => c.at(t));
