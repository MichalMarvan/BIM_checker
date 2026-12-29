/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */
// The service worker of releases up to 0.12 serves new pages with old styles
// and scripts. The current worker replaces it at once, and a page that was put
// together from both releases has to load again. Keep the name of this file:
// the old worker does not have it cached, so it always comes from the server.
(async function() {
    'use strict';

    if (!('serviceWorker' in navigator) || !('caches' in window)) {
        return;
    }
    let replaced = false;
    const onReplaced = () => { replaced = true; };
    navigator.serviceWorker.addEventListener('controllerchange', onReplaced);
    const names = await caches.keys();
    navigator.serviceWorker.removeEventListener('controllerchange', onReplaced);
    if (!names.some(name => /^bim-checker-v\d/.test(name))) {
        return;
    }
    if (replaced) {
        location.reload();
        return;
    }
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
})();
