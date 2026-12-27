// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan

import * as THREE from 'three';

const PALETTE = [
    0xef4444, 0x3b82f6, 0x10b981, 0xf59e0b, 0x8b5cf6,
    0xec4899, 0x06b6d4, 0x84cc16, 0xf97316, 0x6366f1,
    0xa855f7, 0x14b8a6, 0xeab308, 0x22c55e, 0xd946ef
];
const EMPTY_COLOR = 0x9ca3af;
const RANGES = 8;
const MAX_SEPARATE_NUMBERS = 12;
const GOLDEN_ANGLE = 0.61803398875;

const isEmpty = value => value === null || value === undefined || String(value).trim() === '';
const hsl = (h, s, l) => new THREE.Color().setHSL(h % 1, s, l).getHex();

/** Distinct colour for any index: the palette first, then ever new shades. */
function colorAt(index) {
    if (index < PALETTE.length) {
        return PALETTE[index];
    }
    const step = index - PALETTE.length;
    return hsl(step * GOLDEN_ANGLE, 0.5 + 0.2 * (step % 2), 0.36 + 0.09 * (step % 4));
}

function ranges(entries) {
    const numbers = entries.map(entry => Number(entry.value));
    const min = numbers.reduce((a, b) => Math.min(a, b));
    const max = numbers.reduce((a, b) => Math.max(a, b));
    const width = (max - min) / RANGES;
    const groups = Array.from({ length: RANGES }, (_, i) => ({
        from: min + i * width,
        to: i === RANGES - 1 ? max : min + (i + 1) * width,
        color: hsl(0.66 * (1 - i / (RANGES - 1)), 0.8, 0.5),
        items: []
    }));
    entries.forEach((entry, i) => groups[Math.min(RANGES - 1, Math.floor((numbers[i] - min) / width))].items.push(entry.item));
    return groups;
}

/**
 * Elements grouped by a value, with a colour for every group. Many different numbers
 * are split into ranges { from, to }, everything else has one group per value { label }.
 * @param {Array<{item: object, value: *}>} entries
 * @returns {Array<{label?: string, from?: number, to?: number, empty?: boolean, color: number, items: object[]}>}
 */
export function groupByValue(entries) {
    const filled = entries.filter(entry => !isEmpty(entry.value));
    const empty = entries.filter(entry => isEmpty(entry.value)).map(entry => entry.item);
    const byLabel = new Map();
    for (const { item, value } of filled) {
        const label = String(value);
        if (!byLabel.has(label)) {
            byLabel.set(label, []);
        }
        byLabel.get(label).push(item);
    }
    const numeric = filled.length > 0 && filled.every(entry => Number.isFinite(Number(entry.value)));
    const groups = numeric && byLabel.size > MAX_SEPARATE_NUMBERS
        ? ranges(filled)
        : [...byLabel.keys()]
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
            .map((label, i) => ({ label, color: colorAt(i), items: byLabel.get(label) }));
    return empty.length ? [...groups, { label: '', empty: true, color: EMPTY_COLOR, items: empty }] : groups;
}
