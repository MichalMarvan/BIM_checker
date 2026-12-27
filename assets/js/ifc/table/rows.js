/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * Rows of the IFC table: which elements are shown, in what order and in which groups.
 */
window.IfcTableRows = (function() {
    'use strict';

    const { FIXED, reader, isFilled, isElement, property } = window.IfcTableColumns;
    const { compare, toNumber } = window.IfcTableValues;

    const COLUMN_NAMES = {
        guid: 'GUID', entita: '__entity__', entity: '__entity__', name: '__name__', název: '__name__',
        soubor: '__file__', file: '__file__', layer: 'Layer', vrstva: 'Layer'
    };

    /** "/pattern/flags" → test function; null when the text is not a regular expression. */
    function regexTest(text) {
        const match = text.match(/^\/(.+)\/([a-z]*)$/);
        if (!match) {
            return null;
        }
        // g and y would remember the position between elements
        const regex = new RegExp(match[1], match[2].replace(/[gy]/g, ''));
        return value => regex.test(value);
    }

    function textsOf(item) {
        const texts = [item.guid, item.entity, item.name, item.fileName, item.layer ?? ''];
        for (const properties of Object.values(item.propertySets)) {
            for (const [name, value] of Object.entries(properties)) {
                texts.push(name, String(value));
            }
        }
        return texts;
    }

    /**
     * Words (all must be found), /regular expression/, or "Column text" and "Column /expression/"
     * when the first word is a column.
     * @throws {SyntaxError} wrong regular expression
     */
    function searchTest(term, ids) {
        const text = term.trim();
        const [, first, rest] = text.match(/^(\S+)\s+(.+)$/) ?? [];
        if (first) {
            const fixed = COLUMN_NAMES[first.toLowerCase()];
            const columns = fixed ? [fixed] : ids.filter(id => {
                const prop = property(id);
                return prop && (prop.propName === first || `${prop.psetName}.${prop.propName}` === first);
            });
            if (columns.length > 0) {
                const readers = columns.map(reader);
                const lower = rest.toLowerCase();
                const test = regexTest(rest) ?? (value => value.toLowerCase().includes(lower));
                return item => readers.some(read => {
                    const value = read(item);
                    return value !== '' && test(value);
                });
            }
        }
        const test = regexTest(text);
        if (test) {
            return item => textsOf(item).some(test);
        }
        const words = text.toLowerCase().split(/\s+/);
        return item => {
            const texts = textsOf(item).map(value => value.toLowerCase());
            return words.every(word => texts.some(value => value.includes(word)));
        };
    }

    /** filter: {values?: Set<string>, unfilled?: boolean, min?: number, max?: number} */
    function filterTest(id, filter) {
        const read = reader(id);
        return item => {
            const value = read(item);
            if (filter.unfilled && isFilled(value)) {
                return false;
            }
            if (filter.values && !filter.values.has(value)) {
                return false;
            }
            if (filter.min !== undefined || filter.max !== undefined) {
                const number = toNumber(value);
                return number !== null && number >= (filter.min ?? -Infinity) && number <= (filter.max ?? Infinity);
            }
            return true;
        };
    }

    function grouped(items, groupBy, collapsed) {
        const read = reader(groupBy);
        const groups = new Map();
        for (const item of items) {
            const value = read(item);
            const label = isFilled(value) ? value : '';
            if (!groups.has(label)) {
                groups.set(label, []);
            }
            groups.get(label).push(item);
        }
        return [...groups].sort(([a], [b]) => compare(a, b)).flatMap(([label, members]) => [
            { group: true, label, items: members, collapsed: collapsed.has(label) },
            ...(collapsed.has(label) ? [] : members.map(item => ({ item })))
        ]);
    }

    /**
     * @param {object} view
     * @param {Iterable<object>} view.items      all rows of all files
     * @param {string[]} view.ids                property columns that exist
     * @param {'elements'|'all'} [view.kind]
     * @param {Function|null} [view.within]      extra condition (3D viewer, spatial tree)
     * @param {string} [view.search]
     * @param {Map<string, object>} [view.filters]
     * @param {string[]} [view.shownIds]         columns "only unfilled" looks into; all by default
     * @returns {{items: object[], rows: Array<{item: object}|{group: true, label: string, items: object[], collapsed: boolean}>}}
     */
    function build({ items, ids, kind = 'elements', within = null, search = '', filters = new Map(), onlyUnfilled = false,
        shownIds = ids, sort = null, groupBy = null, collapsed = new Set() }) {
        const tests = [];
        if (kind === 'elements') {
            tests.push(isElement);
        }
        if (within) {
            tests.push(within);
        }
        if (search.trim()) {
            tests.push(searchTest(search, ids));
        }
        for (const [id, filter] of filters) {
            tests.push(filterTest(id, filter));
        }
        if (onlyUnfilled) {
            const readers = shownIds.filter(id => !FIXED.includes(id)).map(reader);
            tests.push(item => readers.some(read => !isFilled(read(item))));
        }
        const shown = [...items].filter(item => tests.every(test => test(item)));
        if (sort) {
            const read = reader(sort.id);
            const keys = new Map(shown.map(item => [item, read(item)]));
            shown.sort((a, b) => compare(keys.get(a), keys.get(b), sort.direction));
        }
        return { items: shown, rows: groupBy ? grouped(shown, groupBy, collapsed) : shown.map(item => ({ item })) };
    }

    return Object.freeze({ build });
})();
