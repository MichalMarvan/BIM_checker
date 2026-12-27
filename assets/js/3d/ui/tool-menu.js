// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Toolbar button that opens a list of the less frequent tools.

export function initToolMenu(button, menu) {
    const close = () => {
        menu.hidden = true;
        button.setAttribute('aria-expanded', 'false');
    };
    button.addEventListener('click', () => {
        if (!menu.hidden) {
            close();
            return;
        }
        menu.hidden = false;
        button.setAttribute('aria-expanded', 'true');
        const anchor = button.getBoundingClientRect();
        const { width, height } = menu.getBoundingClientRect();
        const below = anchor.bottom + 4;
        menu.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8))}px`;
        menu.style.top = `${below + height <= window.innerHeight ? below : Math.max(8, anchor.top - height - 4)}px`;
        menu.querySelector('button:not([hidden])')?.focus();
    });
    menu.addEventListener('click', close);
    document.addEventListener('pointerdown', event => {
        if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) {
            close();
        }
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !menu.hidden) {
            close();
            button.focus();
        }
    });
}
