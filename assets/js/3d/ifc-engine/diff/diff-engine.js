// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Comparison of two versions of a model. Elements are matched by GUID; those without a partner
// by type, name and position, because some programs give new GUIDs on every export.

import { extractEntityName, extractEntityGuid } from '../parser/entity-name.js';
import { extractPropertiesFor } from '../properties/psets.js';
import { splitParams } from '../parser/step-parser.js';
import { parseRef, parseRefList } from '../geometry/step-helpers.js';
import { SPATIAL_CONTAINER_TYPES } from '../constants.js';
import { detectProductTypes } from '../parser/product-detect.js';
import { decodeIFCString } from '../parser/ifc-decoder.js';

const TOLERANCE_M = 0.005;
const SAME_PLACE_M = 1;
const ATTRIBUTES = [['Description', 3], ['ObjectType', 4]];

/**
 * @param {EntityIndex} indexV1 - older version
 * @param {EntityIndex} indexV2 - newer version
 * @param {{ boxesV1?: Map<number, {min, max}>, boxesV2?: Map<number, {min, max}> }} [shapes] - boxes of drawn elements
 * @returns {{ added: object[], removed: object[], same: object[],
 *   changed: Array<{ v1: object, v2: object, changes: Array<{ kind: 'type'|'attribute'|'storey'|'property'|'position'|'shape', name?: string, from, to }> }> }}
 *   elements as { expressId, ifcType, name, guid }
 */
export function computeDiff(indexV1, indexV2, { boxesV1 = new Map(), boxesV2 = new Map() } = {}) {
    const [first, second] = [readElements(indexV1, boxesV1), readElements(indexV2, boxesV2)];
    const byGuid = new Map(second.filter(element => element.guid).map(element => [element.guid, element]));
    const pairs = [];
    const alone = [];
    for (const v1 of first) {
        const v2 = v1.guid && byGuid.get(v1.guid);
        if (v2) {
            byGuid.delete(v1.guid);
            pairs.push([v1, v2]);
        } else {
            alone.push(v1);
        }
    }
    const paired = new Set(pairs.map(([, v2]) => v2));
    const free = new Map();
    for (const element of second) {
        if (!paired.has(element)) {
            const key = `${element.ifcType}|${element.name}`;
            free.set(key, [...(free.get(key) || []), element]);
        }
    }
    const removed = [];
    for (const v1 of alone) {
        const candidates = free.get(`${v1.ifcType}|${v1.name}`) || [];
        const away = v2 => (v1.box && v2.box ? distance(centerOf(v1.box), centerOf(v2.box)) : candidates.length === 1 && !v1.box && !v2.box ? 0 : Infinity);
        const nearest = candidates.filter(v2 => away(v2) < SAME_PLACE_M).sort((a, b) => away(a) - away(b))[0];
        if (nearest) {
            candidates.splice(candidates.indexOf(nearest), 1);
            pairs.push([v1, nearest]);
        } else {
            removed.push(reference(v1));
        }
    }

    const storeys = [readStoreys(indexV1), readStoreys(indexV2)];
    const changed = [];
    const same = [];
    for (const [v1, v2] of pairs) {
        const changes = [
            ...compareAttributes(v1, v2),
            ...compareStorey(storeys[0].get(v1.expressId), storeys[1].get(v2.expressId)),
            ...compareShape(v1, v2),
            ...compareProperties(indexV1, v1.expressId, indexV2, v2.expressId)
        ];
        if (changes.length) {
            changed.push({ v1: reference(v1), v2: reference(v2), changes });
        } else {
            same.push(reference(v2));
        }
    }
    return { added: [...free.values()].flat().map(reference), removed, changed, same };
}

const reference = ({ expressId, ifcType, name, guid }) => ({ expressId, ifcType, name, guid });
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function readElements(index, boxes) {
    const products = detectProductTypes(index);
    return index.types()
        .filter(type => products.has(type) || SPATIAL_CONTAINER_TYPES.has(type))
        .flatMap(type => index.byType(type))
        .map(({ expressId, type, params }) => {
            const parts = splitParams(params);
            return {
                expressId,
                ifcType: type,
                name: extractEntityName(params),
                guid: extractEntityGuid(params),
                attributes: ATTRIBUTES.map(([, position]) => (/^'/.test(parts[position] || '') ? decodeIFCString(parts[position].slice(1, -1)) : '')),
                box: boxes.get(expressId)
            };
        });
}

function readStoreys(index) {
    const storeys = new Map();
    for (const { params } of index.byType('IfcRelContainedInSpatialStructure')) {
        const parts = splitParams(params);
        const storey = index.byExpressId(parseRef(parts[5]));
        if (storey) {
            const place = { guid: extractEntityGuid(storey.params), name: extractEntityName(storey.params) || storey.type };
            for (const id of parseRefList(parts[4])) {
                storeys.set(id, place);
            }
        }
    }
    return storeys;
}

function compareAttributes(v1, v2) {
    return [
        ...(v1.ifcType === v2.ifcType ? [] : [{ kind: 'type', from: v1.ifcType, to: v2.ifcType }]),
        ...((v1.name || '') === (v2.name || '') ? [] : [{ kind: 'attribute', name: 'Name', from: v1.name || '', to: v2.name || '' }]),
        ...ATTRIBUTES.flatMap(([name], i) => (v1.attributes[i] === v2.attributes[i] ? [] : [{ kind: 'attribute', name, from: v1.attributes[i], to: v2.attributes[i] }]))
    ];
}

function compareStorey(from, to) {
    return from?.guid === to?.guid || from?.name === to?.name ? [] : [{ kind: 'storey', from: from?.name || '', to: to?.name || '' }];
}

const sizeOf = ({ min, max }) => [max.x - min.x, max.y - min.y, max.z - min.z];
const centerOf = ({ min, max }) => [(max.x + min.x) / 2, (max.y + min.y) / 2, (max.z + min.z) / 2];

/** Change of size, or a move in metres. Sizes are width, depth and height (the scene has Y up). */
function compareShape(v1, v2) {
    if (!v1.box || !v2.box) {
        return [];
    }
    const [a, b] = [sizeOf(v1.box), sizeOf(v2.box)];
    if (a.some((value, i) => Math.abs(value - b[i]) > TOLERANCE_M)) {
        const text = ([x, y, z]) => [x, z, y].map(value => value.toFixed(2)).join(' × ');
        return [{ kind: 'shape', from: text(a), to: text(b) }];
    }
    const moved = distance(centerOf(v1.box), centerOf(v2.box));
    return moved > TOLERANCE_M ? [{ kind: 'position', from: 0, to: moved }] : [];
}

function compareProperties(indexV1, id1, indexV2, id2) {
    const [before, after] = [readProperties(indexV1, id1), readProperties(indexV2, id2)];
    return [...new Set([...before.keys(), ...after.keys()])]
        .filter(name => before.get(name) !== after.get(name))
        .map(name => ({ kind: 'property', name, from: before.get(name) ?? '', to: after.get(name) ?? '' }));
}

function readProperties(index, expressId) {
    const values = new Map();
    for (const set of extractPropertiesFor(index, expressId)?.propertySets || []) {
        for (const { name, value } of set.properties) {
            values.set(`${set.name}.${name}`, String(value ?? ''));
        }
    }
    return values;
}
