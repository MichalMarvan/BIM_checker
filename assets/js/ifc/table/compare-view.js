/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * Comparison of files on the page: the choice of what makes elements the same,
 * and a grid with properties in rows and files in columns.
 */
window.IfcTableCompareView = (function() {
    'use strict';

    const Columns = window.IfcTableColumns;
    const { candidates, compare, missing } = window.IfcTableCompare;
    const t = (key, params) => i18n.t(key, params);
    const byId = id => document.getElementById(id);

    const BY_KEY = 'ifcTable.compareBy';
    const PROPERTY = 'property';
    const MAX_LISTED_VALUES = 10;
    // a cell in Excel holds 32,767 characters
    const MAX_LISTED_GUIDS = 1000;

    /**
     * @param {object} table
     * @param {Function} table.make     creates an element
     * @param {(id: string) => string} table.label  name of a column
     * @param {() => string[]} table.ids            all columns, properties included
     * @param {(target: {file: object, by: string, value: string, id: string|null, unfilled: boolean}) => void} table.open
     *        shows the elements in the table
     */
    return function createCompareView({ make, label, ids, open }) {
        const view = { active: false, by: localStorage.getItem(BY_KEY), onlyDifferences: true, collapsed: new Set() };
        let grid = null;
        let toAdd = [];

        const files = () => window.ViewerState.loadedFiles;

        function rowsOf(result) {
            const rows = [];
            for (const kind of result.kinds) {
                const differences = kind.properties.filter(property => property.level);
                const properties = view.onlyDifferences ? differences : kind.properties;
                if (properties.length === 0) {
                    continue;
                }
                const collapsed = view.collapsed.has(kind.value);
                rows.push({ kind, differences: differences.length, collapsed });
                if (!collapsed) {
                    rows.push(...properties.map(property => ({ kind, property })));
                }
            }
            return rows;
        }

        function render() {
            const lists = files().map(file => file.data.filter(Columns.isElement));
            const offered = candidates(lists, ids());
            const chosen = offered.some(({ id }) => id === view.by) ? view.by : null;
            renderChoice(offered, chosen);
            byId('compareDifferences').checked = view.onlyDifferences;

            const result = chosen && compare(lists, chosen, ids().filter(id => Columns.property(id)));
            const rows = result ? rowsOf(result) : [];
            const differences = result ? result.kinds.flatMap(kind => kind.properties).filter(property => property.level).length : 0;
            byId('compareCount').textContent = result
                ? t('viewer.compare.count', { kinds: result.kinds.length, differences })
                : '';
            toAdd = result ? missing(result, !view.onlyDifferences) : [];
            byId('compareExportBtn').disabled = toAdd.length === 0;
            const message = byId('compareEmpty');
            message.hidden = rows.length > 0;
            message.textContent = offered.length === 0
                ? t('viewer.compare.nothingShared')
                : t(result ? 'viewer.compare.noDifferences' : 'viewer.compare.choose');
            renderAside(result);

            grid ??= new window.IfcTableGrid(byId('compareContainer'), {
                header, cell, row: kindRow,
                open: (row, column) => (row.property ? openCell(row, column) : toggle(row)),
                toggle: row => !row.property && toggle(row)
            });
            byId('compareContainer').hidden = rows.length === 0;
            grid.setData(rows, [
                { id: PROPERTY, width: innerWidth < 1024 ? 180 : 380, pinned: true },
                ...files().map((file, index) => ({ id: String(index), width: 190 }))
            ]);
        }

        function renderChoice(offered, chosen) {
            const groups = new Map();
            for (const { id, shared } of offered) {
                const psetName = Columns.property(id)?.psetName ?? '';
                const option = make('option', { value: id }, `${label(id)} (${t('viewer.compare.shared', { count: shared })})`);
                groups.set(psetName, [...(groups.get(psetName) ?? []), option]);
            }
            const select = byId('compareBy');
            select.replaceChildren(
                make('option', { value: '' }, t('viewer.compare.chooseOption')),
                ...[...groups].flatMap(([psetName, options]) => (psetName ? [make('optgroup', { label: psetName }, ...options)] : options))
            );
            select.value = chosen ?? '';
        }

        /** What could not be compared, so that nothing disappears silently. */
        function renderAside(result) {
            const aside = byId('compareAside');
            const chip = (text, target) => make('button', { type: 'button', className: 'table-chip', onclick: () => open(target) }, text);
            const single = (result?.alone ?? []).map(({ value, counts }) => {
                const index = counts.findIndex(count => count > 0);
                return chip(`${value}: ${files()[index].fileName} (${counts[index]})`,
                    { file: files()[index], by: view.by, value, id: null, unfilled: false });
            });
            const unnamed = (result?.unnamed ?? []).flatMap((count, index) => (count === 0 ? [] : [
                chip(`${files()[index].fileName} (${count})`, { file: files()[index], by: view.by, value: null, id: null, unfilled: false })
            ]));
            const part = (title, chips) => (chips.length > 0
                ? [make('div', { className: 'common-bar__part' }, make('strong', {}, `${title} (${chips.length})`), ...chips)] : []);
            const parts = [...part(t('viewer.compare.alone'), single), ...part(t('viewer.compare.unnamed'), unnamed)];
            aside.hidden = parts.length === 0;
            const summary = [[t('viewer.compare.alone'), single], [t('viewer.compare.unnamed'), unnamed]]
                .filter(([, chips]) => chips.length > 0).map(([title, chips]) => `${title} (${chips.length})`).join(' · ');
            aside.replaceChildren(make('summary', {}, summary), ...parts);
        }

        function header(column) {
            if (column.id === PROPERTY) {
                return make('div', { className: 'ifc-grid__headparts' }, make('strong', {}, t('viewer.compare.property')));
            }
            const file = files()[Number(column.id)];
            const dot = make('span', { className: 'ifc-grid__dot' });
            dot.style.background = file.color;
            return make('div', { className: 'ifc-grid__headparts', title: file.fileName },
                dot, make('strong', { className: 'ifc-grid__text' }, ` ${file.fileName}`));
        }

        function kindRow(row, node) {
            if (row.property) {
                return false;
            }
            node.classList.add('ifc-grid__group');
            const counts = row.kind.counts.filter(count => count > 0).join(' + ');
            node.append(make('div', { className: 'ifc-grid__grouplabel', role: 'gridcell' },
                make('button', {
                    type: 'button', tabIndex: -1, onclick: () => toggle(row),
                    'aria-expanded': String(!row.collapsed), 'aria-label': row.kind.value
                }, row.collapsed ? '▸' : '▾'),
                make('strong', {}, row.kind.value),
                make('span', {}, t('viewer.compare.kindInfo', { counts, differences: row.differences }))));
            return true;
        }

        function cell(row, column, node) {
            const { id, files: cells } = row.property;
            if (column.id === PROPERTY) {
                const { psetName, propName } = Columns.property(id);
                node.title = `${psetName} / ${propName}`;
                node.append(make('span', { className: 'compare-pset' }, `${psetName} / `), propName);
                return;
            }
            const { filled, total, values } = cells[Number(column.id)];
            if (total === 0) {
                node.classList.add('is-fixed');
                node.textContent = '–';
                node.title = t('viewer.compare.notInFile');
                return;
            }
            const used = [...values].sort((a, b) => b[1] - a[1]);
            const listed = used.slice(0, MAX_LISTED_VALUES).map(([value, count]) => `${value} (${count})`);
            if (used.length > MAX_LISTED_VALUES) {
                listed.push('…');
            }
            const share = filled === total ? 100 : Math.min(99, Math.max(filled > 0 ? 1 : 0, Math.round(100 * filled / total)));
            if (row.property.level && filled < total) {
                node.classList.add(filled === 0 ? 'is-missing' : 'is-partial');
            }
            node.title = [t('viewer.compare.cell', { filled, total }), ...listed].join('\n');
            node.append(make('button', {
                type: 'button', className: 'compare-cell', tabIndex: -1, onclick: () => openCell(row, column)
            }, make('strong', {}, `${share} %`), make('span', {}, ` ${filled}/${total}`)));
        }

        function openCell(row, column) {
            const cells = row.property.files[Number(column.id)];
            if (column.id === PROPERTY || cells.total === 0) {
                return;
            }
            open({
                file: files()[Number(column.id)], by: view.by, value: row.kind.value,
                id: row.property.id, unfilled: cells.filled < cells.total
            });
        }

        function toggle(row) {
            if (!view.collapsed.delete(row.kind.value)) {
                view.collapsed.add(row.kind.value);
            }
            render();
        }

        /** List for the authors of the files: what to add and where. */
        function exportMissing() {
            const guids = ({ items, total }) => {
                if (items.length === total) {
                    return t('viewer.compare.csv.all');
                }
                const listed = items.slice(0, MAX_LISTED_GUIDS).map(item => item.guid).join(' ');
                return items.length > MAX_LISTED_GUIDS ? `${listed} … +${items.length - MAX_LISTED_GUIDS}` : listed;
            };
            const rows = toAdd.map(row => {
                const { psetName, propName } = Columns.property(row.id);
                return [files()[row.file].fileName, row.value, psetName, propName, row.missing, row.total, row.examples.join(' | '), guids(row)];
            });
            const head = [
                t('viewer.csv.file'), label(view.by), t('viewer.compare.csv.pset'), t('viewer.compare.property'),
                t('viewer.compare.csv.missing'), t('viewer.compare.csv.total'), t('viewer.compare.csv.examples'), t('viewer.compare.csv.elements')
            ];
            window.IfcTableValues.downloadCsv([head, ...rows], 'ifc-doplnit.csv');
        }

        function show(active) {
            view.active = active && files().length > 1;
            document.body.classList.toggle('is-comparing', view.active);
            if (view.active) {
                render();
            }
        }

        byId('compareBtn').addEventListener('click', () => {
            show(true);
            byId('compareBy').focus();
        });
        byId('compareExportBtn').addEventListener('click', exportMissing);
        byId('compareCloseBtn').addEventListener('click', () => {
            show(false);
            byId('compareBtn').focus();
        });
        byId('compareBy').addEventListener('change', event => {
            view.by = event.target.value || null;
            view.collapsed.clear();
            if (view.by) {
                localStorage.setItem(BY_KEY, view.by);
            }
            render();
        });
        byId('compareDifferences').addEventListener('change', event => {
            view.onlyDifferences = event.target.checked;
            render();
        });

        return {
            /** Files or values changed. */
            update() {
                byId('compareBtn').hidden = files().length < 2;
                if (view.active) {
                    show(true);
                }
            },
            close: () => show(false)
        };
    };
})();
