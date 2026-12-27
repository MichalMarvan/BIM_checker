/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// Mesh of a surface trimmed by loops. Points of the loops are used as they are,
// so faces sharing an edge fit together without gaps.
import * as THREE from '../../../vendor/three/three.module.js';
import { requireValue } from './curves.js';
import { parametersOf } from './surfaces.js';

const MAX_TRIANGLES = 400000;
const MAX_DEPTH = 14;

/** Loop of points → parameters on the surface; collapsed sides get two corners. */
function toRing(s, points, sense, tolerance) {
  const poleOf = point => s.poles.find(pole => pole.point.distanceTo(point) <= tolerance);
  const count = points.length, start = points.findIndex(point => !poleOf(point));
  requireValue(start >= 0);
  const ring = [];
  let previous = null, pole = null;
  for (let i = 0; i <= count; i++) {
    const point = points[(start + i) % count], at = poleOf(point);
    if (at) {
      if (!pole) {
        const uv = previous.slice();
        uv[at.axis] = at.value;
        ring.push({ uv, point, real: false });
      }
      pole = at;
      continue;
    }
    let uv = parametersOf(s, point, previous, tolerance);
    if (pole) {
      const free = 1 - pole.axis, period = s.periods[free];
      if (period) {
        // The face lies to the left of its boundary, that decides which way round the pole it goes.
        const upper = previous[pole.axis] < pole.value;
        const direction = (upper ? -1 : 1) * sense * (pole.axis === 1 ? 1 : -1);
        let turn = (uv[free] - previous[free]) / period * direction;
        turn -= Math.floor(turn);
        if (turn < 1e-6) {
          turn = 1;
        }
        uv = uv.slice();
        uv[free] = previous[free] + turn * direction * period;
      }
      const corner = uv.slice();
      corner[pole.axis] = pole.value;
      ring.push({ uv: corner, point: pole.point, real: true });
      pole = null;
    }
    ring.push({ uv, point, real: true });
    previous = uv;
  }
  if (points.follow) {
    ring.forEach(v => {
      v.real = false;
    });
  }
  const first = ring[0], last = ring[ring.length - 1];
  const winding = [0, 1].map(k => (s.periods[k] ? Math.round((last.uv[k] - first.uv[k]) / s.periods[k]) : 0));
  requireValue([0, 1].every(k => Math.abs(last.uv[k] - first.uv[k] - winding[k] * s.periods[k]) < 1e-3 * (s.periods[k] || spread(ring, k))), 'Loop does not close');
  if (winding.every(w => w === 0)) {
    ring.pop();
  }
  return { ring, winding };
}

function spread(ring, k) {
  const values = ring.map(v => v.uv[k]);
  return Math.max(...values) - Math.min(...values) || 1;
}

const area = ring => ring.reduce((sum, { uv: a }, i) => {
  const b = ring[(i + 1) % ring.length].uv, o = ring[0].uv;
  return sum + (a[0] - o[0]) * (b[1] - o[1]) - (b[0] - o[0]) * (a[1] - o[1]);
}, 0) / 2;

const shifted = (ring, k, by) => ring.map(v => {
  const uv = v.uv.slice();
  uv[k] += by;
  return { ...v, uv };
});

/** Closes a loop running around the surface by a collapsed side. */
function closeByPole(s, { ring, winding }, sense) {
  const free = winding[0] ? 0 : 1, poles = s.poles.filter(pole => pole.axis !== free);
  requireValue(poles.length > 0, 'Loop around the surface without an opposite one');
  // Left of the boundary: larger v when u grows, smaller u when v grows.
  const up = Math.sign(winding[free]) * sense * (free === 0 ? 1 : -1) > 0;
  const mean = ring.reduce((sum, v) => sum + v.uv[1 - free], 0) / ring.length;
  const pole = poles.find(p => (p.value > mean) === up) || poles[0];
  const corner = v => {
    const uv = v.uv.slice();
    uv[1 - free] = pole.value;
    return { uv, point: pole.point, real: false };
  };
  const last = ring[ring.length - 1];
  return [...ring.slice(0, -1), { ...last, real: false }, corner(last), corner(ring[0])];
}

