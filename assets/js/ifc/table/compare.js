/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * Are elements of the same kind filled in the same way in all files?
 * What makes a kind is up to the user: any column may be chosen.
 */
window.IfcTableCompare = (function() {
    'use strict';

    const { reader, isFilled } = window.IfcTableColumns;

    /**
     * Columns that can pair elements of the files.
     * @param {object[][]} files  elements of each file
     * @returns {Array<{id: string, shared: number}>}  shared = values found in more files
     */
    function candidates(files, ids) {
        return ids.map(id => {
            const read = reader(id);
            const found = new Map();
            for (const items of files) {
                for (const value of new Set(items.map(read))) {
                    found.set(value, (found.get(value) ?? 0) + 1);
                }
            }
            return { id, shared: [...found].filter(([value, count]) => count > 1 && isFilled(value)).length };
        }).filter(({ shared }) => shared > 0);
    }

    /** missing = a file leaves out what another one fills; partial = filled only at some elements. */
    function levelOf(cells) {
        const present = cells.filter(cell => cell.total > 0);
        if (present.every(cell => cell.filled === 0) || present.every(cell => cell.filled === cell.total)) {
            return null;
        }
        return present.some(cell => cell.filled === 0) ? 'missing' : 'partial';
    }

    function fill(items, read) {
        const values = new Map();
        let filled = 0;
        const unfilled = [];
        for (const item of items) {
            const value = read(item);
            if (isFilled(value)) {
                filled++;
                values.set(value, (values.get(value) ?? 0) + 1);
            } else {
                unfilled.push(item);
            }
        }
        return { filled, total: items.length, values, unfilled };
    }

    /**
     * @param {object[][]} files
     * @param {string} by      column that says which elements are the same
     * @param {string[]} ids   properties to compare
     * @returns {{
     *   kinds: Array<{value: string, counts: number[], properties: Array<{id: string, level: string|null,
     *     files: Array<{filled: number, total: number, values: Map<string, number>, unfilled: object[]}>}>}>,
     *   alone: Array<{value: string, counts: number[]}>,
     *   unnamed: number[]
     * }}  alone = kinds of a single file, unnamed = elements without a kind
     */
    function compare(files, by, ids) {
        const kindOf = reader(by);
        const groups = new Map();
        const unnamed = files.map(() => 0);
        files.forEach((items, index) => {
            for (const item of items) {
                const value = kindOf(item);
                if (!isFilled(value)) {
                    unnamed[index]++;
                    continue;
                }
                if (!groups.has(value)) {
                    groups.set(value, files.map(() => []));
                }
                groups.get(value)[index].push(item);
            }
        });

        const readers = ids.filter(id => id !== by).map(id => ({ id, read: reader(id) }));
        const kinds = [];
        const alone = [];
        for (const [value, members] of [...groups].sort(([a], [b]) => window.IfcTableValues.compare(a, b))) {
            const counts = members.map(items => items.length);
            if (counts.filter(count => count > 0).length < 2) {
                alone.push({ value, counts });
                continue;
            }
            const properties = readers.map(({ id, read }) => {
                const cells = members.map(items => fill(items, read));
                return { id, files: cells, level: levelOf(cells) };
            });
            kinds.push({ value, counts, properties });
        }
        return { kinds, alone, unnamed };
    }

    const MAX_EXAMPLES = 5;

    /**
     * What has to be added, file by file.
     * @param {object} result   from compare()
     * @param {boolean} all     also properties that nobody fills
     * @returns {Array<{file: number, value: string, id: string, missing: number, total: number, examples: string[], items: object[]}>}
     *   examples = most used values of the other files
     */
    function missing(result, all) {
        return result.unnamed.flatMap((_, file) => result.kinds.flatMap(({ value, properties }) => properties
            .filter(({ level, files }) => (level || all) && files[file].filled < files[file].total)
            .map(({ id, files }) => {
                const used = new Map();
                files.forEach((cell, index) => {
                    if (index !== file) {
                        cell.values.forEach((count, text) => used.set(text, (used.get(text) ?? 0) + count));
                    }
                });
                const { filled, total, unfilled } = files[file];
                return {
                    file, value, id, missing: total - filled, total, items: unfilled,
                    examples: [...used].sort((a, b) => b[1] - a[1]).slice(0, MAX_EXAMPLES).map(([text]) => text)
                };
            })));
    }

    return Object.freeze({ candidates, compare, missing });
})();
