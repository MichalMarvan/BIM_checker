// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2025 Michal Marvan
//
// Floating right-side panel manager for the 3D viewer.
// Lazy-loads panel modules on first activation; one panel open at a time.

import { tr } from '../i18n.js';

const registry = new Map();
let activeTool = null;
let activeInstance = null;
let host = null;
let lastArguments = null;
// Goes up with every opening and closing, so a panel that was loading meanwhile is thrown away.
let turn = 0;

function ensureHost() {
  if (host) return host;
  host = document.createElement('div');
  host.id = 'v3dPanelHost';
  host.className = 'v3d-panel-host';
  host.hidden = true;
  document.body.appendChild(host);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && activeTool) closePanel();
  });
  return host;
}

export function registerPanel(toolId, loader) {
  registry.set(toolId, { loader, instance: null });
}

export function getActiveTool() {
  return activeTool;
}

/** Opens the panel even if it is open already, e.g. to show something else in it. */
export async function openPanel(toolId, engine, ctx) {
  if (activeTool === toolId) closePanel();
  await togglePanel(toolId, engine, ctx);
}

export async function togglePanel(toolId, engine, ctx = {}) {
  if (activeTool === toolId) {
    closePanel();
    return;
  }
  if (activeTool) closePanel();

  const reg = registry.get(toolId);
  if (!reg) {
    console.warn('[panel-manager] no panel registered for', toolId);
    return;
  }

  const mine = ++turn;
  lastArguments = [toolId, engine, ctx];
  ensureHost();
  host.hidden = false;
  host.innerHTML = `
    <section class="v3d-panel" data-tool="${toolId}">
      <header class="v3d-panel__header">
        <h3 class="v3d-panel__title" data-role="title"></h3>
        <button class="v3d-panel__close" data-role="close" aria-label="${tr('viewer3d.close')}">×</button>
      </header>
      <div class="v3d-panel__body" data-role="body"></div>
    </section>
  `;
  host.querySelector('[data-role="close"]').addEventListener('click', closePanel);

  const body = host.querySelector('[data-role="body"]');
  const titleEl = host.querySelector('[data-role="title"]');

  try {
    const mod = await reg.loader();
    const Panel = mod.default || mod.Panel;
    if (!Panel) throw new Error('panel module missing default export');
    const inst = new Panel({ engine, host: body, titleEl, ctx, close: closePanel });
    if (mine !== turn) return;
    if (typeof inst.mount === 'function') await inst.mount();
    if (mine !== turn) {
      inst.destroy?.();
      return;
    }
    activeInstance = inst;
    activeTool = toolId;
    syncToolbarActive(toolId);
  } catch (err) {
    console.error('[panel-manager] failed to load panel', toolId, err);
    body.innerHTML = `<div class="v3d-panel__error">Failed: ${err.message || err}</div>`;
  }
}

/** Build the open panel again, e.g. after a change of language. */
export async function reopenPanel() {
  if (!activeTool) return;
  closePanel();
  await togglePanel(...lastArguments);
}

export function closePanel() {
  if (activeInstance && typeof activeInstance.destroy === 'function') {
    try { activeInstance.destroy(); } catch (e) { console.warn(e); }
  }
  turn++;
  activeInstance = null;
  activeTool = null;
  if (host) { host.hidden = true; host.innerHTML = ''; }
  syncToolbarActive(null);
}

function syncToolbarActive(toolId) {
  document.querySelectorAll('.v3d-tool').forEach((b) => {
    b.classList.toggle('active', toolId !== null && b.dataset.tool === toolId);
  });
}
