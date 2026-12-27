// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// tileset.json of 3D Tiles 1.1 with one tile. The model has Y up (glTF), the frame of the tile has Z up.

import { buildEcefRootTransform, geometricError } from './ecef-transform.js';

const zUp = ([x, y, z]) => [x, -z, y];

/**
 * @param {{
 *   position: { lat: number, lon: number, h: number, rotation?: number },  // degrees, metres above the ellipsoid;
 *                                                      // rotation = direction of the X axis from east, counterclockwise
 *   base: [number, number, number],                    // the point of the model (Y up) that lies at `position`
 *   box: { min: number[], max: number[] },             // box of the model (Y up)
 *   contentUri?: string,
 * }} options
 * @returns {object} content of tileset.json
 */
export function buildTileset({ position, base, box, contentUri = 'model.glb' }) {
    const toEarth = buildEcefRootTransform(position.lat, position.lon, position.h || 0);
    const angle = (position.rotation || 0) * Math.PI / 180;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const [bx, by, bz] = zUp(base);
    const local = [
        [cos, sin, 0],
        [-sin, cos, 0],
        [0, 0, 1],
        [-(cos * bx - sin * by), -(sin * bx + cos * by), -bz]
    ];
    const transform = local.flatMap((column, i) => {
        const w = i === 3 ? 1 : 0;
        return [0, 1, 2].map(row => column[0] * toEarth[row] + column[1] * toEarth[4 + row] + column[2] * toEarth[8 + row] + w * toEarth[12 + row]).concat(w);
    });

    const center = zUp(box.min.map((value, i) => (value + box.max[i]) / 2));
    const half = [0, 2, 1].map(i => (box.max[i] - box.min[i]) / 2);
    const error = geometricError(2 * Math.hypot(...half));
    return {
        asset: { version: '1.1', generator: 'BIM Checker' },
        geometricError: error,
        root: {
            boundingVolume: { box: [...center, half[0], 0, 0, 0, half[1], 0, 0, 0, half[2]] },
            geometricError: error,
            refine: 'REPLACE',
            transform,
            content: { uri: contentUri }
        }
    };
}
