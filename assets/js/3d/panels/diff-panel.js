// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Two versions of a model: added elements are green, removed red, changed yellow, the rest fades.

import { tr } from '../i18n.js';
import { emptyState, escapeHtml, message, nextFrame, pick, swatch } from './panel-kit.js';

const COLORS = { added: 0x16a34a, removed: 0xdc2626, changed: 0xf59e0b };
const FADED = 0.12;
const ROWS = 200;
const MAX_CHANGES = 12;

// The result survives closing the panel, so it can be opened again after looking at an element.
let last = null;

export default class DiffPanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        titleEl.textContent = tr('viewer3d.tool.diff');
    }

    mount() {
        const models = this.engine.getModels();
        if (models.length < 2) {
            this.host.innerHTML = emptyState('🔀', tr('viewer3d.diff.loadTwo'));
            return;
        }
        const known = last?.engine === this.engine && [last.older, last.newer].every(id => models.some(model => model.modelId === id)) ? last : null;
        const options = chosen => models.map(model => `<option value="${escapeHtml(model.modelId)}"${model.modelId === chosen ? ' selected' : ''}>${escapeHtml(model.name)}</option>`).join('');
        this.host.innerHTML = `
            <div class="v3d-panel__section">
                <div class="v3d-panel__field"><label>${tr('viewer3d.diff.older')}</label><select class="v3d-panel__select" data-role="older">${options(known?.older ?? models[0].modelId)}</select></div>
                <div class="v3d-panel__field"><label>${tr('viewer3d.diff.newer')}</label><select class="v3d-panel__select" data-role="newer">${options(known?.newer ?? models[1].modelId)}</select></div>
                <button type="button" class="v3d-panel__btn v3d-panel__btn--primary v3d-panel__btn--block" data-act="run">${tr('viewer3d.diff.run')}</button>
            </div>
            <div data-role="results"></div>`;
        this.host.addEventListener('click', event => this._click(event));
        if (known) {
            this.result = known.result;
            this._show('changed');
        }
    }

    destroy() {}

    async _run() {
        const [older, newer] = ['older', 'newer'].map(role => this.host.querySelector(`[data-role="${role}"]`).value);
        const box = this.host.querySelector('[data-role="results"]');
        if (older === newer) {
            box.innerHTML = message('warn', tr('viewer3d.diff.pickTwo'));
            return;
        }
        box.innerHTML = message('ok', tr('viewer3d.diff.working'));
        await nextFrame();
        this.result = this.engine.computeDiff(older, newer);
        last = { engine: this.engine, older, newer, result: this.result };
        this._paint(older);
        this._show(['changed', 'added', 'removed'].find(kind => this.result[kind].length) || 'changed');
    }

    _items(kind) {
        return this.result[kind].map(entry => entry.v2 || entry);
    }

    _paint(older) {
        const { engine } = this;
        const removed = new Set(this.result.removed.map(item => item.expressId));
        engine.showAll();
        engine.clearHighlights();
        engine.hideEntities(engine.search({ modelId: older, drawn: true, limit: Number.MAX_SAFE_INTEGER }).filter(item => !removed.has(item.expressId)));
        engine.setEntityOpacity(this.result.same, FADED);
        engine.highlight(Object.keys(COLORS).flatMap(kind => this._items(kind).map(item => ({ ...item, color: COLORS[kind] }))));
    }

    _show(kind) {
        this.kind = kind;
        const { result } = this;
        const box = this.host.querySelector('[data-role="results"]');
        const total = Object.keys(COLORS).reduce((sum, name) => sum + result[name].length, 0);
        if (!total) {
            box.innerHTML = message('ok', tr('viewer3d.diff.equal'));
            return;
        }
        const entries = result[kind];
        box.innerHTML = `
            ${Object.entries(COLORS).map(([name, color]) => `
                <button type="button" class="v3d-row${name === kind ? ' is-active' : ''}" data-kind="${name}">
                    ${swatch(color)}<span class="v3d-row__title">${tr(`viewer3d.diff.${name}`)}</span><span class="v3d-row__count">${result[name].length}</span>
                </button>`).join('')}
            <p class="v3d-panel__hint">${tr('viewer3d.diff.same', { count: result.same.length })}</p>
            <div class="v3d-panel__row v3d-panel__field">
                <button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="select">${tr('viewer3d.kit.selectAll')}</button>
                <button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="clear">↺ ${tr('viewer3d.diff.clear')}</button>
            </div>
            <hr class="v3d-panel__divider">
            ${entries.slice(0, ROWS).map((entry, i) => {
        const item = entry.v2 || entry;
        return `
                <button type="button" class="v3d-row" data-entry="${i}">
                    <span class="v3d-row__title">${escapeHtml(item.name || `#${item.expressId}`)}</span>
                    <span class="v3d-row__sub">${escapeHtml(item.ifcType)}</span>
                    ${entry.changes ? `<span class="v3d-row__sub v3d-changes">${this._changes(entry.changes)}</span>` : ''}
                </button>`;
    }).join('')}
            ${entries.length > ROWS ? `<p class="v3d-panel__hint">${tr('viewer3d.kit.firstRows', { count: ROWS })}</p>` : ''}`;
    }

    _changes(changes) {
        const name = ({ kind, name: detail }) => (kind === 'property' ? detail.slice(detail.indexOf('.') + 1) : kind === 'attribute' ? tr(`viewer3d.diff.attribute.${detail}`) : tr(`viewer3d.diff.kind.${kind}`));
        const lines = changes.slice(0, MAX_CHANGES).map(change => (change.kind === 'position'
            ? escapeHtml(tr('viewer3d.diff.moved', { distance: change.to.toFixed(3) }))
            : `${escapeHtml(name(change))}: <s>${escapeHtml(change.from || '–')}</s> → <b>${escapeHtml(change.to || '–')}</b>`));
        return [...lines, ...(changes.length > MAX_CHANGES ? [tr('viewer3d.diff.more', { count: changes.length - MAX_CHANGES })] : [])].join('<br>');
    }

    _click(event) {
        const target = event.target.closest('[data-act], [data-kind], [data-entry]');
        if (!target) {
            return;
        }
        const { act, kind, entry } = target.dataset;
        if (act === 'run') {
            this._run();
        } else if (kind) {
            this._show(kind);
        } else if (entry) {
            pick(this.engine, [this._items(this.kind)[Number(entry)]]);
        } else if (act === 'select') {
            pick(this.engine, this._items(this.kind));
        } else if (act === 'clear') {
            this.engine.clearHighlights();
            this.engine.showAll();
            last = null;
            this.host.querySelector('[data-role="results"]').innerHTML = '';
        }
    }
}
