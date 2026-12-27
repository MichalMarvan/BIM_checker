// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// A view of the model written into a link: camera, appearance, sections, hidden and selected elements.
// Everything is in IFC coordinates and GUIDs, so it opens the same for somebody else.

import { cameraToIfc, cameraToScene, sceneFrame } from './bcf.js';
import { guidsOf, itemsOf } from './panels/panel-kit.js';

const PREFIX = '#v=';
const MAX_LENGTH = 8000;
const MAX_SELECTED = 100;

const rounded = value => JSON.parse(JSON.stringify(value, (key, v) => (typeof v === 'number' ? Math.round(v * 1e5) / 1e5 : v)));

async function convert(bytes, stream) {
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

async function encode(view) {
    const bytes = await convert(new TextEncoder().encode(JSON.stringify(rounded(view))), new CompressionStream('deflate-raw'));
    return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function describe(engine) {
    const frame = sceneFrame(engine);
    const selected = engine.getSelectedEntities();
    const view = {
        models: engine.getModels().filter(({ modelId }) => engine.isModelVisible(modelId)).map(({ name }) => name),
        camera: cameraToIfc(engine, engine.getCameraState()),
        mode: engine.getDisplayMode(),
        planes: engine.getSectionPlanes().filter(plane => plane.visible).map(({ point, normal, offset = 0 }) =>
            [frame.point(point.map((value, i) => value + normal[i] * offset)), frame.directionToIfc(normal)])
    };
    if (selected.length && selected.length <= MAX_SELECTED) {
        view.selected = guidsOf(engine, selected);
    }
    return view;
}

/** Hidden elements, or the visible ones when there are fewer of them. */
function visibility(engine) {
    const hidden = engine.getHiddenEntityIds();
    if (!hidden.length) {
        return {};
    }
    const off = new Set(hidden.map(item => `${item.modelId}|${item.expressId}`));
    const shown = engine.search({ drawn: true, limit: Number.MAX_SAFE_INTEGER }).filter(item => !off.has(`${item.modelId}|${item.expressId}`));
    return shown.length < hidden.length ? { only: guidsOf(engine, shown) } : { hidden: guidsOf(engine, hidden) };
}

/** @returns {Promise<{url: string, simplified: boolean}>} simplified = hidden elements did not fit in */
export async function linkToView(engine, address) {
    const base = new URL(address);
    base.search = '';
    base.hash = '';
    const view = describe(engine);
    const link = async content => `${base.href}${PREFIX}${await encode(content)}`;
    const url = await link({ ...view, ...visibility(engine) });
    return url.length < MAX_LENGTH ? { url, simplified: false } : { url: await link(view), simplified: true };
}

/** @returns {Promise<object|null>} view of a link, null when the address holds none */
export async function readLink(hash) {
    if (!hash.startsWith(PREFIX)) {
        return null;
    }
    try {
        const binary = atob(hash.slice(PREFIX.length).replace(/-/g, '+').replace(/_/g, '/'));
        const bytes = await convert(Uint8Array.from(binary, char => char.charCodeAt(0)), new DecompressionStream('deflate-raw'));
        const view = JSON.parse(new TextDecoder().decode(bytes));
        return Array.isArray(view?.models) ? view : null;
    } catch (error) {
        console.warn('[shared-view] the link cannot be read:', error);
        return null;
    }
}

export function applyView(engine, view) {
    const frame = sceneFrame(engine);
    if (!frame) {
        return;
    }
    engine.showAll();
    if (view.only) {
        engine.isolateEntities(itemsOf(engine, view.only));
    } else if (view.hidden) {
        engine.hideEntities(itemsOf(engine, view.hidden));
    }
    engine.setDisplayMode(view.mode || 'solid');
    engine.clearSectionPlanes();
    for (const [point, normal] of view.planes || []) {
        engine.addSectionPlane(frame.pointToScene(point), frame.directionToScene(normal));
    }
    engine.selectEntities(itemsOf(engine, view.selected || []), 'replace');
    const camera = cameraToScene(engine, view.camera);
    if (camera) {
        engine.setCameraState(camera);
    }
}
