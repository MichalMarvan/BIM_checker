// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Model tree: project, site, building, storey, then elements grouped by type.
// A click selects the whole branch, the eye hides it, the target shows only it.

import { tr } from '../i18n.js';
import { emptyState, escapeHtml, groupBy, pick } from './panel-kit.js';

const OPEN_LEVELS = 3;
const ELEMENT_ROWS = 200;
const ALL = Number.MAX_SAFE_INTEGER;
const key = item => `${item.modelId}|${item.expressId}`;
const shortType = type => String(type || '').replace(/^IFC/i, '');

export default class SpatialPanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        titleEl.textContent = tr('viewer3d.tool.spatial');
    }

    mount() {
        this.nodes = new Map();
        const models = this.engine.getModels();
        this.roots = models.map(model => this._modelNode(model, models.length > 1)).filter(node => node?.items.length);
        this.host.addEventListener('click', event => this._click(event));
        this._render();
    }

    destroy() {}

    _node(id, level, label, type, children, own = []) {
        const node = { id, level, label, type, children, open: level < OPEN_LEVELS, items: own.concat(...children.map(child => child.items)) };
        this.nodes.set(id, node);
        return node;
    }

    _modelNode({ modelId, name }, several) {
        const drawn = new Map(this.engine.search({ modelId, drawn: true, limit: ALL }).map(item => [item.expressId, item]));
        const level = several ? 1 : 0;
        const tree = this.engine.getSpatialHierarchy(modelId);
        const placed = new Set();
        const spatial = (part, depth) => {
            const own = drawn.get(part.expressId);
            const elements = part.elements.map(element => drawn.get(element.expressId)).filter(Boolean);
            for (const item of own ? [own, ...elements] : elements) {
                placed.add(item.expressId);
            }
            const children = part.children.map(child => spatial(child, depth + 1)).concat(this._typeNodes(`${modelId}/${part.expressId}`, depth + 1, elements));
            return this._node(`${modelId}/${part.expressId}`, depth, part.name || tr('viewer3d.tree.unnamed'), shortType(part.type), children, own ? [own] : []);
        };
        const root = tree ? spatial(tree, level) : null;
        const others = [...drawn.values()].filter(item => !placed.has(item.expressId));
        const loose = others.length
            ? [this._node(`${modelId}/loose`, level, tr('viewer3d.tree.loose'), '', this._typeNodes(`${modelId}/loose`, level + 1, others))]
            : [];
        const parts = (root ? [root] : []).concat(loose);
        return several || parts.length > 1 ? this._node(modelId, 0, name, '', parts) : parts[0];
    }

    _typeNodes(id, level, elements) {
        const byType = groupBy(elements, item => item.ifcType);
        return [...byType].sort(([a], [b]) => a.localeCompare(b)).map(([type, items]) => {
            const leaves = items.map(item => this._node(key(item), level + 1, item.name || `#${item.expressId}`, '', [], [item]));
            const node = this._node(`${id}/${type}`, level, shortType(type), '', leaves);
            node.open = false;
            return node;
        });
    }

    _render() {
        if (!this.roots.length) {
            this.host.innerHTML = emptyState('🌳', tr('viewer3d.tree.empty'));
            return;
        }
        const hidden = new Set(this.engine.getHiddenEntityIds().map(key));
        this.host.innerHTML = `
            <p class="v3d-panel__hint">${tr('viewer3d.tree.hint')}</p>
            <div class="v3d-panel__field"><button type="button" class="v3d-panel__btn v3d-panel__btn--sm" data-act="show-all">${tr('viewer3d.common.showAll')}</button></div>
            ${this.roots.map(node => this._row(node, hidden)).join('')}`;
    }

    _row(node, hidden) {
        if (!node.items.length) {
            return '';
        }
        const off = node.items.every(item => hidden.has(key(item)));
        const rows = node.open ? node.children.slice(0, ELEMENT_ROWS).map(child => this._row(child, hidden)).join('') : '';
        const more = node.open && node.children.length > ELEMENT_ROWS ? `<p class="v3d-panel__hint">${tr('viewer3d.kit.firstRows', { count: ELEMENT_ROWS })}</p>` : '';
        return `
            <div class="v3d-tree-node${off ? ' is-off' : ''}" data-id="${escapeHtml(node.id)}" style="padding-left:${node.level * 12}px">
                <button type="button" class="v3d-tree-node__arrow" data-act="open" aria-expanded="${node.open}" aria-label="${tr('viewer3d.common.toggle')}"${node.children.length ? '' : ' style="visibility:hidden"'}>${node.open ? '▾' : '▸'}</button>
                <button type="button" class="v3d-tree-node__main" data-act="select" title="${escapeHtml(node.label)}">
                    <span class="v3d-tree-node__name">${escapeHtml(node.label)}</span>
                    <span class="v3d-tree-node__type">${escapeHtml(node.type)}</span>
                    ${node.children.length ? `<span class="v3d-tree-node__count">${node.items.length}</span>` : ''}
                </button>
                <button type="button" class="v3d-panel__item-btn" data-act="only" title="${tr('viewer3d.entity.isolateTitle')}" aria-label="${tr('viewer3d.entity.isolateTitle')}">⌖</button>
                <button type="button" class="v3d-panel__item-btn" data-act="eye" title="${tr(off ? 'viewer3d.common.show' : 'viewer3d.common.hide')}" aria-label="${tr(off ? 'viewer3d.common.show' : 'viewer3d.common.hide')}">${off ? '◌' : '👁'}</button>
            </div>${rows}${more}`;
    }

    _click(event) {
        const act = event.target.closest('[data-act]')?.dataset.act;
        const row = event.target.closest('[data-id]');
        const node = row && this.nodes.get(row.dataset.id);
        if (act === 'show-all') {
            this.engine.showAll();
        } else if (!node) {
            return;
        } else if (act === 'select') {
            pick(this.engine, node.items);
            return;
        } else if (act === 'open') {
            node.open = !node.open;
        } else if (act === 'only') {
            this.engine.isolateEntities(node.items);
        } else if (act === 'eye') {
            row.classList.contains('is-off') ? this.engine.showEntities(node.items) : this.engine.hideEntities(node.items);
        }
        const scroll = this.host.scrollTop;
        this._render();
        this.host.scrollTop = scroll;
    }
}
