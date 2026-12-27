// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Search: by name, GUID, type and property while typing, or by meaning with a language model.

import { tr } from '../i18n.js';
import { elementCount, emptyState, escapeHtml, message, pick } from './panel-kit.js';

const ROWS = 200;
const MAX_FOUND = 100000;
const TYPING_PAUSE = 250;
const BY_MEANING = 30;

export default class SearchPanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        this.found = [];
        this.meaning = false;
        this.timer = null;
        titleEl.textContent = tr('viewer3d.tool.search');
    }

    mount() {
        this.host.innerHTML = `
            <div class="v3d-panel__section">
                <div class="v3d-panel__field v3d-panel__pills" role="group">
                    <button type="button" class="v3d-pill active" data-meaning="">${tr('viewer3d.search.byText')}</button>
                    <button type="button" class="v3d-pill" data-meaning="1">${tr('viewer3d.search.byMeaning')}</button>
                </div>
                <div class="v3d-panel__field">
                    <input class="v3d-panel__input" type="search" data-role="text" aria-label="${tr('viewer3d.tool.search')}">
                </div>
                <div data-role="filters">
                    <div class="v3d-panel__field">
                        <label>${tr('viewer3d.search.type')}</label>
                        <select class="v3d-panel__select" data-role="type">
                            <option value="">${tr('viewer3d.search.allTypes')}</option>
                            ${this._types().map(([type, count]) => `<option value="${escapeHtml(type)}">${escapeHtml(type)} (${count})</option>`).join('')}
                        </select>
                    </div>
                    <div class="v3d-panel__field">
                        <label>${tr('viewer3d.search.property')}</label>
                        <div class="v3d-panel__row">
                            <select class="v3d-panel__select" data-role="property"><option value="">${tr('viewer3d.search.anyProperty')}</option></select>
                            <input class="v3d-panel__input" data-role="value" placeholder="${tr('viewer3d.search.value')}" aria-label="${tr('viewer3d.search.value')}" disabled>
                        </div>
                    </div>
                </div>
                <div data-role="meaning" hidden>
                    <button type="button" class="v3d-panel__btn v3d-panel__btn--primary v3d-panel__btn--block" data-act="ask">${tr('viewer3d.search.ask')}</button>
                    <p class="v3d-panel__hint">${tr('viewer3d.search.meaningHint')}</p>
                </div>
            </div>
            <div data-role="results"></div>`;
        this.text = this._part('text');
        this.text.placeholder = tr('viewer3d.search.placeholder');
        for (const role of ['text', 'value']) {
            this._part(role).addEventListener('input', () => this._soon());
        }
        this.text.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                clearTimeout(this.timer);
                this.meaning ? this._ask() : this.run();
            }
        });
        this._part('type').addEventListener('change', () => this.run());
        this._part('property').addEventListener('pointerdown', () => this._fillProperties(), { once: true });
        this._part('property').addEventListener('focus', () => this._fillProperties(), { once: true });
        this._part('property').addEventListener('change', event => {
            this._part('value').disabled = !event.target.value;
            this.run();
        });
        this.host.querySelectorAll('[data-meaning]').forEach(button => button.addEventListener('click', () => this._setMeaning(Boolean(button.dataset.meaning))));
        this.host.querySelector('[data-act="ask"]').addEventListener('click', () => this._ask());
        this._part('results').addEventListener('click', event => this._click(event));
        this._show(null);
        setTimeout(() => this.text.focus(), 50);
    }

    destroy() {
        clearTimeout(this.timer);
        this.destroyed = true;
    }

    /** Searches with the current filters and shows the result. */
    run() {
        const text = this.text.value.trim();
        const type = this._part('type').value;
        const property = this._part('property').value;
        const value = this._part('value').value.trim();
        if (!text && !type && !property) {
            this._show(null);
            return;
        }
        const [pset, name] = property ? JSON.parse(property) : [];
        this._show(this.engine.search({
            drawn: true,
            limit: MAX_FOUND,
            ...(text ? { text } : {}),
            ...(type ? { type } : {}),
            ...(name ? { psetFilters: [{ pset, property: name, op: value ? 'contains' : 'exists', value }] } : {})
        }));
    }

    _part(role) {
        return this.host.querySelector(`[data-role="${role}"]`);
    }

    _soon() {
        clearTimeout(this.timer);
        if (!this.meaning) {
            this.timer = setTimeout(() => this.run(), TYPING_PAUSE);
        }
    }

    /** [type, number of drawn elements] of all models. */
    _types() {
        const counts = new Map();
        for (const { ifcType } of this.engine.search({ drawn: true, limit: MAX_FOUND })) {
            counts.set(ifcType, (counts.get(ifcType) || 0) + 1);
        }
        return [...counts].sort(([a], [b]) => a.localeCompare(b));
    }

    _fillProperties() {
        const select = this._part('property');
        if (select.options.length > 1) {
            return;
        }
        select.insertAdjacentHTML('beforeend', this.engine.getAvailableProperties(undefined, { drawn: true }).map(({ pset, property }) =>
            `<option value="${escapeHtml(JSON.stringify([pset, property]))}">${escapeHtml(property)} (${escapeHtml(pset)})</option>`).join(''));
    }

    _setMeaning(meaning) {
        this.meaning = meaning;
        this.host.querySelectorAll('[data-meaning]').forEach(button => button.classList.toggle('active', Boolean(button.dataset.meaning) === meaning));
        this._part('filters').hidden = meaning;
        this._part('meaning').hidden = !meaning;
        this.text.placeholder = tr(meaning ? 'viewer3d.search.meaningPlaceholder' : 'viewer3d.search.placeholder');
        this._show(null);
        this.text.focus();
    }

    async _ask() {
        const query = this.text.value.trim();
        const button = this.host.querySelector('[data-act="ask"]');
        if (!query || button.disabled) {
            return;
        }
        button.disabled = true;
        const progress = ({ stage, done, total }) => {
            if (!this.destroyed) {
                this._part('results').innerHTML = message('ok', tr(`viewer3d.search.stage.${stage}`, { percent: total ? Math.round(100 * done / total) : 0 }));
            }
        };
        try {
            progress({ stage: 'model' });
            const found = await this.engine.semanticSearch(query, { k: BY_MEANING, onProgress: progress });
            if (!this.destroyed) {
                this._show(found.map(({ chunk }) => ({ modelId: chunk.modelId, expressId: chunk.refExpressId, ifcType: chunk.ifcType, name: chunk.name })));
            }
        } catch (error) {
            console.warn('[search] search by meaning failed:', error);
            if (!this.destroyed) {
                this._part('results').innerHTML = message('err', tr('viewer3d.search.meaningFailed', { error: error.message }));
            }
        } finally {
            button.disabled = false;
        }
    }

    /** @param {object[]|null} found - null before anything is searched for */
    _show(found) {
        this.found = found || [];
        const box = this._part('results');
        if (!this.found.length) {
            box.innerHTML = emptyState('🔍', tr(found ? 'viewer3d.search.nothing' : 'viewer3d.search.start'));
            return;
        }
        box.innerHTML = `
            <div class="v3d-panel__row v3d-panel__field">
                <b class="v3d-panel__grow">${elementCount(this.found.length)}</b>
                <button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="select-all">${tr('viewer3d.kit.selectAll')}</button>
            </div>
            ${this.found.slice(0, ROWS).map((item, i) => `
                <button type="button" class="v3d-row" data-item="${i}">
                    <span class="v3d-row__title">${escapeHtml(item.name || `#${item.expressId}`)}</span>
                    <span class="v3d-row__sub">${escapeHtml(item.ifcType)}</span>
                </button>`).join('')}
            ${this.found.length > ROWS ? `<p class="v3d-panel__hint">${tr('viewer3d.kit.firstRows', { count: ROWS })}</p>` : ''}`;
    }

    _click(event) {
        const row = event.target.closest('[data-item]');
        if (row) {
            pick(this.engine, [this.found[Number(row.dataset.item)]]);
        } else if (event.target.closest('[data-act="select-all"]')) {
            pick(this.engine, this.found);
        }
    }
}
