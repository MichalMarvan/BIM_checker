// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// Picture of the scene to a file or to the clipboard.

import { tr } from '../i18n.js';
import { download, message } from './panel-kit.js';

export default class ScreenshotPanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        titleEl.textContent = tr('viewer3d.tool.screenshot');
    }

    mount() {
        this.host.innerHTML = `
            <div class="v3d-panel__section">
                <p class="v3d-panel__hint">${tr('viewer3d.image.hint')}</p>
                <div class="v3d-panel__field">
                    <label>${tr('viewer3d.image.size')}</label>
                    <select class="v3d-panel__select" data-role="scale">
                        ${[1, 2, 4].map(scale => `<option value="${scale}"${scale === 2 ? ' selected' : ''}>${tr(`viewer3d.image.size${scale}`)}</option>`).join('')}
                    </select>
                </div>
                <label class="v3d-panel__toggle"><input type="checkbox" data-role="caption"> ${tr('viewer3d.image.caption')}</label>
            </div>
            <button type="button" class="v3d-panel__btn v3d-panel__btn--primary v3d-panel__btn--block v3d-panel__field" data-act="save">⇣ ${tr('viewer3d.image.save')}</button>
            <button type="button" class="v3d-panel__btn v3d-panel__btn--block v3d-panel__field" data-act="copy">⧉ ${tr('viewer3d.image.copy')}</button>
            <div data-role="note"></div>`;
        this.host.querySelector('[data-act="save"]').addEventListener('click', () => this._run(async () => {
            download(await this._picture(), `${tr('viewer3d.image.file')}-${new Date().toLocaleDateString('sv')}.png`);
            return 'viewer3d.image.saved';
        }));
        this.host.querySelector('[data-act="copy"]').addEventListener('click', () => this._run(async () => {
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': this._picture() })]);
            return 'viewer3d.image.copied';
        }));
    }

    destroy() {}

    _picture() {
        const caption = this.host.querySelector('[data-role="caption"]').checked
            ? [this.engine.getModels().map(model => model.name).join(', '), new Date().toLocaleString(document.documentElement.lang || undefined)]
            : [];
        return this.engine.takeScreenshot({ scale: Number(this.host.querySelector('[data-role="scale"]').value), caption });
    }

    async _run(action) {
        const buttons = this.host.querySelectorAll('button');
        const note = this.host.querySelector('[data-role="note"]');
        buttons.forEach(button => { button.disabled = true; });
        try {
            note.innerHTML = message('ok', tr(await action()));
        } catch (error) {
            console.warn('[screenshot]', error);
            note.innerHTML = message('err', tr('viewer3d.image.failed', { error: error.message }));
        } finally {
            buttons.forEach(button => { button.disabled = false; });
        }
    }
}
