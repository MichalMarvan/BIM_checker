// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Position of a point of the model on the map.

import { parseEpsgCode } from './crs-reproject.js';

const KROVAK = 'EPSG:5514';
// S-JTSK / Krovak East North covers the Czech Republic and Slovakia in this range.
const KROVAK_RANGE = { e: [-905000, -165000], n: [-1335000, -935000] };
// No projected system has larger coordinates in metres.
const MAX_METRES = 2e7;

const isKrovak = ([e, n]) => e > KROVAK_RANGE.e[0] && e < KROVAK_RANGE.e[1] && n > KROVAK_RANGE.n[0] && n < KROVAK_RANGE.n[1];

/**
 * @param {[number, number, number]} point - IFC coordinates in metres
 * @param {{ mapConversion?: object, projectedCRS?: object }} coords - extractCoords()
 * @param {number} [lengthScale] - metres in the length unit of the project
 * @returns {{ map: [number, number, number], crs: string|null, source: 'map'|'shape' }|null}
 *   easting, northing and height in metres; source 'shape' = the model is drawn directly in S-JTSK
 */
export function mapPosition(point, { mapConversion, projectedCRS } = {}, lengthScale = 1) {
    const drawnOnMap = isKrovak(point) ? { map: [...point], crs: KROVAK, source: 'shape' } : null;
    const { eastings, northings, orthogonalHeight, scale, rotationDeg } = mapConversion || {};
    if (!Number.isFinite(eastings) || !Number.isFinite(northings)) {
        return drawnOnMap;
    }
    // Units of the map are often not written; huge numbers must then be in the units of the project.
    const unit = projectedCRS?.unitScale ?? (Math.max(Math.abs(eastings), Math.abs(northings)) > MAX_METRES ? lengthScale : 1);
    // What is left of Scale after conversion of units is a correction close to 1, anything else is a mistake.
    const written = (scale || 1) * unit / lengthScale;
    const factor = Math.abs(written - 1) < 0.1 ? written : 1;
    const angle = (rotationDeg || 0) * Math.PI / 180;
    const [x, y, z] = point.map(value => value * factor);
    const map = [
        eastings * unit + x * Math.cos(angle) - y * Math.sin(angle),
        northings * unit + x * Math.sin(angle) + y * Math.cos(angle),
        (orthogonalHeight || 0) * unit + z
    ];
    if (drawnOnMap && !isKrovak(map)) {
        return drawnOnMap;
    }
    return { map, crs: isKrovak(map) ? KROVAK : parseEpsgCode(projectedCRS?.name), source: 'map' };
}
