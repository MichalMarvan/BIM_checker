// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Link that opens the current view for somebody who has the same files.

import { tr } from '../i18n.js';
import { linkToView } from '../shared-view.js';
import { emptyState, escapeHtml, message } from './panel-kit.js';

export default class SharePanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        titleEl.textContent = tr('viewer3d.tool.share');
    }

    async mount() {
        const models = this.engine.getModels();
        if (!models.length) {
            this.host.innerHTML = emptyState('🔗', tr('viewer3d.status.loadFirst'));
            return;
        }
        const { url, simplified } = await linkToView(this.engine, location.href);
        this.host.innerHTML = `
            <p class="v3d-panel__hint">${tr('viewer3d.share.hint')}</p>
            <div class="v3d-panel__field">
                <input class="v3d-panel__input" data-role="url" readonly value="${escapeHtml(url)}" aria-label="${tr('viewer3d.share.link')}">
            </div>
            <button type="button" class="v3d-panel__btn v3d-panel__btn--primary v3d-panel__btn--block v3d-panel__field" data-act="copy">⧉ ${tr('viewer3d.share.copy')}</button>
            <div data-role="note">${simplified ? message('warn', tr('viewer3d.share.simplified')) : ''}</div>
            <div class="v3d-panel__section">
                <h4>${tr('viewer3d.share.files')}</h4>
                ${models.filter(({ modelId }) => this.engine.isModelVisible(modelId)).map(({ name }) => `<p class="v3d-panel__hint">${escapeHtml(name)}</p>`).join('')}
            </div>`;
        const input = this.host.querySelector('[data-role="url"]');
        input.addEventListener('focus', () => input.select());
        this.host.querySelector('[data-act="copy"]').addEventListener('click', async () => {
            const { url: current } = await linkToView(this.engine, location.href);
            input.value = current;
            let kind = 'ok';
            try {
                await navigator.clipboard.writeText(current);
            } catch {
                input.focus();
                kind = 'warn';
            }
            this.host.querySelector('[data-role="note"]').innerHTML = message(kind, tr(kind === 'ok' ? 'viewer3d.share.copied' : 'viewer3d.share.copyYourself'));
        });
    }

    destroy() {}
}
