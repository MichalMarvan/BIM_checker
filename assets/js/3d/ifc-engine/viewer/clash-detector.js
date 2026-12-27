// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Clash detection on the real shape of elements: candidates by their boxes, then the triangles.
// The size of a clash is the thickness of the overlap, so elements that merely touch are not reported.

import * as THREE from 'three';
import { extractElementGeometry } from './merged-model.js';

const MM = 1000;
const DEFAULT_TOLERANCE_MM = 10;
const MAX_CONTACT_POINTS = 16;
const YIELD_AFTER_MS = 40;
/** Not a solid part of the building, compared only when chosen explicitly. */
const NOT_SOLID = new Set(['IFCSPACE', 'IFCOPENINGELEMENT', 'IFCSITE', 'IFCVIRTUALELEMENT', 'IFCANNOTATION', 'IFCGRID', 'IFCGEOGRAPHICELEMENT', 'IFCEXTERNALSPATIALELEMENT']);
const RAYS = [[0.577, 0.211, 0.789], [-0.333, 0.881, 0.337], [0.827, -0.439, -0.289]].flatMap(d => [new THREE.Vector3(...d).normalize(), new THREE.Vector3(...d).normalize().negate()]);

const keyOf = item => `${item.modelId}|${item.expressId}`;

function collectElements(viewer) {
    const elements = new Map();
    for (const [modelId, model] of viewer._models) {
        if (model.merged) {
            for (const [expressId, box] of viewer._mergedElementBoxes(model)) {
                const geometry = () => {
                    const part = extractElementGeometry(model.meshes[0], model.mergedTable, expressId);
                    return part ? [part.applyMatrix4(model.meshes[0].matrixWorld)] : [];
                };
                elements.set(`${modelId}|${expressId}`, { modelId, expressId, ifcType: model.elementInfo?.get(expressId)?.ifcType || '', box, geometry });
            }
            continue;
        }
        for (const mesh of model.meshes) {
            const { expressId, ifcType } = mesh.userData;
            if (expressId === null || expressId === undefined) {
                continue;
            }
            mesh.updateMatrixWorld(true);
            const key = `${modelId}|${expressId}`;
            const element = elements.get(key) || { modelId, expressId, ifcType: ifcType || '', box: new THREE.Box3(), parts: [], geometry() { return this.parts.map(part => part.geometry.clone().applyMatrix4(part.matrixWorld)); } };
            element.parts.push(mesh);
            element.box.expandByObject(mesh);
            elements.set(key, element);
        }
    }
    return elements;
}

/** Pairs whose boxes are closer than `gap`, found by sweeping along the X axis. */
function* candidatePairs(elements, isPair, gap) {
    const sorted = [...elements].sort((a, b) => a.box.min.x - b.box.min.x);
    let active = [];
    for (const b of sorted) {
        active = active.filter(a => a.box.max.x + gap >= b.box.min.x);
        for (const a of active) {
            if (a.box.max.y + gap >= b.box.min.y && b.box.max.y + gap >= a.box.min.y
                && a.box.max.z + gap >= b.box.min.z && b.box.max.z + gap >= a.box.min.z && isPair(a, b)) {
                yield [a, b];
            }
        }
        active.push(b);
    }
}

const overlapOf = (a, b) => new THREE.Vector3().subVectors(a.max.clone().min(b.max), a.min.clone().max(b.min));
const smallest = v => Math.min(v.x, v.y, v.z);

function sameBox(a, b, tolerance) {
    return ['x', 'y', 'z'].every(axis => Math.abs(a.min[axis] - b.min[axis]) <= tolerance && Math.abs(a.max[axis] - b.max[axis]) <= tolerance);
}

/**
 * Is the point inside the solid? Crossings are counted with their direction, so overlapping parts are
 * fine. The count is the same in every direction, unless the surface is open and has no inside; one
 * direction may differ because of a ray that goes exactly through an edge.
 */
function isInside(tree, point) {
    const counts = RAYS.map(direction => tree.raycast(new THREE.Ray(point, direction), THREE.DoubleSide)
        .reduce((sum, hit) => sum + Math.sign(hit.face.normal.dot(direction)), 0));
    const [low, high] = [Math.min(...counts), Math.max(...counts)];
    return [low, high].some(count => count !== 0 && counts.filter(other => other === count).length >= RAYS.length - 1);
}

function spread(list, count) {
    return list.length <= count ? list : Array.from({ length: count }, (_, i) => list[Math.floor(i * list.length / count)]);
}

function verticesInside(tree, other, box) {
    const position = other.geometry.getAttribute('position');
    const candidates = [];
    for (let i = 0; i < position.count; i++) {
        const point = new THREE.Vector3().fromBufferAttribute(position, i);
        if (box.containsPoint(point)) {
            candidates.push(point);
        }
    }
    return spread(candidates, MAX_CONTACT_POINTS).filter(point => isInside(tree, point));
}

/**
 * Thickness of the common volume of two solids, as large as can be proved by points inside both.
 * Overlaps up to `tolerance` are not measured, which makes the many merely touching pairs quick.
 * @returns {{ size: number, point: THREE.Vector3 }|null}
 */
