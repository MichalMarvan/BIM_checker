/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * Editing on the page of the IFC table: joins the store of edits with the panel, the steps
 * back and forth, the overview of changes, saving, and the work kept in the browser.
 */
window.IfcTableEditing = (function() {
    'use strict';

    const t = (key, params) => i18n.t(key, params);
    const byId = id => document.getElementById(id);
    const VALUE_KINDS = Symbol.for('ifcValueKinds');
    const PANEL_KEY = 'ifcTable.panel';
    const DRAFT_DELAY = 600;
    const MAX_LINES = 300;

    /**
     * @param {object} table
     * @param {Function} table.make
     * @param {Function} table.popup
     * @param {() => object[]} table.chosen   elements the panel works with
     * @param {(psetName: string, propName: string) => void} table.reveal  shows a column
     * @param {(psetName: string, propName: string|null, newName: string) => void} table.renamed  before names change, null = the set
     * @param {(items: object[], structure: boolean) => void} table.changed  the data were edited
     */
    return function createEditing({ make, popup, chosen, reveal, renamed, changed }) {
        const state = window.ViewerState;
        const fileKey = file => window.viewerFileKey(file.fileName, file.fileId);
        const store = new window.IfcEditStore(fileKey);
        state.edits = store;
        state.modifications = store.changes;
        let results = [];

        // =======================
        // EDITS
        // =======================

        function report({ changed: count, refused }, text) {
            byId('editStatus').textContent = [
                count > 0 ? t(text, { count }) : t('viewer.edit.nothingChanged'),
                refused > 0 && t('viewer.edit.refused', { count: refused })
            ].filter(Boolean).join(' ');
        }

        const valueOf = (item, psetName, propName) => item.propertySets[psetName]?.[propName];

        const actions = {
            setValue(items, psetName, propName, value, onlyMissing) {
                const when = onlyMissing ? item => !window.IfcTableColumns.isFilled(valueOf(item, psetName, propName)) : undefined;
                report(store.setValue(items, psetName, propName, value, when), 'viewer.edit.changed');
                panel.show(chosen());
            },
            addProperty(items, psetName, propName, value) {
                const fresh = items.filter(item => valueOf(item, psetName, propName) === undefined);
                report(store.setValue(fresh, psetName, propName, value), 'viewer.edit.added');
                if (fresh.length < items.length) {
                    byId('editStatus').textContent += ` ${t('viewer.edit.alreadyThere', { count: items.length - fresh.length })}`;
                }
                panel.show(chosen());
                reveal(psetName, propName);
            },
            rename(items, psetName, propName, newName) {
                renamed(psetName, propName, newName);
                report(propName === null ? store.renamePset(items, psetName, newName) : store.renameProperty(items, psetName, propName, newName), 'viewer.edit.renamed');
            },
            remove(items, psetName, propName) {
                report(propName === null ? store.deletePset(items, psetName) : store.deleteProperty(items, psetName, propName), 'viewer.edit.deleted');
            }
        };

        /** @returns {'retype'|'refused'|null} what saving will do with the edited value */
        function misfit(item, psetName, propName) {
            const edit = store.editOf(item, psetName, propName);
            return edit?.value ? window.IfcExport.misfit(store.originalOf(item)[edit.psetName]?.[VALUE_KINDS]?.[edit.propName], edit.value) : null;
        }

        const misfitText = result => (result ? t(result === 'refused' ? 'viewer.edit.refusedValue' : 'viewer.edit.retype') : null);

        const panel = new window.IfcPropertyPanel(byId('propertyPanelBody'), {
            make, popup, actions,
            problem(items, psetName, propName) {
                const found = new Set(items.map(item => misfit(item, psetName, propName)));
                return misfitText(found.has('refused') ? 'refused' : found.has('retype') ? 'retype' : null);
            },
            names: () => state.psetOrder.map(psetName => [psetName, state.propertySetGroups[psetName] ?? []])
        });

        store.onChange((items, structure) => {
            results = [];
            changed(items, structure);
            refresh();
            keepDrafts();
        });

        // =======================
        // BAR
        // =======================

        /** Buttons, the panel and an open overview after anything changed. */
        function refresh() {
            const items = chosen();
            const count = state.selectedEntities.size;
            byId('selectedCount').textContent = count > 0 ? count : items.length;
            byId('deselectAllBtn').hidden = count === 0;
            byId('view3dSelectionBtn').disabled = count === 0;
            byId('panelCount').textContent = count > 0 ? `(${count})` : '';
            byId('undoBtn').disabled = !store.canUndo;
            byId('redoBtn').disabled = !store.canRedo;
            const edited = Object.keys(store.changes).length;
            byId('editCount').textContent = edited > 0 ? `(${edited})` : '';
            byId('changesBtn').disabled = edited === 0;
            byId('exportIfcBtn').disabled = edited === 0;
            if (isPanelOpen()) {
                panel.show(items);
            }
            if (byId('changesModal').classList.contains('active')) {
                drawChanges();
            }
        }

        const isPanelOpen = () => !byId('propertyPanel').hidden;

        function openPanel(open) {
            byId('propertyPanel').hidden = !open;
            byId('panelBtn').setAttribute('aria-expanded', String(open));
            refresh();
        }

        function onKey(event) {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || !/^[zy]$/i.test(event.key) || document.querySelector('.modal-overlay.active')) {
                return;
            }
            const { target } = event;
            // text being typed has its own steps back
            if (/^(INPUT|TEXTAREA)$/.test(target.tagName) && !/^(checkbox|radio)$/.test(target.type) && target.value !== target.defaultValue) {
                return;
            }
            event.preventDefault();
            if (event.key.toLowerCase() === 'y' || event.shiftKey) {
                store.redo();
            } else {
                store.undo();
            }
        }

        // =======================
        // OVERVIEW OF CHANGES
        // =======================

        function lineText({ kind, psetName, propName, before, after }) {
            const value = text => (text === '' || text === null ? t('viewer.table.empty') : text);
            const name = make('strong', {}, propName === null ? psetName : `${psetName} / ${propName}`);
            const change = {
                edit: () => [value(before), after],
                add: () => [null, after],
                delete: () => [value(before), null],
                renameProperty: () => [before, after],
                renamePset: () => [before, after]
            }[kind]();
            return make('div', { className: 'changes__text' }, name,
                make('span', {}, make('em', {}, t(`viewer.edit.kind.${kind}`)), ' ',
                    change[0] !== null && make('del', {}, change[0]), change[0] !== null && change[1] !== null && ' → ', change[1] !== null && make('ins', {}, value(change[1]))));
        }

        function lineProblem({ kind, psetName, propName, after, items }) {
            return kind === 'edit' && after
                ? misfitText(items.map(item => window.IfcExport.misfit(store.originalOf(item)[psetName]?.[VALUE_KINDS]?.[propName], after)).find(Boolean) ?? null)
                : null;
        }

        /** What saving did with each file. */
        function drawResults() {
            const reasons = list => {
                const counts = new Map();
                for (const text of list) {
                    counts.set(text, (counts.get(text) ?? 0) + 1);
                }
                return [...counts].slice(0, 20).map(([text, count]) => make('li', {}, `${text} (${count}×)`));
            };
            return results.map(({ file, name, cancelled, error, skipped, retyped }) => make('div', { className: `changes__result${error || skipped.length > 0 ? ' has-problem' : ''}` },
                make('strong', {}, file.fileName),
                make('span', {}, error ? `${t('viewer.exportError')} ${error}` : cancelled ? t('viewer.edit.notSaved') : `${t('viewer.fileSavedAs')} ${name}`),
                skipped.length > 0 && make('ul', {}, make('li', {}, t('viewer.edit.skipped')), ...reasons(skipped.map(({ pset, property, reason }) =>
                    `${[pset, property].filter(Boolean).join(' / ')}: ${t(`viewer.edit.reason.${reason}`)}`))),
                retyped.length > 0 && make('ul', {}, make('li', {}, t('viewer.edit.retyped')), ...reasons(retyped.map(({ pset, property, from, to }) => `${pset} / ${property}: ${from} → ${to}`)))));
        }

        function drawChanges() {
            const lines = store.list();
            const byFile = new Map();
            for (const line of lines) {
                const key = fileKey(line.items[0]);
                byFile.set(key, [...(byFile.get(key) ?? []), line]);
            }
            const row = line => {
                const problem = lineProblem(line);
                return make('li', { className: problem ? 'has-problem' : '' },
                    lineText(line),
                    problem && make('small', {}, problem),
                    make('span', { className: 'changes__count' }, t('viewer.edit.elements', { count: line.items.length })),
                    make('button', { type: 'button', className: 'btn btn-secondary', onclick: () => report(store.revert(line), 'viewer.edit.reverted') }, t('viewer.edit.revert')));
            };
            byId('changesBody').replaceChildren(
                ...drawResults(),
                ...(lines.length === 0 ? [make('p', {}, t('viewer.noChangesToSave'))] : [...byFile.values()].flatMap(list => [
                    make('h3', {}, list[0].items[0].fileName),
                    make('ul', { className: 'changes__list' }, ...list.slice(0, MAX_LINES).map(row),
                        list.length > MAX_LINES && make('li', {}, t('viewer.edit.moreLines', { count: list.length - MAX_LINES })))
                ])));
            byId('changesRevertAll').disabled = byId('changesSave').disabled = lines.length === 0;
        }

        function openChanges(open) {
            byId('changesModal').classList.toggle('active', open);
            if (open) {
                drawChanges();
            } else {
                results = [];
            }
        }

        // =======================
        // SAVING
        // =======================

        const unsaved = () => window.IfcTableValues.unsavedFiles(state.loadedFiles, store.changes);

        async function save() {
            const files = state.loadedFiles.filter(file => store.ofFile(fileKey(file)).length > 0);
            const buttons = [byId('exportIfcBtn'), byId('changesSave')];
            buttons.forEach(button => {
                button.disabled = true;
            });
            byId('editStatus').textContent = t('viewer.edit.saving');
            // lets the page show it before a large file is written
            await new Promise(resolve => setTimeout(resolve, 30));
            const saved = await window.IfcTableSave.saveFiles(files, file => store.ofFile(fileKey(file)));
            for (const { file, name } of saved) {
                if (name) {
                    window.IfcTableValues.markSaved(file, store.changes);
                }
            }
            byId('editStatus').textContent = '';
            keepDrafts();
            results = saved;
            const fine = saved.every(({ name, skipped, retyped }) => name && skipped.length === 0 && retyped.length === 0);
            if (fine) {
                ErrorHandler.success(`${t('viewer.fileSavedAs')} ${saved.map(({ name }) => name).join(', ')}`);
            } else if (saved.some(({ cancelled }) => !cancelled)) {
                openChanges(true);
            }
            refresh();
        }

        // =======================
        // UNFINISHED WORK
        // =======================

        const stamps = new Map();
        const offered = new Map();
        let timer = null;

        function keepDrafts() {
            clearTimeout(timer);
            timer = setTimeout(async () => {
                timer = null;
                const waiting = new Set(unsaved().map(fileKey));
                for (const file of state.loadedFiles) {
                    const key = fileKey(file);
                    // an offered draft waits for the answer, it must not be written over
                    if (!stamps.get(key) || offered.has(key)) {
                        continue;
                    }
                    try {
                        await (waiting.has(key)
                            ? window.IfcEditDrafts.put({ key, stamp: stamps.get(key), fileName: file.fileName, edits: store.ofFile(key) })
                            : window.IfcEditDrafts.remove(key));
                    } catch (error) {
                        console.warn('[ifc-table] unfinished work was not kept:', error);
                    }
                }
            }, DRAFT_DELAY);
        }

        /** Called when files were opened: offers what was left unfinished in them. */
        async function filesChanged() {
            for (const file of state.loadedFiles) {
                const key = fileKey(file);
                if (stamps.has(key)) {
                    continue;
                }
                stamps.set(key, null);
                try {
                    const stamp = await window.BIMPreparedFiles.stampOf(file.fileId);
                    const draft = stamp && await window.IfcEditDrafts.get(key);
                    if (draft) {
                        offered.set(key, { file, draft, same: draft.stamp === stamp });
                    }
                    stamps.set(key, stamp);
                } catch (error) {
                    console.warn('[ifc-table] unfinished work was not read:', error);
                }
            }
            drawOffers();
        }

        function drawOffers() {
            const answer = (key, use) => {
                const { file, draft } = offered.get(key);
                offered.delete(key);
                if (use) {
                    const result = store.restore(file.data, draft.edits);
                    report(result, 'viewer.edit.restored');
                    if (result.missing > 0) {
                        byId('editStatus').textContent += ` ${t('viewer.edit.gone', { count: result.missing })}`;
                    }
                }
                keepDrafts();
                drawOffers();
            };
            byId('draftNotice').replaceChildren(...[...offered].map(([key, { file, draft, same }]) => make('div', { className: 'draft-notice' },
                make('span', {}, t(same ? 'viewer.edit.draft' : 'viewer.edit.draftOld', {
                    file: file.fileName, count: draft.edits.length, time: new Date(draft.saved).toLocaleString(i18n.getCurrentLanguage())
                })),
                make('button', { type: 'button', className: 'btn btn-primary', onclick: () => answer(key, true) }, t(same ? 'viewer.edit.draftUse' : 'viewer.edit.draftUseOld')),
                make('button', { type: 'button', className: 'btn btn-secondary', onclick: () => answer(key, false) }, t('viewer.edit.draftDrop')))));
        }

        function fileClosed(file) {
            const key = fileKey(file);
            store.drop(key);
            stamps.delete(key);
            offered.delete(key);
            drawOffers();
        }

        // =======================
        // PAGE
        // =======================

        byId('undoBtn').addEventListener('click', () => store.undo());
        byId('redoBtn').addEventListener('click', () => store.redo());
        byId('exportIfcBtn').addEventListener('click', save);
        byId('changesBtn').addEventListener('click', () => openChanges(true));
        byId('changesSave').addEventListener('click', save);
        byId('changesRevertAll').addEventListener('click', () => report(store.revertAll(), 'viewer.edit.reverted'));
        byId('changesModal').querySelector('.modal-close').addEventListener('click', () => openChanges(false));
        const togglePanel = open => {
            localStorage.setItem(PANEL_KEY, open ? 'open' : 'closed');
            openPanel(open);
        };
        byId('panelBtn').addEventListener('click', () => togglePanel(!isPanelOpen()));
        byId('panelCloseBtn').addEventListener('click', () => {
            togglePanel(false);
            byId('panelBtn').focus();
        });
        document.addEventListener('keydown', onKey);
        openPanel(innerWidth >= 1024 && localStorage.getItem(PANEL_KEY) !== 'closed');

        return {
            store, refresh, filesChanged, fileClosed,
            isUnsaved: file => unsaved().includes(file),
            hasUnsaved: () => unsaved().length > 0,
            setCell: (item, psetName, propName, value) => report(store.setValue([item], psetName, propName, value), 'viewer.edit.changed'),
            problem: (item, psetName, propName) => misfitText(misfit(item, psetName, propName))
        };
    };
})();
