// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Named selections. They are kept as IFC GUIDs, so they work after the model is loaded again.

import { tr } from '../i18n.js';
import { elementCount, emptyState, escapeHtml, guidsOf, itemsOf, message, pick, recall, remember } from './panel-kit.js';

const STORE = 'bim_checker_selection_sets_v2';

export default class SelectionSetsPanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        this.sets = recall(STORE, []);
        this.onSelection = () => this._showSelection();
        titleEl.textContent = tr('viewer3d.tool.sets');
    }

    mount() {
        this.host.innerHTML = `
            <div class="v3d-panel__section">
                <p class="v3d-panel__hint" data-role="selection"></p>
                <form class="v3d-panel__row" data-role="form">
                    <input class="v3d-panel__input" data-role="name" maxlength="80" placeholder="${tr('viewer3d.sets.name')}" aria-label="${tr('viewer3d.sets.name')}">
                    <button type="submit" class="v3d-panel__btn v3d-panel__btn--primary" data-act="save">${tr('viewer3d.kit.save')}</button>
                </form>
            </div>
            <div data-role="list"></div>`;
        this.host.querySelector('[data-role="form"]').addEventListener('submit', event => event.preventDefault());
        this.host.querySelector('[data-act="save"]').addEventListener('click', () => this._add());
        this.host.querySelector('[data-role="list"]').addEventListener('click', event => this._click(event));
        this.engine.on('selectionChanged', this.onSelection);
        this._showSelection();
        this._list();
    }

    destroy() {
        this.engine.off('selectionChanged', this.onSelection);
    }

    _showSelection() {
        const count = this.engine.getSelectedEntities().length;
        this.host.querySelector('[data-role="selection"]').textContent = count
            ? tr('viewer3d.sets.selected', { count })
            : tr('viewer3d.sets.selectFirst');
        this.host.querySelector('[data-act="save"]').disabled = !count;
    }

    _add() {
        const input = this.host.querySelector('[data-role="name"]');
        const name = input.value.trim() || tr('viewer3d.sets.default', { number: this.sets.length + 1 });
        this.sets.push({ name, guids: guidsOf(this.engine, this.engine.getSelectedEntities()) });
        input.value = '';
        this._keep();
    }

    _keep() {
        const saved = remember(STORE, this.sets);
        this._list(saved ? '' : message('err', tr('viewer3d.kit.notSaved')));
    }

    _list(note = '') {
        this.items = this.sets.map(set => itemsOf(this.engine, set.guids));
        const button = (act, icon, key, off) => `<button type="button" class="v3d-panel__item-btn" data-act="${act}" title="${tr(key)}" aria-label="${tr(key)}"${off ? ' disabled' : ''}>${icon}</button>`;
        this.host.querySelector('[data-role="list"]').innerHTML = note + (this.sets.length ? this.sets.map((set, i) => {
            const found = this.items[i].length;
            return `
                <div class="v3d-panel__item" data-set="${i}">
                    <button type="button" class="v3d-row v3d-panel__item-main" data-act="select"${found ? '' : ' disabled'}>
                        <span class="v3d-row__title">${escapeHtml(set.name)}</span>
                        <span class="v3d-row__sub">${found === set.guids.length ? elementCount(found) : tr('viewer3d.sets.partly', { found, count: set.guids.length })}</span>
                    </button>
                    ${button('only', '⌖', 'viewer3d.entity.isolateTitle', !found)}
                    ${button('hide', '👁', 'viewer3d.common.hide', !found)}
                    ${button('rename', '✎', 'viewer3d.common.rename')}
                    ${button('delete', '✕', 'viewer3d.common.delete')}
                </div>`;
        }).join('') : emptyState('🗂', tr('viewer3d.sets.empty')));
    }

    _click(event) {
        const act = event.target.closest('[data-act]')?.dataset.act;
        const index = Number(event.target.closest('[data-set]')?.dataset.set);
        const set = this.sets[index];
        if (!act || !set) {
            return;
        }
        if (act === 'select') {
            pick(this.engine, this.items[index]);
        } else if (act === 'only') {
            this.engine.isolateEntities(this.items[index]);
        } else if (act === 'hide') {
            this.engine.hideEntities(this.items[index]);
        } else if (act === 'rename') {
            const name = prompt(tr('viewer3d.sets.name'), set.name)?.trim();
            if (name) {
                set.name = name;
                this._keep();
            }
        } else if (act === 'delete' && confirm(tr('viewer3d.sets.delete', { name: set.name }))) {
            this.sets.splice(index, 1);
            this._keep();
        }
    }
}
