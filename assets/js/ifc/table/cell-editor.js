/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/** Text field in a cell of the table: Enter or leaving saves, Escape does not. */
window.IfcCellEditor = (function() {
    'use strict';

    /**
     * @param {HTMLElement} cell
     * @param {string} label  what is being edited, for screen readers
     * @param {{save: (value: string) => void, close: () => void}} owner  close = the keyboard goes back to the table
     * @returns {HTMLInputElement|null} null when the cell is being edited already
     */
    return function openCellEditor(cell, label, { save, close }) {
        if (cell.querySelector('.cell-editor')) {
            return null;
        }
        const before = cell.textContent;
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'cell-editor';
        input.value = before;
        input.setAttribute('aria-label', label);

        // removing the field from the page fires blur once more
        let finished = false;
        const finish = keep => {
            if (finished) {
                return;
            }
            finished = true;
            const value = input.value.trim();
            const changed = keep && value !== before.trim();
            cell.textContent = changed ? value : before;
            if (changed) {
                save(value);
            }
        };
        input.addEventListener('blur', () => finish(true));
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === 'Escape') {
                event.stopPropagation();
                finish(event.key === 'Enter');
                close();
            }
        });

        cell.replaceChildren(input);
        input.focus();
        input.select();
        return input;
    };
})();
