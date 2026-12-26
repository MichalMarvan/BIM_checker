/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// Evaluates whole IfcBooleanResult trees and subtracts openings from elements. The exact special
// cases (extrusions with a shared axis, half-space clips) go first because they produce the
// smallest meshes; the general mesh boolean covers everything else.

import * as THREE from '../../../vendor/three/three.module.js';
import { splitParams } from '../parser/step-parser.js';
import { parseRef, parseRefList } from './step-helpers.js';
import { tryExtrudedDifference2D } from './mesh-types.js';
import { resolveHalfSpace, tryHalfSpaceDifference } from './halfspace-clip.js';
import { tryBooleanDifference } from './boolean-extra.js';
import { halfSpaceGeometry, meshBoolean, subtractAll } from './mesh-csg.js';

const BOOLEAN_TYPES = new Set(['IFCBOOLEANRESULT', 'IFCBOOLEANCLIPPINGRESULT']);
const HALF_SPACE_TYPES = new Set(['IFCHALFSPACESOLID', 'IFCPOLYGONALBOUNDEDHALFSPACE', 'IFCBOXEDHALFSPACE']);
const MAX_DEPTH = 64;

/** Id of the boolean a representation item stands for (directly or as an IfcCsgSolid), else null. */
export function booleanRoot(entityIndex, id) {
  const entity = entityIndex.byExpressId(id);
  if (entity?.type === 'IFCCSGSOLID') {
    const root = parseRef(splitParams(entity.params)[0]);
    return BOOLEAN_TYPES.has(entityIndex.byExpressId(root)?.type) ? root : null;
  }
  return BOOLEAN_TYPES.has(entity?.type) ? id : null;
}

/**
 * @param {(entityIndex, id: number) => THREE.BufferGeometry|null} buildLeaf
 * @returns {{geometry: THREE.BufferGeometry|null}|null} null = not solvable, geometry null = the
 *   operands leave no material
 */
export function evaluateBoolean(entityIndex, id, buildLeaf, depth = 0) {
  if (depth > MAX_DEPTH) {
    return null;
  }
  const root = booleanRoot(entityIndex, id);
  if (!root) {
    const geometry = buildLeaf(entityIndex, id);
    return geometry && { geometry };
  }
  const parts = splitParams(entityIndex.byExpressId(root).params);
  const operator = (parts[0] || '').trim().replace(/\./g, '');
  const firstId = parseRef(parts[1]);
  const secondId = parseRef(parts[2]);
  if (!firstId || !secondId) {
    return null;
  }
  if (operator === 'DIFFERENCE') {
    const exact = tryExtrudedDifference2D(entityIndex, firstId, secondId)
            || tryHalfSpaceDifference(entityIndex, firstId, secondId, buildLeaf)
            || tryBooleanDifference(entityIndex, firstId, secondId, buildLeaf);
    if (exact) {
      return { geometry: exact };
    }
  }

  const first = evaluateBoolean(entityIndex, firstId, buildLeaf, depth + 1);
  if (!first) {
    return null;
  }
  const secondEntity = entityIndex.byExpressId(secondId);
  if (HALF_SPACE_TYPES.has(secondEntity?.type)) {
    return combineWithHalfSpace(entityIndex, operator, first, secondEntity);
  }
  const second = evaluateBoolean(entityIndex, secondId, buildLeaf, depth + 1);
  if (!second) {
    return null;
  }
  if (!first.geometry || !second.geometry) {
    if (operator === 'UNION') {
      return first.geometry ? first : second;
    }
    return operator === 'DIFFERENCE' ? first : { geometry: null };
  }
  return meshBoolean(operator, first.geometry, second.geometry);
}

function combineWithHalfSpace(entityIndex, operator, first, entity) {
  if (operator === 'UNION') {
    return null; // infinite result
  }
  if (!first.geometry) {
    return first;
  }
  const halfSpace = entity.type === 'IFCBOXEDHALFSPACE'
    ? resolveHalfSpace(entityIndex, { ...entity, type: 'IFCHALFSPACESOLID' }) // the box is only a hint
    : resolveHalfSpace(entityIndex, entity);
  if (!halfSpace) {
    return null;
  }
  const { geometry } = first;
  geometry.computeBoundingBox();
  const box = geometry.boundingBox.clone().translate(new THREE.Vector3(...(geometry.userData?.localOrigin || [0, 0, 0])));
  const material = halfSpaceGeometry(halfSpace, box);
  return material && meshBoolean(operator, geometry, material);
}

// ---------------------------------------------------------------- openings

/** Openings that cut a product: its own ones and those of the elements it is a part of. */
export function openingsOf(entityIndex, productId) {
  const { voids, parents } = openingRelations(entityIndex);
  if (voids.size === 0) {
    return [];
  }
  const found = [];
  const seen = new Set();
  for (let id = productId; id && !seen.has(id); id = parents.get(id)) {
    seen.add(id);
    found.push(...(voids.get(id) || []));
  }
  return found;
}

function openingRelations(entityIndex) {
  if (!entityIndex._openingRelations) {
    const voids = new Map();
    for (const relation of entityIndex.byType('IFCRELVOIDSELEMENT')) {
      const parts = splitParams(relation.params);
      const host = parseRef(parts[4]);
      const opening = parseRef(parts[5]);
      if (host && opening) {
        voids.set(host, [...(voids.get(host) || []), opening]);
      }
    }
    const parents = new Map();
    if (voids.size > 0) {
      for (const relation of entityIndex.byType('IFCRELAGGREGATES')) {
        const parts = splitParams(relation.params);
        for (const part of parseRefList(parts[5] || '')) {
          parents.set(part, parseRef(parts[4]));
        }
      }
    }
    entityIndex._openingRelations = { voids, parents };
  }
  return entityIndex._openingRelations;
}

/**
 * Subtracts built openings from the items of an element.
 * @param {{matrix: THREE.Matrix4, items: object[], diagnostics: object}} host
 * @param {{matrix: THREE.Matrix4, items: object[]}[]} openings
 */
export function cutOpenings(host, openings) {
  const cutters = openings.flatMap(opening => opening.items.map(item => ({
    geometry: item.bufferGeometry,
    matrix: worldMatrix(opening, item)
  })));
  host.items = host.items.flatMap(item => {
    const toItem = worldMatrix(host, item);
    if (!(Math.abs(toItem.determinant()) > 0)) {
      return [item];
    }
    toItem.invert();
    const { geometry, applied, failed } = subtractAll(item.bufferGeometry, cutters.map(cutter => ({
      geometry: cutter.geometry,
      matrix: toItem.clone().multiply(cutter.matrix)
    })));
    host.diagnostics.exactBooleanDifferenceCount += applied;
    host.diagnostics.fallbackGeometryCount += failed;
    if (!geometry) {
      return [];
    }
    if (geometry === item.bufferGeometry) {
      return [item];
    }
    return [{ ...item, bufferGeometry: geometry, bbox: geometry.boundingBox }];
  });
}

function worldMatrix(product, item) {
  return item.parentMatrix ? product.matrix.clone().multiply(item.parentMatrix) : product.matrix.clone();
}
