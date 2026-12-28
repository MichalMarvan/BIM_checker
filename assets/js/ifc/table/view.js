/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * The IFC table on the page: joins the loaded files with columns, rows and the grid,
 * and draws the bar above them and the menus of columns.
 */
(function() {
    'use strict';

    const Columns = window.IfcTableColumns;
    const { NAME, FIXED } = Columns;
    const t = (key, params) => i18n.t(key, params);
    const byId = id => document.getElementById(id);

    const MAX_LISTED_VALUES = 300;
    const MIN_WIDTH = 60;

    const view = {
        layout: Columns.loadLayout(),
        filters: new Map(),
        sort: null,
        groupBy: null,
        collapsed: new Set(),
        kind: 'elements',
        onlyUnfilled: false,
        file: null,
        commonOpen: false,
        ids: [],
        arranged: [],
        folded: [],
        items: [],
        shown: [],
        info: new Map(),
        autoWidths: new Map(),
        lastToggled: null
    };
    let grid = null;
    let compareView = null;
    let editing = null;

    /** make('button', { className, onclick… }, ...children) */
    function make(tag, props = {}, ...children) {
        const node = document.createElement(tag);
        for (const [name, value] of Object.entries(props)) {
            if (name.startsWith('aria-') || name.startsWith('data-') || name === 'role') {
                node.setAttribute(name, value);
            } else {
                node[name] = value;
            }
        }
        node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
        return node;
    }

    const button = (text, onclick, props = {}) => make('button', { type: 'button', onclick, ...props }, text);

    // =======================
    // DATA
    // =======================

    const allProperties = () => {
        const { psetOrder, propertySetGroups } = window.ViewerState;
        return psetOrder.flatMap(psetName => (propertySetGroups[psetName] || []).map(propName => Columns.idOf(psetName, propName)));
    };

    function label(id) {
        const prop = Columns.property(id);
        if (prop) {
            return prop.propName;
        }
        return { __name__: t('viewer.table.name'), __entity__: t('viewer.table.type'), Layer: t('viewer.table.layer'), GUID: 'GUID', __file__: i18n.t('viewer.file') }[id];
    }

    /** Condition from the 3D viewer or from the spatial tree. */
    function within() {
        const { handoffFilter } = window.ViewerState;
        const spatial = window.selectedSpatialIds;
        const tests = [];
        if (view.file) {
            const key = window.viewerFileKey(view.file.fileName, view.file.fileId);
            tests.push(item => window.viewerFileKey(item.fileName, item.fileId) === key);
        }
        if (handoffFilter) {
            tests.push(item => window.matchesHandoffFilter(item, handoffFilter));
        }
        if (spatial?.size > 0) {
            tests.push(item => spatial.has(item.ifcId) && item.fileName === window.selectedSpatialFileName);
        }
        return tests.length > 0 ? item => tests.every(test => test(item)) : null;
    }

    function search() {
        const term = window.ViewerState.searchTerm || '';
        return term.startsWith('🌳') ? '' : term;
    }

    function allColumns() {
        const files = new Set(window.ViewerState.loadedFiles.map(file => window.viewerFileKey(file.fileName, file.fileId)));
        return [...FIXED.filter(id => id !== '__file__' || files.size > 1), ...view.ids];
    }

    /** Values that everybody has the same go above the table — unless the user works with the column. */
    function isFolded(id) {
        const { layout } = view;
        return view.info.get(id).common !== null && id !== NAME && id !== view.groupBy && id !== view.sort?.id && !view.filters.has(id)
            && !layout.kept.includes(id) && !layout.pinned.includes(id);
    }

    /** @param {string[]} [keep]  columns that stay in the table even when they became the same for all */
    function showColumns(rows, keep = []) {
        view.info = Columns.describe(view.items, view.arranged);
        const edited = new Set(editing.store.editedProperties().map(([psetName, propName]) => Columns.idOf(psetName, propName)));
        const folded = id => isFolded(id) && !edited.has(id) && !keep.includes(id);
        view.shown = view.arranged.filter(id => !folded(id));
        view.folded = view.arranged.filter(folded);
        const pinned = new Set(view.layout.pinned);
        grid ??= new window.IfcTableGrid(byId('tableContainer'), { header, cell, row: groupRow, open, toggle: toggleRow, active: activeChanged });
        grid.setData(rows, view.shown.map(id => ({ id, width: widthOf(id), pinned: pinned.has(id) })));
    }

    /** a filtered column is always visible, even when the layout hides it */
    const arrangeColumns = () => Columns.arrange(allColumns(), { ...view.layout, hidden: view.layout.hidden.filter(id => !view.filters.has(id)) });

    /** Filters, groups and sorting by columns that no longer exist are dropped. */
    function dropUnknown() {
        const known = new Set([...FIXED, ...view.ids]);
        const unknown = [...view.filters.keys()].filter(id => !known.has(id));
        unknown.forEach(id => view.filters.delete(id));
        const [sort, groupBy] = [view.sort, view.groupBy];
        view.sort = sort && known.has(sort.id) ? sort : null;
        view.groupBy = groupBy && known.has(groupBy) ? groupBy : null;
        return unknown.length > 0 || view.sort !== sort || view.groupBy !== groupBy;
    }

    function apply() {
        const state = window.ViewerState;
        const input = byId('searchInput');
        view.ids = allProperties();
        dropUnknown();
        const arranged = arrangeColumns();
        const options = {
            ...view,
            items: state.allData,
            // the 3D viewer may ask for anything, so its choice is not narrowed further
            kind: state.handoffFilter ? 'all' : view.kind,
            within: within(),
            shownIds: arranged
        };
        let result;
        try {
            result = window.IfcTableRows.build({ ...options, search: search() });
            input.classList.remove('is-wrong');
            input.title = '';
        } catch (error) {
            result = window.IfcTableRows.build(options);
            input.classList.add('is-wrong');
            input.title = `${i18n.t('viewer.invalidRegex')}: ${error.message}`;
        }
        view.items = result.items;
        state.filteredData = result.items;
        view.arranged = arranged;
        window.currentColumns = arranged.map(Columns.property).filter(Boolean);
        showColumns(result.rows);
        byId('tableEmpty').hidden = result.items.length > 0;
        renderBar();
        renderCommon();
        window.updateSelectedCount();
        compareView?.update();
    }

    function saveLayout(change) {
        Object.assign(view.layout, change);
        Columns.saveLayout(view.layout);
        apply();
    }

    /** Elements without a name are told apart by their type and the start of the GUID. */
    const nameOf = item => (item.name && item.name !== '-' ? item.name : `${item.entity.replace(/^IFC/, '')} · ${String(item.guid).slice(0, 8)}`);

    /** Enough for the name and for the values of the first elements. */
    function widthOf(id) {
        if (view.layout.widths[id]) {
            return view.layout.widths[id];
        }
        if (!view.autoWidths.has(id)) {
            const isName = id === NAME;
            const read = isName ? nameOf : Columns.reader(id);
            const longest = Math.max(0, ...view.items.slice(0, 300).map(item => read(item).length));
            const forName = innerWidth < 1024 ? [150, 180] : [230, 380];
            const [least, most] = isName ? forName : [96, 260];
            const width = Math.round(Math.min(most, Math.max(least, label(id).length * 7.4 + 58, longest * (isName ? 8.6 : 7.2) + (isName ? 90 : 24))));
            if (view.items.length === 0) {
                return width;
            }
            view.autoWidths.set(id, width);
        }
        return view.autoWidths.get(id);
    }

    // =======================
    // CELLS
    // =======================

    const isSelected = item => window.ViewerState.selectedEntities.has(window.viewerEntityKey(item));

    function filledShare(id) {
        const { filled, total } = view.info.get(id) ?? { filled: 0, total: 0 };
        return total === 0 ? 0 : Math.floor(100 * filled / total);
    }

    /** Whole percents, but a few filled elements never look like none. */
    const shareText = id => (filledShare(id) === 0 && view.info.get(id)?.filled > 0 ? '< 1 %' : `${filledShare(id)} %`);

    function header(column, cell) {
        const { id } = column;
        const prop = Columns.property(id);
        const direction = view.sort?.id === id ? view.sort.direction : null;
        cell.setAttribute('aria-sort', direction ? `${direction}ending` : 'none');
        cell.draggable = true;
        cell.ondragstart = event => event.dataTransfer.setData('text/x-ifc-column', id);
        cell.ondragover = event => event.preventDefault();
        cell.ondrop = event => {
            event.preventDefault();
            moveBefore(event.dataTransfer.getData('text/x-ifc-column'), id);
        };

        const title = make('span', { className: 'ifc-grid__title' }, label(id));
        const pset = make('span', { className: 'ifc-grid__pset' }, prop?.psetName);
        const share = filledShare(id);
        const names = make('button', {
            type: 'button',
            className: 'ifc-grid__sort',
            title: prop ? `${prop.psetName} / ${prop.propName}\n${t('viewer.table.filledShare', { share: shareText(id) })}` : label(id),
            tabIndex: -1,
            onclick: () => {
                view.sort = { id, direction: direction === 'asc' ? 'desc' : 'asc' };
                apply();
            }
        }, make('span', { className: 'ifc-grid__top' }, pset, prop && make('span', { className: 'ifc-grid__share' }, shareText(id))),
        make('span', { className: 'ifc-grid__bottom' }, title, direction && ` ${direction === 'asc' ? '▲' : '▼'}`));

        const menu = button('▾', event => openColumnMenu(event.currentTarget, id), {
            className: `ifc-grid__menu${view.filters.has(id) ? ' is-on' : ''}`,
            'aria-label': `${t('viewer.table.columnMenu')}: ${label(id)}`,
            'data-column-menu': id
        });
        const edge = make('span', { className: 'ifc-grid__edge', onmousedown: event => resize(event, column) });
        const parts = make('div', { className: 'ifc-grid__headparts' }, names, menu, edge);
        if (prop) {
            const bar = make('span', { className: 'ifc-grid__bar' });
            bar.style.width = `${share}%`;
            parts.append(bar);
        }
        if (id === NAME) {
            parts.prepend(checkbox(view.items, t('viewer.table.selectShown')));
        }
        return parts;
    }

    /** Checkbox of several elements: a group or everything shown. */
    function checkbox(items, title) {
        const chosen = items.filter(isSelected).length;
        return make('input', {
            type: 'checkbox',
            title,
            'aria-label': title,
            checked: chosen > 0 && chosen === items.length,
            indeterminate: chosen > 0 && chosen < items.length,
            onchange: () => select(items, chosen < items.length)
        });
    }

    function cell(row, column, node) {
        const { item } = row;
        if (column.id === NAME) {
            nameCell(item, node);
            return;
        }
        const value = Columns.reader(column.id)(item);
        const prop = Columns.property(column.id);
        node.textContent = value;
        node.title = value;
        if (prop) {
            node.classList.toggle('is-unfilled', !Columns.isFilled(value));
            const edit = editing.store.editOf(item, prop.psetName, prop.propName);
            const problem = edit && editing.problem(item, prop.psetName, prop.propName);
            node.classList.toggle('modified-cell', Boolean(edit) && edit.value !== null && edit.value !== undefined);
            node.classList.toggle('is-deleted', edit?.value === null);
            node.classList.toggle('has-problem', Boolean(problem));
            if (problem || edit?.value === null) {
                node.title = problem ? `${value}\n${problem}` : t('viewer.edit.deletedCell');
            }
        } else {
            node.classList.add('is-fixed');
        }
        if (isSelected(item)) {
            node.classList.add('is-selected');
        }
    }

    function nameCell(item, node) {
        const state = window.ViewerState;
        const name = nameOf(item);
        node.classList.add('ifc-grid__name');
        node.classList.toggle('is-selected', isSelected(item));
        node.classList.toggle('handoff-highlight', Boolean(state.handoffRowKeys?.has(window.viewerEntityKey(item))));
        const file = state.loadedFiles.length > 1 && state.loadedFiles.find(entry => String(entry.fileId) === String(item.fileId));
        const dot = file && make('span', { className: 'ifc-grid__dot', title: file.fileName });
        if (dot) {
            dot.style.background = file.color;
        }
        node.append(
            make('input', {
                type: 'checkbox',
                checked: isSelected(item),
                tabIndex: -1,
                'aria-label': name,
                onclick: event => {
                    if (event.shiftKey && view.lastToggled) {
                        selectRange(view.lastToggled, item, event.target.checked);
                    } else {
                        select([item], event.target.checked);
                    }
                    view.lastToggled = item;
                }
            }),
            ...[dot, make('span', { className: 'ifc-grid__text', title: name }, name)].filter(Boolean),
            button('3D', event => window.sendRowToViewer(item, event.currentTarget), {
                className: 'view3d-btn', title: i18n.t('viewer.show3dRow'), tabIndex: -1
            })
        );
    }

    function groupRow(row, node) {
        if (!row.group) {
            return false;
        }
        node.classList.add('ifc-grid__group');
        node.append(make('div', { className: 'ifc-grid__grouplabel', role: 'gridcell' },
            button(row.collapsed ? '▸' : '▾', () => toggleGroup(row), {
                'aria-expanded': String(!row.collapsed), 'aria-label': row.label || t('viewer.table.unfilled'), tabIndex: -1
            }),
            checkbox(row.items, t('viewer.table.selectGroup')),
            make('strong', {}, row.label || t('viewer.table.unfilled')),
            make('span', {}, String(row.items.length))));
        return true;
    }

    function toggleGroup(row) {
        if (!view.collapsed.delete(row.label)) {
            view.collapsed.add(row.label);
        }
        apply();
    }

    /** Double click, Enter or typing on the active cell. */
    function open(row, column, node, key) {
        if (row.group) {
            toggleGroup(row);
            return;
        }
        const prop = Columns.property(column.id);
        if (!node || !prop) {
            return;
        }
        const input = window.IfcCellEditor(node, `${prop.psetName} / ${prop.propName}`, {
            save: value => editing.setCell(row.item, prop.psetName, prop.propName, value),
            close: () => byId('tableContainer').focus()
        });
        if (input && key) {
            input.value = key;
        }
    }

    // =======================
    // SELECTION
    // =======================

    function select(items, on) {
        const { selectedEntities } = window.ViewerState;
        for (const item of items) {
            const key = window.viewerEntityKey(item);
            if (on) {
                selectedEntities.add(key);
            } else {
                selectedEntities.delete(key);
            }
        }
        redraw();
    }

    function selectRange(from, to, on) {
        const shown = grid.rows.filter(row => !row.group).map(row => row.item);
        const ends = [shown.indexOf(from), shown.indexOf(to)].sort((a, b) => a - b);
        select(ends[0] === -1 ? [to] : shown.slice(ends[0], ends[1] + 1), on);
    }

    function toggleRow(row) {
        const items = row.group ? row.items : [row.item];
        select(items, !items.every(isSelected));
    }

    function redraw() {
        grid.refresh();
        window.updateSelectedCount();
    }

    /** Elements for the panel: the ticked ones, otherwise the one under the cursor. */
    function chosen() {
        const { selectedEntities, allData } = window.ViewerState;
        if (selectedEntities.size > 0) {
            return allData.filter(isSelected);
        }
        const item = grid?.rows[grid.active.row]?.item;
        return item ? [item] : [];
    }

    function activeChanged() {
        if (window.ViewerState.selectedEntities.size === 0) {
            window.updateSelectedCount();
        }
    }

    /** Elements were edited: rows stay where they are, columns change only when a property came or went. */
    function valuesChanged(items, structure) {
        if (structure) {
            window.collectPropertySets();
            view.ids = allProperties();
            if (dropUnknown()) {
                apply();
                return;
            }
            view.arranged = arrangeColumns();
            window.currentColumns = view.arranged.map(Columns.property).filter(Boolean);
            renderBar();
        }
        showColumns(grid.rows, view.shown);
        renderCommon();
        compareView?.update();
    }

    /** Columns of a renamed property (or of a whole set) keep their place, width and visibility. */
    function columnsRenamed(psetName, propName, newName) {
        const { layout } = view;
        window.nameAfter(psetName, propName, newName);
        for (const id of view.ids) {
            const prop = Columns.property(id);
            if (prop.psetName !== psetName || propName !== null && prop.propName !== propName) {
                continue;
            }
            const newId = propName === null ? Columns.idOf(newName, prop.propName) : Columns.idOf(psetName, newName);
            for (const list of [layout.order, layout.hidden, layout.pinned, layout.kept]) {
                if (list.includes(id) && !list.includes(newId)) {
                    list.splice(list.indexOf(id) + 1, 0, newId);
                }
            }
            if (layout.widths[id]) {
                layout.widths[newId] ??= layout.widths[id];
            }
        }
        Columns.saveLayout(layout);
    }

    function reveal(psetName, propName) {
        const column = view.shown.indexOf(Columns.idOf(psetName, propName));
        if (column !== -1) {
            grid.setActive(grid.active.row, column);
        }
    }

    // =======================
    // BAR ABOVE THE TABLE
    // =======================

    function filterText(id, filter) {
        const parts = [];
        if (filter.unfilled) {
            parts.push(t('viewer.table.unfilled'));
        }
        if (filter.values) {
            const [first = '—', ...others] = [...filter.values].map(value => value || t('viewer.table.empty'));
            parts.push(others.length > 0 ? `${first} +${others.length}` : first);
        }
        if (filter.min !== undefined || filter.max !== undefined) {
            parts.push(`${filter.min ?? '…'} – ${filter.max ?? '…'}`);
        }
        return `${label(id)}: ${parts.join(', ')}`;
    }

    function renderBar() {
        const state = window.ViewerState;
        const chip = (text, remove) => make('span', { className: 'table-chip' }, text,
            button('×', remove, { 'aria-label': `${t('viewer.table.removeFilter')}: ${text}` }));
        const chips = [...view.filters].map(([id, filter]) => chip(filterText(id, filter), () => {
            view.filters.delete(id);
            apply();
        }));
        if (view.file) {
            chips.unshift(chip(`${label('__file__')}: ${view.file.fileName}`, () => {
                view.file = null;
                apply();
            }));
        }
        if (state.handoffFilter) {
            chips.unshift(chip(t('viewer.table.from3d'), () => {
                state.handoffFilter = null;
                state.handoffRowKeys = new Set();
                apply();
            }));
        }
        byId('tableCount').textContent = t('viewer.table.count', { shown: view.items.length, all: state.allData.length });
        byId('filterChips').replaceChildren(...chips);
        byId('kindSelect').value = view.kind;
        byId('onlyUnfilled').checked = view.onlyUnfilled;
        byId('clearFiltersBtn').hidden = chips.length === 0 && !view.onlyUnfilled && !view.sort && !state.searchTerm && !window.selectedSpatialIds;

        const groupSelect = byId('groupSelect');
        const option = id => make('option', { value: id }, label(id));
        const psets = new Map();
        for (const id of view.ids) {
            const { psetName } = Columns.property(id);
            psets.set(psetName, [...(psets.get(psetName) ?? []), option(id)]);
        }
        groupSelect.replaceChildren(
            make('option', { value: '' }, t('viewer.table.noGroups')),
            ...allColumns().filter(id => FIXED.includes(id) && id !== NAME && id !== 'GUID').map(option),
            ...[...psets].map(([psetName, options]) => make('optgroup', { label: psetName }, ...options))
        );
        groupSelect.value = view.groupBy ?? '';
    }

    function renderCommon() {
        const bar = byId('commonBar');
        const chip = id => {
            const value = view.info.get(id).common ?? '';
            const prop = Columns.property(id);
            return button(value && Columns.isFilled(value) ? `${label(id)}: ${value}` : label(id),
                () => saveLayout({ kept: [...view.layout.kept, id] }),
                { className: 'table-chip', title: `${prop ? `${prop.psetName} / ` : ''}${label(id)}: ${value || t('viewer.table.empty')}\n${t('viewer.table.showColumn')}` });
        };
        const filled = view.folded.filter(id => Columns.isFilled(view.info.get(id).common));
        const unfilled = view.folded.filter(id => !filled.includes(id));
        const part = (title, ids) => ids.length > 0 && make('div', { className: 'common-bar__part' },
            make('strong', {}, `${title} (${ids.length})`), ...ids.map(chip));
        bar.hidden = view.folded.length === 0;
        bar.classList.toggle('is-open', view.commonOpen);
        bar.replaceChildren(
            button(view.commonOpen ? '▾' : '▸', () => {
                view.commonOpen = !view.commonOpen;
                renderCommon();
            }, { className: 'common-bar__toggle', 'aria-expanded': String(view.commonOpen), 'aria-label': t('viewer.table.common') }),
            make('div', { className: 'common-bar__parts' },
                ...[part(t('viewer.table.common'), filled), part(t('viewer.table.unfilledEverywhere'), unfilled)].filter(Boolean))
        );
    }

    // =======================
    // MENUS
    // =======================

    let closePopup = () => {};

    function popup(anchor, title, ...content) {
        closePopup();
        const box = make('div', { className: 'table-popup', role: 'dialog', 'aria-label': title }, ...content);
        document.body.append(box);
        const place = anchor.getBoundingClientRect();
        box.style.left = `${Math.max(8, Math.min(place.left, innerWidth - box.offsetWidth - 8))}px`;
        box.style.top = `${place.bottom + 4}px`;
        box.style.maxHeight = `${Math.max(200, innerHeight - place.bottom - 16)}px`;
        const outside = event => {
            if (!box.contains(event.target)) {
                closePopup();
            }
        };
        const escape = event => {
            if (event.key === 'Escape') {
                closePopup();
                byId('tableContainer').focus();
            }
        };
        document.addEventListener('mousedown', outside);
        document.addEventListener('keydown', escape);
        closePopup = () => {
            box.remove();
            document.removeEventListener('mousedown', outside);
            document.removeEventListener('keydown', escape);
            closePopup = () => {};
        };
        box.querySelector('input, button')?.focus();
        return { close: () => closePopup() };
    }

    /** Changes the filter of a column; an empty one is removed. */
    function setFilter(id, change) {
        const filter = { ...view.filters.get(id), ...change };
        if (filter.unfilled || filter.values || filter.min !== undefined || filter.max !== undefined) {
            view.filters.set(id, filter);
        } else {
            view.filters.delete(id);
        }
        apply();
    }

    function openColumnMenu(anchor, id) {
        const { layout } = view;
        const isPinned = layout.pinned.includes(id);
        const act = (text, action) => button(text, () => {
            closePopup();
            action();
        });
        const sort = direction => () => {
            view.sort = direction && { id, direction };
            apply();
        };
        const shift = by => () => {
            const at = view.shown.indexOf(id);
            const other = view.shown[by < 0 ? at - 1 : at + 2];
            if (by < 0 ? other : at + 1 < view.shown.length) {
                moveBefore(id, other ?? null);
            }
        };
        popup(anchor, label(id),
            make('div', { className: 'table-popup__actions' },
                act(`▲ ${t('viewer.table.sortUp')}`, sort('asc')),
                act(`▼ ${t('viewer.table.sortDown')}`, sort('desc')),
                view.sort?.id === id && act(t('viewer.table.sortNone'), sort(null)),
                id !== NAME && id !== 'GUID' && act(view.groupBy === id ? t('viewer.table.noGroups') : t('viewer.table.group'), () => setGroup(view.groupBy === id ? null : id)),
                act(isPinned ? t('viewer.table.unpin') : t('viewer.table.pin'), () => saveLayout({
                    pinned: isPinned ? layout.pinned.filter(other => other !== id) : [...layout.pinned, id]
                })),
                act(`← ${t('viewer.table.moveLeft')}`, shift(-1)),
                act(`→ ${t('viewer.table.moveRight')}`, shift(1)),
                id !== NAME && act(t('viewer.table.hide'), () => saveLayout({
                    hidden: [...layout.hidden, id], kept: layout.kept.filter(other => other !== id)
                }))),
            ...filterControls(id));
    }

    function filterControls(id) {
        const current = view.filters.get(id) ?? {};
        const read = Columns.reader(id);
        // values that remain with the other filters
        const others = new Map([...view.filters].filter(([other]) => other !== id));
        const { items } = window.IfcTableRows.build({
            ...view, filters: others, sort: null, groupBy: null, within: within(), items: window.ViewerState.allData,
            kind: window.ViewerState.handoffFilter ? 'all' : view.kind, shownIds: view.shown,
            search: byId('searchInput').classList.contains('is-wrong') ? '' : search()
        });
        const counts = new Map();
        for (const item of items) {
            const value = read(item);
            counts.set(value, (counts.get(value) ?? 0) + 1);
        }
        const values = [...counts].sort(([a], [b]) => window.IfcTableValues.compare(a, b));
        const filledValues = values.filter(([value]) => Columns.isFilled(value));
        const numeric = filledValues.length > 1 && filledValues.every(([value]) => window.IfcTableValues.toNumber(value) !== null);

        const list = make('div', { className: 'table-popup__values' });
        const chosen = new Set(current.values ?? []);
        const drawList = text => {
            const matching = values.filter(([value]) => value.toLowerCase().includes(text.toLowerCase()));
            list.replaceChildren(
                ...matching.slice(0, MAX_LISTED_VALUES).map(([value, count]) => make('label', {},
                    make('input', {
                        type: 'checkbox',
                        checked: chosen.has(value),
                        onchange: event => {
                            if (event.target.checked) {
                                chosen.add(value);
                            } else {
                                chosen.delete(value);
                            }
                            setFilter(id, { values: chosen.size > 0 ? new Set(chosen) : undefined });
                        }
                    }),
                    make('span', { className: Columns.isFilled(value) ? '' : 'is-unfilled' }, value || t('viewer.table.empty')),
                    make('small', {}, String(count)))),
                ...(matching.length > MAX_LISTED_VALUES ? [make('small', {}, t('viewer.table.moreValues', { count: matching.length - MAX_LISTED_VALUES }))] : [])
            );
        };
        drawList('');

        const limit = (name, text) => make('input', {
            type: 'number', step: 'any', placeholder: text, 'aria-label': text, value: current[name] ?? '',
            onchange: event => setFilter(id, { [name]: event.target.value === '' ? undefined : Number(event.target.value) })
        });
        return [
            make('hr'),
            make('label', {}, make('input', {
                type: 'checkbox', checked: Boolean(current.unfilled), onchange: event => setFilter(id, { unfilled: event.target.checked })
            }), t('viewer.table.onlyUnfilledHere')),
            numeric && make('div', { className: 'table-popup__range' }, limit('min', t('viewer.table.from')), limit('max', t('viewer.table.to'))),
            make('input', { type: 'search', placeholder: t('viewer.table.findValue'), 'aria-label': t('viewer.table.findValue'), oninput: event => drawList(event.target.value) }),
            list
        ];
    }

    function openColumnsMenu(anchor) {
        const { layout } = view;
        const list = make('div', { className: 'table-popup__values' });
        const show = (ids, on) => {
            const changed = new Set(ids);
            layout.hidden = layout.hidden.filter(id => !changed.has(id));
            layout.kept = layout.kept.filter(id => !changed.has(id));
            if (!on) {
                layout.hidden.push(...ids);
            }
            saveLayout({});
            drawList();
        };
        const box = (ids, text, className) => {
            const hidden = ids.filter(id => layout.hidden.includes(id)).length;
            return make('label', { className }, make('input', {
                type: 'checkbox', checked: hidden === 0, indeterminate: hidden > 0 && hidden < ids.length,
                onchange: event => show(ids, event.target.checked)
            }), make('span', {}, text), Columns.property(ids[0]) && ids.length === 1 && view.info.has(ids[0]) && make('small', {}, shareText(ids[0])));
        };
        const find = make('input', { type: 'search', placeholder: t('viewer.table.findColumn'), 'aria-label': t('viewer.table.findColumn'), oninput: () => drawList() });
        function drawList() {
            const text = find.value.toLowerCase();
            const psets = new Map([['', allColumns().filter(id => FIXED.includes(id) && id !== NAME)]]);
            for (const id of view.ids) {
                const { psetName } = Columns.property(id);
                psets.set(psetName, [...(psets.get(psetName) ?? []), id]);
            }
            list.replaceChildren(...[...psets].flatMap(([psetName, ids]) => {
                const found = ids.filter(id => `${psetName} ${label(id)}`.toLowerCase().includes(text));
                return found.length === 0 ? [] : [
                    ...(psetName ? [box(found, psetName, 'is-pset')] : []),
                    ...found.map(id => box([id], label(id), 'is-property'))
                ];
            }));
        }
        drawList();

        const saved = Columns.loadNamed();
        const reopen = () => openColumnsMenu(anchor);
        const layouts = make('select', {
            'aria-label': t('viewer.table.layouts'),
            onchange: event => {
                if (event.target.value) {
                    view.layout = { ...Columns.emptyLayout(), ...structuredClone(saved[event.target.value]) };
                    saveLayout({});
                    reopen();
                }
            }
        }, make('option', { value: '' }, t('viewer.table.layouts')), ...Object.keys(saved).map(name => make('option', { value: name }, name)));
        const layoutName = make('input', { type: 'text', placeholder: t('viewer.table.layoutName'), 'aria-label': t('viewer.table.layoutName') });

        popup(anchor, i18n.t('viewer.columnManager'),
            make('div', { className: 'table-popup__actions' },
                button(i18n.t('viewer.selectAllColumns'), () => show(allColumns(), true)),
                button(i18n.t('viewer.deselectAllColumns'), () => show(allColumns().filter(id => id !== NAME), false)),
                button(t('viewer.table.resetLayout'), () => {
                    view.layout = Columns.emptyLayout();
                    saveLayout({});
                    reopen();
                })),
            find, list, make('hr'), layouts,
            make('div', { className: 'table-popup__range' }, layoutName, button(t('viewer.table.saveLayout'), () => {
                const name = layoutName.value.trim();
                if (name) {
                    Columns.saveNamed({ ...saved, [name]: view.layout });
                    reopen();
                }
            })),
            make('label', { className: 'table-popup__field' }, t('viewer.table.placeholders'), make('input', {
                type: 'text', value: Columns.placeholders().join(', '),
                onchange: event => {
                    Columns.savePlaceholders(event.target.value.split(',').map(word => word.trim()).filter(Boolean));
                    apply();
                }
            })));
    }

    // =======================
    // ORDER AND WIDTH OF COLUMNS
    // =======================

    /** @param {string|null} target  null = to the end */
    function moveBefore(id, target) {
        if (!id || id === target) {
            return;
        }
        const order = Columns.arrange(allColumns(), { ...view.layout, hidden: [] }).filter(other => other !== id);
        order.splice(target === null ? order.length : order.indexOf(target), 0, id);
        saveLayout({ order });
    }

    function resize(event, column) {
        event.preventDefault();
        event.stopPropagation();
        const start = event.clientX - column.width;
        let width = column.width;
        const move = moved => {
            width = Math.max(MIN_WIDTH, moved.clientX - start);
            event.target.parentElement.parentElement.style.width = `${width}px`;
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', () => {
            document.removeEventListener('mousemove', move);
            saveLayout({ widths: { ...view.layout.widths, [column.id]: width } });
        }, { once: true });
    }

    function setGroupSilently(id) {
        view.groupBy = id;
        view.collapsed.clear();
    }

    function setGroup(id) {
        setGroupSilently(id);
        apply();
    }

    // =======================
    // PAGE
    // =======================

    /** Everything is shown again; the caller draws the table. */
    function resetFilters() {
        const state = window.ViewerState;
        compareView?.close();
        view.file = null;
        view.filters.clear();
        view.onlyUnfilled = false;
        view.sort = null;
        state.searchTerm = '';
        state.handoffFilter = null;
        state.handoffRowKeys = new Set();
        window.selectedSpatialIds = null;
        window.selectedSpatialFileName = null;
        const input = byId('searchInput');
        input.value = '';
        input.classList.remove('spatial-filter-active');
        document.querySelectorAll('.tree-node-header.active').forEach(node => node.classList.remove('active'));
    }

    /** From the comparison of files to the elements it speaks about. */
    function openElements({ file, by, value, id, unfilled }) {
        resetFilters();
        setGroupSilently(null);
        view.file = file;
        view.filters.set(by, value === null ? { unfilled: true } : { values: new Set([value]) });
        if (id && unfilled) {
            view.filters.set(id, { unfilled: true });
        }
        apply();
        grid.setActive(0, Math.max(0, view.shown.indexOf(id ?? by)));
        byId('tableContainer').focus();
    }

    function start() {
        editing = window.IfcTableEditing({ make, popup, chosen, reveal, renamed: columnsRenamed, changed: valuesChanged });
        compareView = window.IfcTableCompareView({ make, label, ids: () => allColumns().filter(id => id !== 'GUID' && id !== '__file__'), open: openElements });
        byId('kindSelect').addEventListener('change', event => {
            view.kind = event.target.value;
            apply();
        });
        byId('groupSelect').addEventListener('change', event => setGroup(event.target.value || null));
        byId('onlyUnfilled').addEventListener('change', event => {
            view.onlyUnfilled = event.target.checked;
            apply();
        });
        byId('columnManagerBtn').addEventListener('click', event => openColumnsMenu(event.currentTarget));
        byId('clearFiltersBtn').addEventListener('click', () => {
            resetFilters();
            apply();
        });
        byId('deselectAllBtn').addEventListener('click', () => {
            window.ViewerState.selectedEntities.clear();
            redraw();
        });
    }

    if (byId('kindSelect')) {
        start();
    }

    Object.assign(window, {
        buildTable: apply,
        renderTable: apply,
        applyFiltersAndRender: apply,
        updateSelectedCount: () => editing?.refresh(),
        tableEditing: () => editing,
        resetTableFilters: resetFilters
    });
})();
