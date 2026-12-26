// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// IFC 4.3 stationing: STATION referents nested in an alignment, each with a distance along it and
// Pset_Stationing (Station, HasIncreasingStation). A referent whose station does not follow from the
// one before it is a station equation: the alignment then skips or repeats a range of stations.

import { splitParams } from '../parser/step-parser.js';
import { parseRef, parseRefList, parseWrappedNum } from '../geometry/step-helpers.js';

const TOLERANCE = 1e-3; // m

const enumValue = raw => /\.(\w+)\./.exec(raw || '')?.[1];
const text = raw => /^'(.*)'$/s.exec(raw || '')?.[1];

function distanceAlong(entityIndex, referent) {
  const follow = (ref, type, attribute) => {
    const entity = entityIndex.byExpressId(ref);
    return entity?.type === type ? splitParams(entity.params)[attribute] : null;
  };
  const relative = parseRef(follow(parseRef(referent[5]), 'IFCLINEARPLACEMENT', 1));
  const point = parseRef(follow(relative, 'IFCAXIS2PLACEMENTLINEAR', 0));
  return parseWrappedNum(follow(point, 'IFCPOINTBYDISTANCEEXPRESSION', 0))?.value || 0;
}

/**
 * Stationing of an alignment in metres, ordered along it.
 *
 * @param {EntityIndex} entityIndex
 * @param {number[]} children entities nested in the alignment
 * @returns {Array<{distance: number, station: number, sign: 1 | -1}>}
 */
export function readStationing(entityIndex, children) {
  const scale = entityIndex._lengthScale || 1;
  const referents = new Map();
  for (const id of children) {
    const entity = entityIndex.byExpressId(id);
    if (entity?.type !== 'IFCREFERENT') {
      continue;
    }
    const attributes = splitParams(entity.params);
    if (enumValue(attributes[7]) === 'STATION') {
      referents.set(id, attributes);
    }
  }
  if (!referents.size) {
    return [];
  }

  const stationing = [];
  for (const rel of entityIndex.byType('IfcRelDefinesByProperties')) {
    const parts = splitParams(rel.params);
    const ids = parseRefList(parts[4]).filter(id => referents.has(id));
    const pset = ids.length && entityIndex.byExpressId(parseRef(parts[5]));
    if (!pset || pset.type !== 'IFCPROPERTYSET') {
      continue;
    }
    const psetParts = splitParams(pset.params);
    if (text(psetParts[2]) !== 'Pset_Stationing') {
      continue;
    }
    const values = {};
    for (const id of parseRefList(psetParts[4])) {
      const property = entityIndex.byExpressId(id);
      if (property?.type !== 'IFCPROPERTYSINGLEVALUE') {
        continue;
      }
      const [name, , value] = splitParams(property.params);
      values[text(name)] = value;
    }
    const station = parseWrappedNum(values.Station);
    if (!station) {
      continue;
    }
    const sign = enumValue(values.HasIncreasingStation) === 'F' ? -1 : 1;
    for (const id of ids) {
      stationing.push({ distance: distanceAlong(entityIndex, referents.get(id)) * scale, station: station.value * scale, sign });
    }
  }
  return stationing.sort((a, b) => a.distance - b.distance);
}

/**
 * Replace distances along an alignment by stations. A station equation gets two samples in the same
 * point, one with the station behind it and one with the station ahead.
 *
 * @param {{points: number[][], stations: number[], tangents: number[][], elementIndex: number[]}} sampled
 * @param {ReturnType<typeof readStationing>} stationing
 */
export function applyStationing(sampled, stationing) {
  if (!stationing.length) {
    return sampled;
  }
  const stationAt = ({ distance, station, sign }, d) => station + sign * (d - distance);
  const equations = stationing.filter((s, i) => i > 0
    && (s.sign !== stationing[i - 1].sign || Math.abs(stationAt(stationing[i - 1], s.distance) - s.station) > TOLERANCE));

  const out = { points: [], stations: [], tangents: [], elementIndex: [] };
  const push = (point, station, tangent, element) => {
    out.points.push(point);
    out.stations.push(station);
    out.tangents.push(tangent);
    out.elementIndex.push(element);
  };
  const mix = (a, b, t) => a.map((v, i) => v + t * (b[i] - v));
  let current = stationing[0], next = 0;
  sampled.stations.forEach((d, i) => {
    while (next < equations.length && equations[next].distance <= d) {
      const equation = equations[next++];
      const from = Math.max(i - 1, 0);
      const range = d - sampled.stations[from];
      const t = range > 0 ? (equation.distance - sampled.stations[from]) / range : 0;
      const point = mix(sampled.points[from], sampled.points[i], t);
      const tangent = mix(sampled.tangents[from], sampled.tangents[i], t);
      push(point, stationAt(current, equation.distance), tangent, sampled.elementIndex?.[i]);
      push([...point], equation.station, [...tangent], sampled.elementIndex?.[i]);
      current = equation;
    }
    if (current.distance === d && out.stations.length && out.stations.at(-1) === current.station) {
      return;
    }
    push(sampled.points[i], stationAt(current, d), sampled.tangents[i], sampled.elementIndex?.[i]);
  });
  return out;
}