function overlapOfSolids(a, b, overlapBox, tolerance) {
    const onBoth = [];
    a.bvhcast(b, new THREE.Matrix4(), {
        intersectsTriangles(first, second) {
            const edge = new THREE.Line3();
            if (first.intersectsTriangle(second, edge, true) && edge.distanceSq() > 0) {
                onBoth.push(edge.start.clone(), edge.end.clone());
            }
            return false;
        }
    });
    const points = [...spread(onBoth, MAX_CONTACT_POINTS), ...verticesInside(b, a, overlapBox), ...verticesInside(a, b, overlapBox)];
    let best = null;
    const middle = new THREE.Vector3();
    const target = {};
    const most = 0.98 * smallest(overlapBox.getSize(new THREE.Vector3()));
    for (let i = 0; i < points.length; i++) {
        for (let j = i; j < points.length; j++) {
            middle.addVectors(points[i], points[j]).multiplyScalar(0.5);
            const enough = (best?.size || tolerance) / 2;
            const depth = [a, b].reduce((least, tree) => (least > enough ? Math.min(least, tree.closestPointToPoint(middle, target, enough).distance) : least), Infinity);
            if (depth > enough && isInside(a, middle) && isInside(b, middle)) {
                best = { size: 2 * depth, point: middle.clone() };
                if (best.size >= most) {
                    return best;
                }
            }
        }
    }
    return best;
}

/**
 * @param {object} viewer - ViewerCore
 * @param {{
 *   a?: Array<{modelId, expressId}>, b?: Array<{modelId, expressId}>,   // groups, everything solid by default
 *   toleranceMm?: number,    // smaller overlaps are ignored
 *   clearanceMm?: number,    // report also gaps smaller than this
 *   signal?: AbortSignal,
 *   onProgress?: (done: number, total: number) => void,
 * }} [options]
 * @returns {Promise<{ clashes: Array<{ id: string, type: 'hard'|'clearance'|'duplicate',
 *   a: {modelId, expressId, ifcType}, b: {modelId, expressId, ifcType},
 *   overlap: number, distance: number, point: [number, number, number] }>, stats: object }>} sizes in mm, largest overlap first
 */
export async function detectClashes(viewer, { a, b, toleranceMm = DEFAULT_TOLERANCE_MM, clearanceMm = 0, signal, onProgress } = {}) {
    const started = performance.now();
    const { MeshBVH } = await import('three-mesh-bvh');
    const elements = collectElements(viewer);
    const group = items => new Set(items ? items.map(keyOf) : [...elements].filter(([, element]) => !NOT_SOLID.has(element.ifcType)).map(([key]) => key));
    const [first, second] = [group(a), group(b)];
    const chosen = [...elements].filter(([key]) => first.has(key) || second.has(key)).map(([, element]) => element);
    const isPair = (x, y) => (first.has(keyOf(x)) && second.has(keyOf(y))) || (first.has(keyOf(y)) && second.has(keyOf(x)));
    const tolerance = toleranceMm / MM;
    const clearance = clearanceMm / MM;
    const pairs = [...candidatePairs(chosen, isPair, clearance)];

    const treesOf = element => (element.trees ||= element.geometry().map(geometry => new MeshBVH(geometry)));
    const clashes = [];
    const report = (type, x, y, point, sizes) => {
        const ref = ({ modelId, expressId, ifcType }) => ({ modelId, expressId, ifcType });
        clashes.push({ id: `clash_${clashes.length + 1}`, type, a: ref(x), b: ref(y), overlap: 0, distance: 0, ...sizes, point: point.toArray() });
    };

    const check = (x, y) => {
        if (x.ifcType === y.ifcType && sameBox(x.box, y.box, Math.max(tolerance, 1 / MM))) {
            report('duplicate', x, y, x.box.getCenter(new THREE.Vector3()));
            return;
        }
        const overlapBox = x.box.clone().intersect(y.box);
        let best = null;
        if (smallest(overlapOf(x.box, y.box)) > tolerance) {
            for (const treeX of treesOf(x)) {
                for (const treeY of treesOf(y)) {
                    const found = overlapOfSolids(treeX, treeY, overlapBox, tolerance);
                    best = found && found.size > (best?.size || 0) ? found : best;
                }
            }
        }
        if (best && best.size > tolerance) {
            report('hard', x, y, best.point, { overlap: best.size * MM });
            return;
        }
        if (clearance > 0) {
            let gap = null;
            for (const treeX of treesOf(x)) {
                for (const treeY of treesOf(y)) {
                    if (treeX.intersectsGeometry(treeY.geometry, new THREE.Matrix4())) {
                        return;
                    }
                    const near = {};
                    const found = treeX.closestPointToGeometry(treeY.geometry, new THREE.Matrix4(), near, {}, 0, clearance);
                    if (found && found.distance <= clearance && !(found.distance >= gap?.distance)) {
                        gap = { distance: found.distance, point: near.point.clone() };
                    }
                }
            }
            if (gap) {
                report('clearance', x, y, gap.point, { distance: gap.distance * MM });
            }
        }
    };

    let paused = performance.now();
    let done = 0;
    for (const [x, y] of pairs) {
        if (signal?.aborted) {
            break;
        }
        check(x, y);
        done++;
        if (performance.now() - paused > YIELD_AFTER_MS) {
            onProgress?.(done, pairs.length);
            await new Promise(resolve => { setTimeout(resolve, 0); });
            paused = performance.now();
        }
    }
    clashes.sort((x, y) => y.overlap - x.overlap || x.distance - y.distance);
    return {
        clashes,
        stats: { elements: chosen.length, pairs: pairs.length, tested: done, stopped: Boolean(signal?.aborted), durationMs: Math.round(performance.now() - started) }
    };
}
