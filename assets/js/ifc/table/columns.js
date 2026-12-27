/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * Columns of the IFC table: what an element has in them, how far they are filled,
 * and how the user arranged them.
 */
window.IfcTableColumns = (function() {
    'use strict';

    const SEPARATOR = '|||';
    const NAME = '__name__';
    const FIXED = [NAME, '__entity__', 'Layer', 'GUID', '__file__'];
    const LAYOUT_KEY = 'ifcTable.layout';
    const LAYOUTS_KEY = 'ifcTable.layouts';
    const PLACEHOLDERS_KEY = 'ifcTable.placeholders';
    const DEFAULT_PLACEHOLDERS = ['Nevyplněno'];

    const FIXED_VALUE = {
        __name__: item => (item.name === '-' ? '' : item.name),
        __entity__: item => item.entity,
        Layer: item => (item.layer === '-' ? '' : item.layer),
        GUID: item => item.guid,
        __file__: item => item.fileName
    };

    const idOf = (psetName, propName) => psetName + SEPARATOR + propName;

    /** {psetName, propName}, or null for a fixed column. */
    function property(id) {
        const at = id.indexOf(SEPARATOR);
        return at === -1 ? null : { psetName: id.slice(0, at), propName: id.slice(at + SEPARATOR.length) };
    }

    /** Function item → text of the column. */
    function reader(id) {
        const prop = property(id);
        const read = prop
            ? item => item.propertySets[prop.psetName]?.[prop.propName]
            : FIXED_VALUE[id];
        return item => String(read(item) ?? '');
    }

    function load(key, fallback) {
        try {
            return JSON.parse(localStorage.getItem(key)) ?? fallback;
        } catch {
            return fallback;
        }
    }

    function store(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch (error) {
            console.warn('[ifc-table] settings were not saved:', error);
        }
    }

    // =======================
    // FILLED OR NOT
    // =======================

    let placeholders;
    function setPlaceholders(words) {
        placeholders = new Set(['', '-', ...words.map(word => word.trim().toLowerCase())]);
    }
    setPlaceholders(load(PLACEHOLDERS_KEY, DEFAULT_PLACEHOLDERS));

    const isFilled = value => !placeholders.has(String(value ?? '').trim().toLowerCase());

    const GLOBAL_ID = /^[0-3][0-9A-Za-z_$]{21}$/;
    const NOT_ELEMENT = /(TYPE|STYLE)$|^IFC(PRESENTATIONLAYER|MATERIAL|PERSON|ORGANIZATION|APPLICATION)/;
    const STRUCTURE = /^IFC(PROJECT|SITE|BUILDING|BUILDINGSTOREY|(BRIDGE|ROAD|RAILWAY|FACILITY)(PART\w*)?|MARINE(FACILITY|PART))$/;

    /** Something with its own identity in the model, not a layer, a person or a type. */
    const isElement = item => GLOBAL_ID.test(item.guid) && !NOT_ELEMENT.test(item.entity);

    /**
     * How the columns look like over the given elements. The building, layers and the like
     * matter only where they have a value: they would hide what all the elements have in common.
     * @returns {Map<string, {filled: number, total: number, common: string|null}>}
     */
    function describe(items, ids) {
        const elements = [];
        const rest = [];
        for (const item of items) {
            (isElement(item) && !STRUCTURE.test(item.entity) ? elements : rest).push(item);
        }
        const main = elements.length > 0 ? elements : items;
        const others = elements.length > 0 ? rest : [];
        return new Map(ids.map(id => {
            const read = reader(id);
            const counts = new Map();
            for (const item of main) {
                const value = read(item);
                counts.set(value, (counts.get(value) ?? 0) + 1);
            }
            let common = main.length > 1 && counts.size === 1 ? counts.keys().next().value : null;
            let total = main.length;
            for (const value of property(id) ? others.map(read).filter(isFilled) : []) {
                counts.set(value, (counts.get(value) ?? 0) + 1);
                total++;
                if (value !== common) {
                    common = null;
                }
            }
            let filled = 0;
            for (const [value, count] of counts) {
                filled += isFilled(value) ? count : 0;
            }
            return [id, { filled, total, common }];
        }));
    }

    // =======================
    // =======================
    // ARRANGEMENT
    // =======================

    /** `kept` are columns the user wants to see although all their values are the same. */
    const emptyLayout = () => ({ order: [], hidden: [], pinned: [NAME], kept: [], widths: {} });

    /** Ids to show: pinned first, then in the user's order, columns not seen before last. */
    function arrange(ids, layout) {
        const place = new Map(layout.order.map((id, index) => [id, index]));
        const pinned = new Set(layout.pinned);
        const hidden = new Set(layout.hidden);
        const rank = id => place.get(id) ?? Infinity;
        const sorted = ids
            .map((id, index) => ({ id, index }))
            .sort((a, b) => (rank(a.id) === rank(b.id) ? a.index - b.index : rank(a.id) - rank(b.id)))
            .map(({ id }) => id)
            .filter(id => !hidden.has(id));
        return [...sorted.filter(id => pinned.has(id)), ...sorted.filter(id => !pinned.has(id))];
    }

    return Object.freeze({
        NAME,
        FIXED,
        idOf,
        property,
        reader,
        isFilled,
        isElement,
        describe,
        emptyLayout,
        arrange,
        loadLayout: () => ({ ...emptyLayout(), ...load(LAYOUT_KEY, {}) }),
        saveLayout: layout => store(LAYOUT_KEY, layout),
        loadNamed: () => load(LAYOUTS_KEY, {}),
        saveNamed: layouts => store(LAYOUTS_KEY, layouts),
        placeholders: () => load(PLACEHOLDERS_KEY, DEFAULT_PLACEHOLDERS),
        savePlaceholders(words) {
            store(PLACEHOLDERS_KEY, words);
            setPlaceholders(words);
        }
    });
})();
