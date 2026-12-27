// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Shared parts of the tool panels. All tools work with the one selection of the viewer:
// what a tool finds gets selected, and the bar at the bottom can focus, hide or isolate it.

import { tr } from '../i18n.js';

export function escapeHtml(text) {
    return String(text ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

/** @param {'ok'|'warn'|'err'} kind */
export const message = (kind, text) => (text ? `<div class="v3d-panel__msg v3d-panel__msg--${kind}" role="status">${escapeHtml(text)}</div>` : '');

export const emptyState = (icon, text) => `<div class="v3d-panel__empty"><div class="v3d-panel__empty-icon">${icon}</div><p>${escapeHtml(text)}</p></div>`;

export const hexColor = color => `#${Number(color).toString(16).padStart(6, '0')}`;

export const swatch = color => `<span class="v3d-swatch" style="background:${typeof color === 'number' ? hexColor(color) : escapeHtml(color)}"></span>`;

/** Selects elements; a single one is also brought into view. */
export function pick(engine, items) {
    engine.selectEntities(items, 'replace');
    if (items.length === 1) {
        engine.focusEntities(items);
    }
}

/** IFC GUIDs of engine items, without duplicates. They stay valid after the model is loaded again. */
export function guidsOf(engine, items) {
    return [...new Set(items.map(item => engine.getEntityMeta(item.modelId, item.expressId)?.guid).filter(Boolean))];
}

/** Engine items of IFC GUIDs in all loaded models. */
export function itemsOf(engine, guids) {
    return engine.getModels().flatMap(({ modelId }) =>
        [...engine.resolveGuids(modelId, guids).values()].map(expressId => ({ modelId, expressId })));
}

export function download(blob, name) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** Lets the browser paint before a long synchronous computation. */
export const nextFrame = () => new Promise(resolve => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
});

export const elementCount = count => tr('viewer3d.kit.elements', { count });

/** @returns {Map<*, object[]>} */
export function groupBy(list, keyOf) {
    const groups = new Map();
    for (const item of list) {
        const key = keyOf(item);
        if (!groups.has(key)) {
            groups.set(key, []);
        }
        groups.get(key).push(item);
    }
    return groups;
}

/** Value from localStorage, `fallback` when there is none or it cannot be read. */
export function recall(key, fallback) {
    try {
        return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
        return fallback;
    }
}

/** @returns {boolean} false when the browser refused to store the value */
export function remember(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
    } catch (error) {
        console.warn('[panel] saving failed:', key, error);
        return false;
    }
}

const PICTURE_WIDTH = 1000;

/** Picture of the scene as a data URL, null when it cannot be taken. */
export async function scenePicture(engine) {
    try {
        const bitmap = await createImageBitmap(await engine.takeScreenshot({}));
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, PICTURE_WIDTH / bitmap.width);
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
    } catch (error) {
        console.warn('[panel] picture of the scene failed:', error);
        return null;
    }
}

const CLICK_TOLERANCE = 3;

/**
 * Waits for a click on the model; turning the view does not count.
 * @param {(point: [number, number, number]|null) => void} onPoint - scene point, null next to the model
 * @returns {() => void} stops waiting
 */
export function pickPoint(engine, onPoint) {
    const canvas = document.querySelector('#viewerContainer canvas');
    if (!canvas) {
        return () => {};
    }
    let start = null;
    const down = event => {
        start = [event.clientX, event.clientY];
    };
    const click = event => {
        if (start && Math.hypot(event.clientX - start[0], event.clientY - start[1]) <= CLICK_TOLERANCE) {
            onPoint(engine.raycastPoint(event.clientX, event.clientY));
        }
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('click', click);
    canvas.style.cursor = 'crosshair';
    return () => {
        canvas.removeEventListener('pointerdown', down);
        canvas.removeEventListener('click', click);
        canvas.style.cursor = '';
    };
}
