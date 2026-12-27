// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Table of elements with columns of choice, sorting, sums and export.

import '../../common/csv.js';
import { tr } from '../i18n.js';
import { foldText } from '../ifc-engine/fold-text.js';
import { download, elementCount, emptyState, escapeHtml, nextFrame, pick, recall, remember } from './panel-kit.js';

const STORE = 'bim_checker_table_columns_v2';
const DEFAULT_COLUMNS = [{ attribute: 'name' }, { attribute: 'ifcType' }];
const ROWS = 300;
const isNumber = value => value !== '' && Number.isFinite(Number(value));
const compare = (a, b) => (isNumber(a) && isNumber(b) ? Number(a) - Number(b) : String(a).localeCompare(String(b), undefined, { numeric: true }));
const key = item => `${item.modelId}|${item.expressId}`;

export default class SchedulePanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        this.columns = recall(STORE, DEFAULT_COLUMNS);
        this.sort = { column: 0, direction: 1 };
        this.onSelection = () => (this.onlySelected ? this._renderRows() : this._markSelected());
        titleEl.textContent = tr('viewer3d.tool.schedule');
    }

    async mount() {
        this.host.closest('.v3d-panel')?.classList.add('v3d-panel--wide');
        this.host.innerHTML = emptyState('⏳', tr('viewer3d.common.loading'));
        await nextFrame();
        this.items = this.engine.search({ drawn: true, limit: Number.MAX_SAFE_INTEGER });
        if (!this.items.length) {
            this.host.innerHTML = emptyState('📋', tr('viewer3d.status.loadFirst'));
            return;
        }
        const properties = this.engine.getAvailableProperties(undefined, { drawn: true });
        this.host.innerHTML = `
            <div class="v3d-panel__row v3d-panel__field">
                <input class="v3d-panel__input" type="search" data-role="filter" placeholder="${tr('viewer3d.table.filter')}" aria-label="${tr('viewer3d.table.filter')}">
                <select class="v3d-panel__select" data-role="add" aria-label="${tr('viewer3d.table.addColumn')}">
                    <option value="">${tr('viewer3d.table.addColumn')}</option>
                    ${['name', 'ifcType', 'guid'].map(attribute => `<option value="${escapeHtml(JSON.stringify({ attribute }))}">${tr(`viewer3d.table.${attribute}`)}</option>`).join('')}
                    ${properties.map(({ pset, property }) => `<option value="${escapeHtml(JSON.stringify({ pset, property }))}">${escapeHtml(property)} (${escapeHtml(pset)})</option>`).join('')}
                </select>
            </div>
            <div class="v3d-panel__row v3d-panel__field">
                <b class="v3d-panel__grow" data-role="count"></b>
                <label class="v3d-panel__toggle"><input type="checkbox" data-role="selected"> ${tr('viewer3d.table.onlySelected')}</label>
                <button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="select-all">${tr('viewer3d.kit.selectAll')}</button>
                <button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="csv" title="${tr('viewer3d.table.csvHint')}">⇣ CSV</button>
                <button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="json">⇣ JSON</button>
            </div>
            <div class="v3d-table" data-role="table"></div>`;
        this.host.querySelector('[data-role="filter"]').addEventListener('input', () => this._renderRows());
        this.host.querySelector('[data-role="add"]').addEventListener('change', event => {
            this._setColumns([...this.columns, JSON.parse(event.target.value)]);
            event.target.value = '';
        });
        this.host.querySelector('[data-role="selected"]').addEventListener('change', event => {
            this.onlySelected = event.target.checked;
            this._renderRows();
        });
        this.host.addEventListener('click', event => this._click(event));
        this.engine.on('selectionChanged', this.onSelection);
        this._renderRows();
    }

    destroy() {
        this.engine.off('selectionChanged', this.onSelection);
    }

    /** Header and all rows of the current filter, each with its GUID first. */
    exportRows() {
        return [
            ['GUID', ...this.columns.map(column => this._label(column))],
            ...this._rows().map(({ item, cells }) => [item.guid, ...cells])
        ];
    }

    _label({ attribute, property }) {
        return attribute ? tr(`viewer3d.table.${attribute}`) : property;
    }

    _setColumns(columns) {
        this.columns = columns;
        remember(STORE, columns);
        this._renderRows();
    }

    /** Filtered and sorted rows. */
    _rows() {
        const text = foldText(this.host.querySelector('[data-role="filter"]').value);
        const selected = this.onlySelected ? new Set(this.engine.getSelectedEntities().map(key)) : null;
        const rows = this.items
            .filter(item => !selected || selected.has(key(item)))
            .map(item => ({
                item,
                cells: this.columns.map(({ attribute, pset, property }) =>
                    (attribute ? item[attribute] : this.engine.getPropertyValue(item.modelId, item.expressId, pset, property)) ?? '')
            }))
            .filter(({ cells }) => !text || cells.some(cell => foldText(cell).includes(text)));
        const { column, direction } = this.sort;
        if (this.sorted && column < this.columns.length) {
            rows.sort((a, b) => {
                const [x, y] = [a.cells[column], b.cells[column]];
                return x === '' || y === '' ? (x === '') - (y === '') : direction * compare(x, y);
            });
        }
        return rows;
    }

    _renderRows() {
        const rows = this._rows();
        this.shown = rows.map(row => row.item);
        const number = value => value.toLocaleString(document.documentElement.lang || undefined, { maximumFractionDigits: 3 });
        const sums = this.columns.map((column, i) => {
            const values = rows.map(row => row.cells[i]).filter(value => value !== '');
            return !column.attribute && values.length && values.every(isNumber) ? number(values.reduce((sum, value) => sum + Number(value), 0)) : '';
        });
        const arrow = i => (this.sorted && this.sort.column === i ? (this.sort.direction > 0 ? ' ▲' : ' ▼') : '');
        this.host.querySelector('[data-role="count"]').textContent = elementCount(rows.length);
        this.host.querySelector('[data-role="table"]').innerHTML = `
            <table>
                <thead><tr>${this.columns.map((column, i) => `<th title="${escapeHtml(column.pset || '')}">
                    <button type="button" data-sort="${i}">${escapeHtml(this._label(column))}${arrow(i)}</button>
                    ${this.columns.length > 1 ? `<button type="button" data-remove="${i}" title="${tr('viewer3d.common.remove')}" aria-label="${tr('viewer3d.common.remove')}">×</button>` : ''}
                </th>`).join('')}</tr></thead>
                <tbody>${rows.slice(0, ROWS).map(({ cells }, i) => `<tr data-row="${i}" tabindex="0">${cells.map(cell => `<td title="${escapeHtml(cell)}">${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody>
                ${sums.some(Boolean) ? `<tfoot><tr>${sums.map(sum => `<td>${sum && `Σ ${sum}`}</td>`).join('')}</tr></tfoot>` : ''}
            </table>
            ${rows.length > ROWS ? `<p class="v3d-panel__hint">${tr('viewer3d.table.firstRows', { count: ROWS })}</p>` : ''}`;
        this._markSelected();
    }

    _markSelected() {
        const selected = new Set(this.engine.getSelectedEntities().map(key));
        this.host.querySelectorAll('[data-row]').forEach(row => row.classList.toggle('is-active', selected.has(key(this.shown[Number(row.dataset.row)]))));
    }

    _click(event) {
        const data = event.target.closest('[data-sort], [data-remove], [data-act], [data-row]')?.dataset;
        if (!data) {
            return;
        }
        if (data.sort) {
            const column = Number(data.sort);
            this.sort = { column, direction: this.sorted && this.sort.column === column ? -this.sort.direction : 1 };
            this.sorted = true;
            this._renderRows();
        } else if (data.remove) {
            this._setColumns(this.columns.filter((_, i) => i !== Number(data.remove)));
        } else if (data.row) {
            pick(this.engine, [this.shown[Number(data.row)]]);
        } else if (data.act === 'select-all') {
            pick(this.engine, this.shown);
        } else if (data.act === 'csv') {
            download(new Blob([globalThis.BIMCSV.encodeRows(this.exportRows())], { type: 'text/csv;charset=utf-8' }), `${tr('viewer3d.table.file')}.csv`);
        } else if (data.act === 'json') {
            const [names, ...rows] = this.exportRows();
            download(new Blob([JSON.stringify(rows.map(row => Object.fromEntries(row.map((value, i) => [names[i], value]))), null, 2)], { type: 'application/json' }), `${tr('viewer3d.table.file')}.json`);
        }
    }
}
