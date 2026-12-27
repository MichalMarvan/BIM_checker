// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Clashes between two groups of elements.

import { tr } from '../i18n.js';
import { emptyState, escapeHtml, groupBy, itemsOf, message, recall } from './panel-kit.js';

const SETS = 'bim_checker_selection_sets_v2';
const ROWS = 200;
const ICONS = { hard: '🔴', clearance: '🟡', duplicate: '🟣' };

// The result survives closing the panel, so it can be opened again after looking at an element.
let last = null;

export default class ClashPanel {
    constructor({ engine, host, titleEl, ctx }) {
        this.engine = engine;
        this.host = host;
        this.ctx = ctx;
        titleEl.textContent = tr('viewer3d.tool.clash');
    }

    mount() {
        const models = this.engine.getModels();
        if (!models.length) {
            this.host.innerHTML = emptyState('💥', tr('viewer3d.status.loadFirst'));
            return;
        }
        this.types = [...groupBy(this.engine.search({ drawn: true, limit: Number.MAX_SAFE_INTEGER }), item => item.ifcType)].sort(([a], [b]) => a.localeCompare(b));
        this.sets = recall(SETS, []);
        const selected = this.engine.getSelectedEntities();
        const option = (value, text) => `<option value="${escapeHtml(value)}">${escapeHtml(text)}</option>`;
        const choices = `
            ${option('all', tr('viewer3d.clash.everything'))}
            ${selected.length ? option('selected', tr('viewer3d.clash.selected', { count: selected.length })) : ''}
            ${models.length > 1 ? `<optgroup label="${tr('viewer3d.report.models')}">${models.map(model => option(`model:${model.modelId}`, model.name)).join('')}</optgroup>` : ''}
            ${this.sets.length ? `<optgroup label="${tr('viewer3d.tool.sets')}">${this.sets.map((set, i) => option(`set:${i}`, set.name)).join('')}</optgroup>` : ''}
            <optgroup label="${tr('viewer3d.search.type')}">${this.types.map(([type, items]) => option(`type:${type}`, `${type} (${items.length})`)).join('')}</optgroup>`;
        this.host.innerHTML = `
            <div class="v3d-panel__section">
                <div class="v3d-panel__field"><label>${tr('viewer3d.clash.first')}</label><select class="v3d-panel__select" data-role="a">${choices}</select></div>
                <div class="v3d-panel__field"><label>${tr('viewer3d.clash.second')}</label><select class="v3d-panel__select" data-role="b">${choices}</select></div>
                <div class="v3d-panel__field"><label>${tr('viewer3d.clash.tolerance')}</label><input class="v3d-panel__input" type="number" min="0" data-role="tolerance" value="10"></div>
                <div class="v3d-panel__field"><label>${tr('viewer3d.clash.clearance')}</label><input class="v3d-panel__input" type="number" min="0" data-role="clearance" value="0"></div>
                <button type="button" class="v3d-panel__btn v3d-panel__btn--primary v3d-panel__btn--block" data-act="run">${tr('viewer3d.clash.run')}</button>
            </div>
            <div data-role="results"></div>`;
        if (models.length > 1) {
            this._part('a').value = `model:${models[0].modelId}`;
            this._part('b').value = `model:${models[1].modelId}`;
        }
        this.host.addEventListener('click', event => this._click(event));
        if (last?.engine === this.engine && last.models === this._modelIds()) {
            this._show(last.result);
        }
    }

    destroy() {
        this.running?.abort();
    }

    _part(role) {
        return this.host.querySelector(`[data-role="${role}"]`);
    }

    _modelIds() {
        return this.engine.getModels().map(model => model.modelId).join();
    }

    _items(choice) {
        const [kind, value] = [choice.split(':')[0], choice.slice(choice.indexOf(':') + 1)];
        if (kind === 'selected') {
            return this.engine.getSelectedEntities();
        }
        if (kind === 'model') {
            return this.engine.search({ modelId: value, drawn: true, limit: Number.MAX_SAFE_INTEGER }).filter(item => item.ifcType !== 'IFCSPACE');
        }
        if (kind === 'set') {
            return itemsOf(this.engine, this.sets[Number(value)].guids);
        }
        return kind === 'type' ? this.types.find(([type]) => type === value)[1] : undefined;
    }