/** Joins two loops running around the surface into one by an artificial seam. */
function joinAround(s, a, b) {
  const free = a.winding[0] ? 0 : 1;
  requireValue(Math.abs(a.winding[free]) === 1 && Math.abs(b.winding[free]) === 1 && !a.winding[1 - free] && !b.winding[1 - free]);
  let second = b.ring;
  if (a.winding[free] === b.winding[free]) {
    second = [...second].reverse().map((v, i, all) => ({ ...v, real: all[i + 1]?.real ?? true }));
  }
  const period = s.periods[free], end = a.ring[a.ring.length - 1];
  const open = second.slice(0, -1), turn = second[second.length - 1].uv[free] - second[0].uv[free];
  const distance = v => Math.abs(v.uv[free] - end.uv[free] - Math.round((v.uv[free] - end.uv[free]) / period) * period);
  let from = 0;
  open.forEach((v, i) => {
    if (distance(v) < distance(open[from])) {
      from = i;
    }
  });
  const rotated = [...open.slice(from), ...shifted(open.slice(0, from + 1), free, turn)];
  const aligned = shifted(rotated, free, Math.round((end.uv[free] - rotated[0].uv[free]) / period) * period);
  return [...a.ring.slice(0, -1), { ...end, real: false }, ...aligned.slice(0, -1), { ...aligned[aligned.length - 1], real: false }];
}

