// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
//
// How the model is drawn.

import { tr } from '../i18n.js';

const MODES = ['solid', 'transparent', 'xray', 'hidden-line', 'wireframe'];

export default class DisplayPanel {
    constructor({ engine, host, titleEl }) {
        this.engine = engine;
        this.host = host;
        titleEl.textContent = tr('viewer3d.tool.display');
    }

    mount() {
        const current = this.engine.getDisplayMode();
        this.host.innerHTML = `
            <div class="v3d-panel__section">
                ${MODES.map(mode => `
                    <button type="button" class="v3d-row${mode === current ? ' is-active' : ''}" data-mode="${mode}" aria-pressed="${mode === current}">
                        <span class="v3d-row__title">${tr(`viewer3d.display.${mode}`)}</span>
                        <span class="v3d-row__sub">${tr(`viewer3d.display.${mode}.hint`)}</span>
                    </button>`).join('')}
            </div>
            <div class="v3d-panel__section">
                <label class="v3d-panel__toggle"><input type="checkbox" data-role="edges"${this.engine.getEdgesVisible() ? ' checked' : ''}> ${tr('viewer3d.display.edges')}</label>
            </div>`;
        this.host.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => {
            this.engine.setDisplayMode(button.dataset.mode);
            this.mount();
        }));
        this.host.querySelector('[data-role="edges"]').addEventListener('change', event => {
            this.engine.setEdgesVisible(event.target.checked);
            this.engine.setFeatureEdgesVisible(event.target.checked);
        });
    }

    destroy() {}
}
