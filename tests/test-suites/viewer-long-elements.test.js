// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan

describe('3D viewer: elements longer than a kilometre', () => {
    let viewer, THREE;

    beforeEach(async () => {
        viewer = await import('../../assets/js/3d/ifc-engine/viewer/viewer-core.js');
        THREE = await import('three');
    });

    const mesh = (size, center) => new THREE.Mesh(new THREE.BoxGeometry(...size).translate(...center));
    const details = () => Array.from({ length: 60 }, (_, i) => mesh([0.6, 0.6, 0.6], [i * 10, 0, 0]));

    it('keeps a road body among small elements and drops garbage coordinates', () => {
        const small = Array(60).fill(0.6);
        const metres = viewer.longestAccepted([...small, 1200, 40000]);
        expect(metres > 40000).toBe(true);
        expect(metres < 197000).toBe(true);
        expect(viewer.longestAccepted(small.map(x => x * 1000), 0.001) > 40000 * 1000).toBe(true);
        expect(viewer.longestAccepted(Array(9).fill(5000)) >= 500000).toBe(true);
    });

    it('fits the camera to the whole road body', () => {
        const box = viewer.computeRobustBbox([...details(), mesh([1200, 5, 40], [300, 0, 0])]);
        expect([box.min.x, box.max.x]).toEqual([-300, 900]);
    });

    it('does not fit the camera to a distant stray element or garbage', () => {
        const box = viewer.computeRobustBbox([...details(), mesh([1, 1, 1], [90000, 0, 0]), mesh([800000, 5, 5], [0, 0, 0])]);
        expect(box.max.x < 700).toBe(true);
    });

    it('recognises a model thinner than a pixel, whose outlines must stay visible from afar', () => {
        const band = new THREE.BoxGeometry(2000, 0.2, 0.5).toNonIndexed();
        band.setIndex([...Array(band.attributes.position.count).keys()]);
        expect(viewer.isSlender(band)).toBe(true);
        expect(viewer.isSlender(new THREE.BoxGeometry(40, 10, 12))).toBe(false);
        expect(viewer.isSlender(new THREE.BoxGeometry(1200, 5, 40))).toBe(false);
    });
});
