/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * Values of the IFC table: how they are ordered and which edits were not saved yet.
 */
window.IfcTableValues = (function() {
    'use strict';

    const collator = new Intl.Collator('cs', { numeric: true });
    const NUMBER = /^[+-]?\d+(?:[.,]\d+)?(?:e[+-]?\d+)?$/i;
    const savedEdits = new Map();

    const isEmpty = value => value === undefined || value === null || value === '' || value === '-';
    const toNumber = value => NUMBER.test(String(value).trim()) ? Number(String(value).trim().replace(',', '.')) : null;

    /** Order of two cells: numbers by size, then texts; empty cells are last in both directions. */
    function compare(a, b, direction = 'asc') {
        if (isEmpty(a) || isEmpty(b)) {
            return isEmpty(a) - isEmpty(b);
        }
        const [x, y] = [toNumber(a), toNumber(b)];
        let order;
        if (x !== null && y !== null) {
            order = x - y;
        } else if (x !== null || y !== null) {
            order = x !== null ? -1 : 1;
        } else {
            order = collator.compare(a, b);
        }
        return direction === 'desc' ? -order : order;
    }

    function editsOf(file, modifications) {
        const prefix = `${fileKey(file)}|||`;
        return JSON.stringify(Object.entries(modifications).filter(([key]) => key.startsWith(prefix)));
    }

    const fileKey = file => (isEmpty(file.fileId) ? `name:${file.fileName}` : `id:${file.fileId}`);

    /** Remember that the present edits of the file are in a saved IFC. */
    function markSaved(file, modifications) {
        savedEdits.set(fileKey(file), editsOf(file, modifications));
    }

    function unsavedFiles(files, modifications) {
        return files.filter(file => editsOf(file, modifications) !== (savedEdits.get(fileKey(file)) ?? '[]'));
    }

    return Object.freeze({ compare, toNumber, markSaved, unsavedFiles });
})();