    async _run() {
        const button = this.host.querySelector('[data-act="run"]');
        if (this.running) {
            this.running.abort();
            return;
        }
        const running = this.running = new AbortController();
        button.textContent = tr('viewer3d.clash.stop');
        this._part('results').innerHTML = `${message('ok', tr('viewer3d.clash.working'))}<div class="v3d-panel__progress"><span style="width:0"></span></div>`;
        try {
            const result = await this.engine.detectClashes({
                a: this._items(this._part('a').value),
                b: this._items(this._part('b').value),
                toleranceMm: Math.max(0, Number(this._part('tolerance').value) || 0),
                clearanceMm: Math.max(0, Number(this._part('clearance').value) || 0),
                signal: running.signal,
                onProgress: (done, total) => {
                    const bar = this.host.querySelector('.v3d-panel__progress span');
                    if (bar) {
                        bar.style.width = `${100 * done / total}%`;
                    }
                }
            });
            last = { engine: this.engine, models: this._modelIds(), result };
            this._show(result);
        } catch (error) {
            console.warn('[clash]', error);
            this._part('results').innerHTML = message('err', tr('viewer3d.clash.failed', { error: error.message }));
        } finally {
            this.running = null;
            button.textContent = tr('viewer3d.clash.run');
        }
    }

    _show({ clashes, stats }) {
        this.clashes = clashes;
        const size = clash => (clash.type === 'hard' ? tr('viewer3d.clash.overlap', { size: Math.round(clash.overlap) })
            : clash.type === 'clearance' ? tr('viewer3d.clash.gap', { size: Math.round(clash.distance) })
                : tr('viewer3d.clash.duplicate'));
        const name = part => part.name || `${part.ifcType} #${part.expressId}`;
        this._part('results').innerHTML = `
            ${stats.stopped ? message('warn', tr('viewer3d.clash.stopped')) : ''}
            ${clashes.length ? `<p><b>${tr('viewer3d.clash.found', { count: clashes.length })}</b></p><p class="v3d-panel__hint">${tr('viewer3d.clash.hint')}</p>` : message('ok', tr('viewer3d.clash.none', { count: stats.elements }))}
            ${clashes.slice(0, ROWS).map((clash, i) => `
                <div class="v3d-panel__item" data-clash="${i}">
                    <button type="button" class="v3d-row v3d-panel__item-main" data-act="show">
                        <span>${ICONS[clash.type]}</span>
                        <span class="v3d-row__title" title="${escapeHtml(name(clash.a))}">${escapeHtml(name(clash.a))}</span>
                        <span class="v3d-row__title" title="${escapeHtml(name(clash.b))}">${escapeHtml(name(clash.b))}</span>
                        <span class="v3d-row__sub">${escapeHtml(size(clash))}</span>
                    </button>
                    <button type="button" class="v3d-panel__item-btn" data-act="issue" title="${tr('viewer3d.clash.issue')}" aria-label="${tr('viewer3d.clash.issue')}">📍</button>
                </div>`).join('')}
            ${clashes.length > ROWS ? `<p class="v3d-panel__hint">${tr('viewer3d.kit.firstRows', { count: ROWS })}</p>` : ''}`;
    }

    _click(event) {
        const act = event.target.closest('[data-act]')?.dataset.act;
        const clash = this.clashes?.[Number(event.target.closest('[data-clash]')?.dataset.clash)];
        if (act === 'run') {
            this._run();
        } else if (clash) {
            this.engine.selectEntities([clash.a, clash.b], 'replace');
            this.engine.focusEntities([clash.a, clash.b]);
            this.host.querySelectorAll('[data-clash]').forEach(row => row.classList.toggle('is-active', row.contains(event.target)));
            if (act === 'issue') {
                const [a, b] = [clash.a, clash.b].map(part => part.name || `${part.ifcType} #${part.expressId}`);
                this.ctx.openPanel('issues', { newIssue: { point: clash.point, title: tr('viewer3d.clash.title', { a, b }) } });
            }
        }
    }
}
