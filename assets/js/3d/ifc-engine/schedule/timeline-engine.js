// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Construction progress: which elements belong to a task and what state they are in on a given day.
//
// Schedule: { id, name, createdAt, tasks: [{ id, name, start, end, elements }] }, days as YYYY-MM-DD.
// `elements` are texts that stay valid after the model is loaded again: an IFC GUID, a type (IfcWall)
// or a storey (storey:1NP).

import { foldText } from '../fold-text.js';

export const NOT_STARTED = 'not-started';
export const IN_PROGRESS = 'in-progress';
export const COMPLETED = 'completed';
const ORDER = [NOT_STARTED, IN_PROGRESS, COMPLETED];
const STOREY = 'storey:';

export const storeyRule = name => `${STOREY}${name}`;

/** State of a task on a day; both the first and the last day are working days. */
export function taskStatusAt(task, day) {
    if (day < task.start) {
        return NOT_STARTED;
    }
    return day > task.end ? COMPLETED : IN_PROGRESS;
}

/**
 * Elements of every task in the loaded models.
 * @returns {Array<Array<{modelId: string, expressId: number}>>} in the order of tasks
 */
export function resolveElements(engine, { tasks }) {
    const items = engine.search({ drawn: true, limit: Number.MAX_SAFE_INTEGER });
    const storeys = engine.storeyNames();
    const groups = new Map();
    const put = (key, item) => {
        if (!groups.has(key)) {
            groups.set(key, []);
        }
        groups.get(key).push(item);
    };
    for (const { modelId, expressId, ifcType, guid } of items) {
        const item = { modelId, expressId };
        put(guid, item);
        put(ifcType, item);
        const storey = storeys.get(`${modelId}|${expressId}`);
        if (storey) {
            put(STOREY + foldText(storey), item);
        }
    }
    const find = rule => groups.get(rule)
        || groups.get(rule.toLowerCase().startsWith(STOREY) ? STOREY + foldText(rule.slice(STOREY.length)) : rule.toUpperCase())
        || [];
    return tasks.map(task => [...new Set((task.elements || []).flatMap(find))]);
}

/**
 * The most advanced state of every element with a task.
 * @param {Array<Array<{modelId, expressId}>>} elements - from resolveElements()
 * @returns {Map<string, { item: object, status: string }>} by 'modelId|expressId'
 */
export function statusOfElements({ tasks }, elements, day) {
    const states = new Map();
    tasks.forEach((task, i) => {
        const status = taskStatusAt(task, day);
        for (const item of elements[i]) {
            const key = `${item.modelId}|${item.expressId}`;
            const known = states.get(key);
            if (!known || ORDER.indexOf(status) > ORDER.indexOf(known.status)) {
                states.set(key, { item, status });
            }
        }
    });
    return states;
}