function wholeSurface(s) {
  requireValue(s.domain, 'Unbounded surface');
  const [[u0, u1], [v0, v1]] = s.domain;
  return [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(uv => ({ uv, point: s.at(...uv), real: false }));
}

/** Outer ring and holes in one unrolled sheet of the parameters. */
function layout(s, loops, sense, tolerance) {
  const rings = loops.map(points => toRing(s, points, sense, tolerance));
  const around = rings.filter(r => r.winding.some(w => w !== 0));
  const flat = rings.filter(r => !around.includes(r)).map(r => r.ring);
  let outer;
  if (around.length === 2) {
    outer = joinAround(s, ...around);
  } else if (around.length === 1) {
    outer = closeByPole(s, around[0], sense);
  } else {
    requireValue(around.length === 0, 'Too many loops around the surface');
    if (flat.length) {
      outer = flat.reduce((a, b) => (Math.abs(area(b)) > Math.abs(area(a)) ? b : a));
      flat.splice(flat.indexOf(outer), 1);
    } else {
      outer = wholeSurface(s);
    }
  }
  const middle = (ring, k) => {
    const values = ring.map(v => v.uv[k]);
    return (Math.max(...values) + Math.min(...values)) / 2;
  };
  const holes = flat.map(hole => [0, 1].reduce((ring, k) => (
    s.periods[k] ? shifted(ring, k, Math.round((middle(outer, k) - middle(ring, k)) / s.periods[k]) * s.periods[k]) : ring), hole));
  return [outer, ...holes];
}

/**
 * @param {Surface} s
 * @param {(THREE.Vector3[] & { follow?: boolean })[]} loops - closed loops without the repeated last point, none = the whole
 *   surface; sides of a loop with `follow` lie on the surface instead of being straight
 * @param {boolean} sameSense - false turns the face against the normal of the surface
 * @returns {{ positions: number[], indices: number[] }}
 */
export function trimmedFace(s, loops, sameSense) {
  const size = new THREE.Box3().setFromPoints(loops.flat()).getSize(new THREE.Vector3()).length();
  const tolerance = Math.max(1e-6, size * 1e-3), sense = sameSense ? 1 : -1;
  const rings = layout(s, loops, sense, tolerance);
  // Directions of different units (millimetres and turns) have to be comparable for the triangulation.
  const scale = [0, 1].map(k => 1 / spread(rings[0], k));
  const flat = rings.map(ring => ring.map(({ uv }) => new THREE.Vector2(uv[0] * scale[0], uv[1] * scale[1])));
  const triangles = THREE.ShapeUtils.triangulateShape(flat[0], flat.slice(1));
  requireValue(triangles.length > 0, 'Triangulation failed');

  const cuts = s.cuts.map((list, k) => (s.periods[k] && list.length ? [-2, -1, 0, 1, 2].flatMap(turn => [0, ...list].map(c => c + turn)) : list));
  const vertices = rings.flat(), real = new Set();
  let base = 0;
  for (const ring of rings) {
    ring.forEach((v, i) => {
      if (v.real) {
        const a = base + i, b = base + (i + 1) % ring.length;
        real.add(a < b ? `${a}|${b}` : `${b}|${a}`);
      }
    });
    base += ring.length;
  }

  // An edge is divided by the same rule in both triangles that share it.
  const middles = new Map();
  const divide = (a, b) => {
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (middles.has(key)) {
      return middles.get(key);
    }
    const p = vertices[Math.min(a, b)], q = vertices[Math.max(a, b)];
    let at = null;
    for (const k of [0, 1]) {
      const lo = Math.min(p.uv[k], q.uv[k]), hi = Math.max(p.uv[k], q.uv[k]), gap = 1e-5;
      const cut = at === null ? cuts[k].find(c => c > lo + gap && c < hi - gap) : undefined;
      if (cut !== undefined) {
        at = (cut - p.uv[k]) / (q.uv[k] - p.uv[k]);
      }
    }
    if (at === null && Math.hypot(...[0, 1].map(k => (p.uv[k] - q.uv[k]) / s.steps[k])) > 1.5) {
      at = 0.5;
    }
    let result = null;
    if (at !== null) {
      const uv = [0, 1].map(k => p.uv[k] + (q.uv[k] - p.uv[k]) * at), boundary = real.has(key);
      // On the boundary the neighbour has a straight edge.
      result = vertices.push({ uv, point: boundary ? p.point.clone().lerp(q.point, at) : s.at(...uv) }) - 1;
      if (boundary) {
        for (const end of [a, b]) {
          real.add(end < result ? `${end}|${result}` : `${result}|${end}`);
        }
      }
    }
    middles.set(key, result);
    return result;
  };

  const indices = [];
  const emit = (a, b, c, depth) => {
    const ab = depth < MAX_DEPTH ? divide(a, b) : null, bc = depth < MAX_DEPTH ? divide(b, c) : null, ca = depth < MAX_DEPTH ? divide(c, a) : null;
    const divided = [ab, bc, ca].filter(v => v !== null).length;
    if (divided === 0) {
      const [p, q, r] = [a, b, c].map(i => vertices[i].point);
      if (p.distanceToSquared(q) > 0 && q.distanceToSquared(r) > 0 && r.distanceToSquared(p) > 0) {
        indices.push(a, b, c);
        requireValue(indices.length / 3 < MAX_TRIANGLES, 'Face tessellation budget exceeded');
      }
    } else if (divided === 3) {
      emit(a, ab, ca, depth + 1);
      emit(ab, b, bc, depth + 1);
      emit(ca, bc, c, depth + 1);
      emit(ab, bc, ca, depth + 1);
    } else {
      // Turned so that the undivided edge (or the only divided one) is known.
      const [x, y, z, xy, yz] = divided === 1
        ? (ab !== null ? [a, b, c, ab] : bc !== null ? [b, c, a, bc] : [c, a, b, ca])
        : (ca === null ? [a, b, c, ab, bc] : ab === null ? [b, c, a, bc, ca] : [c, a, b, ca, ab]);
      if (divided === 1) {
        emit(x, xy, z, depth + 1);
        emit(xy, y, z, depth + 1);
      } else {
        emit(xy, y, yz, depth + 1);
        emit(x, xy, yz, depth + 1);
        emit(x, yz, z, depth + 1);
      }
    }
  };
  for (const [a, b, c] of triangles) {
    const [p, q, r] = [a, b, c].map(i => vertices[i].uv);
    const cross = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    if (cross > 0 === sameSense) {
      emit(a, b, c, 0);
    } else {
      emit(a, c, b, 0);
    }
  }
  return { positions: vertices.flatMap(v => v.point.toArray()), indices };
}
