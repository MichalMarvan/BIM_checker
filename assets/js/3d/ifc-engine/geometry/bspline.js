/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// B-spline basis shared by curves and surfaces. Parameters run from 0 to 1 over the knot domain.

/** Expands knot multiplicities; null when they do not fit the degree and the control points. */
export function expandKnots(multiplicities, values, degree, count) {
  if (!Number.isInteger(degree) || degree < 1 || degree > 25 || multiplicities.length !== values.length) {
    return null;
  }
  const knots = [];
  for (let i = 0; i < values.length; i++) {
    const times = multiplicities[i];
    if (!Number.isInteger(times) || times < 1 || times > degree + 1 || (i > 0 && !(values[i] > values[i - 1]))) {
      return null;
    }
    for (let k = 0; k < times; k++) {
      knots.push(values[i]);
    }
  }
  return knots.length === count + degree + 1 && knots[count] > knots[degree] ? knots : null;
}

/** Knot spans inside the domain as parameters 0–1; `sharp` lists the knots where the shape may have an edge. */
export function knotSpans(knots, degree, count) {
  const from = knots[degree], range = knots[count] - from;
  const spans = [0], sharp = [];
  for (let i = degree + 1; i <= count; i++) {
    if (knots[i] > knots[i - 1]) {
      spans.push((knots[i] - from) / range);
    }
  }
  for (const t of spans.slice(1, -1)) {
    const same = knots.filter(k => Math.abs((k - from) / range - t) < 1e-12).length;
    if (same >= degree) {
      sharp.push(t);
    }
  }
  return { spans, sharp };
}

/**
 * Non-zero basis functions and their derivatives by the parameter 0–1.
 * @returns {{ first: number, values: number[], slopes: number[] }} `first` = index of the first control point
 */
export function basisAt(t, degree, knots, count) {
  const from = knots[degree], range = knots[count] - from;
  const x = from + Math.max(0, Math.min(1, t)) * range;
  let lo = degree, hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (knots[mid] <= x) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  while (knots[lo] === knots[lo + 1]) {
    lo--;
  }
  const span = lo, left = [], right = [];
  let values = [1], lower = [1];
  for (let d = 1; d <= degree; d++) {
    left[d] = x - knots[span + 1 - d];
    right[d] = knots[span + d] - x;
    lower = values;
    const next = [];
    let saved = 0;
    for (let r = 0; r < d; r++) {
      const part = values[r] / (right[r + 1] + left[d - r]);
      next[r] = saved + right[r + 1] * part;
      saved = left[d - r] * part;
    }
    next[d] = saved;
    values = next;
  }
  const first = span - degree;
  const slopes = values.map((_, j) => {
    const i = first + j;
    const a = j > 0 ? lower[j - 1] / (knots[i + degree] - knots[i]) : 0;
    const b = j < degree ? lower[j] / (knots[i + degree + 1] - knots[i + 1]) : 0;
    return degree * (a - b) * range;
  });
  return { first, values, slopes };
}
