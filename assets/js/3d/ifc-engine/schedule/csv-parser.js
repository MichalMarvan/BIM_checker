// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Schedule as a CSV table. Columns: name, start, end, optionally id and elements (separated by semicolons).

import { generateScheduleId } from './schedule-store.js';
import { foldText } from '../fold-text.js';
import '../../../common/csv.js';

const HEADINGS = {
    id: ['id'],
    name: ['name', 'nazev', 'ukol', 'task', 'cinnost'],
    start: ['start', 'zacatek', 'zahajeni', 'od'],
    end: ['end', 'finish', 'konec', 'dokonceni', 'do'],
    elements: ['elements', 'prvky', 'guid']
};
const REQUIRED = ['name', 'start', 'end'];

function toDay(text) {
    const value = String(text || '').trim();
    const iso = /^\d{4}-\d{2}-\d{2}/.exec(value);
    if (iso) {
        return iso[0];
    }
    const czech = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/.exec(value);
    return czech ? `${czech[3]}-${czech[2].padStart(2, '0')}-${czech[1].padStart(2, '0')}` : null;
}

/**
 * @param {string} text
 * @param {{ name?: string }} [options]
 * @returns {object} schedule, see timeline-engine.js
 * @throws {Error} with `missing` = names of missing columns, or `empty` when no row can be used
 */
export function parseScheduleCsv(text, { name = 'CSV' } = {}) {
    const heading = text.slice(0, text.search(/\r?\n|$/));
    const delimiter = heading.split(';').length > heading.split(',').length ? ';' : ',';
    const [head = [], ...rows] = globalThis.BIMCSV.parseRows(text, { delimiter }).filter(row => row.some(cell => cell.trim()));
    const names = head.map(foldText);
    const column = Object.fromEntries(Object.entries(HEADINGS).map(([key, words]) => [key, names.findIndex(cell => words.includes(cell))]));
    const missing = REQUIRED.filter(key => column[key] < 0);
    if (missing.length) {
        throw Object.assign(new Error(`missing columns: ${missing.join(', ')}`), { missing });
    }
    const cell = (row, key) => (column[key] < 0 ? '' : String(row[column[key]] ?? '').trim());
    const tasks = rows.map((row, i) => ({
        id: cell(row, 'id') || String(i + 1),
        name: cell(row, 'name'),
        start: toDay(cell(row, 'start')),
        end: toDay(cell(row, 'end')),
        elements: cell(row, 'elements').split(/[;\n]/).map(rule => rule.trim()).filter(Boolean)
    })).filter(task => task.name && task.start && task.end && task.start <= task.end);
    if (!tasks.length) {
        throw Object.assign(new Error('no usable rows'), { empty: true });
    }
    return { id: generateScheduleId(), name, createdAt: Date.now(), tasks };
}

/** @returns {string} CSV that parseScheduleCsv() reads back */
export function writeScheduleCsv({ tasks }) {
    return globalThis.BIMCSV.encodeRows([
        ['id', 'name', 'start', 'end', 'elements'],
        ...tasks.map(({ id, name, start, end, elements }) => [id, name, start, end, elements.join(';')])
    ]);
}
