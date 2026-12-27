/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// Tools of the 3D viewer about place and meaning: coordinates, 3D Tiles, walking, search by meaning.

describe('3D viewer tools: coordinates', () => {
    let mapPosition, parseEpsgCode, toLatLon;
    beforeEach(async () => {
        ({ mapPosition } = await import('../../assets/js/3d/ifc-engine/coords/map-position.js'));
        ({ parseEpsgCode, toLatLon } = await import('../../assets/js/3d/ifc-engine/coords/crs-reproject.js'));
    });
    const conversion = more => ({ projectedCRS: { name: 'EPSG:5514' }, mapConversion: { eastings: -743000, northings: -1043000, orthogonalHeight: 200, scale: 1, rotationDeg: 0, ...more } });
    const rounded = position => position.map.map(value => Math.round(value * 1000) / 1000).join();

    it('moves and turns a point by the map conversion', () => {
        expect(rounded(mapPosition([10, 0, 1], conversion({ rotationDeg: 90 })))).toBe('-743000,-1042990,201');
    });

    it('a project in millimetres gives the same place with every way of writing units', () => {
        const expected = '-742990,-1043000,201';
        expect(rounded(mapPosition([10, 0, 1], conversion({ scale: 0.001 }), 0.001))).toBe(expected);
        expect(rounded(mapPosition([10, 0, 1], conversion({ eastings: -743000000, northings: -1043000000, orthogonalHeight: 200000 }), 0.001))).toBe(expected);
        const withUnit = { ...conversion({ scale: 0.001 }), projectedCRS: { name: 'EPSG:5514', unitScale: 1 } };
        expect(rounded(mapPosition([10, 0, 1], withUnit, 0.001))).toBe(expected);
    });

    it('recognizes a model drawn directly in S-JTSK', () => {
        const position = mapPosition([-743000, -1043000, 200], {});
        expect(`${position.crs} ${position.source}`).toBe('EPSG:5514 shape');
        expect(mapPosition([10, 20, 0], {})).toBe(null);
    });

    it('coordinates in S-JTSK are S-JTSK even when the file names another Czech system', () => {
        expect(mapPosition([0, 0, 0], { ...conversion(), projectedCRS: { name: 'EPSG:2065' } }).crs).toBe('EPSG:5514');
    });

    it('a few elements far away do not move the place of the model', async () => {
        const { IfcEngine } = await import('../../assets/js/3d/ifc-engine/index.js');
        const engine = new IfcEngine({});
        const id = await engine.loadIfc("ISO-10303-21;\nHEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;\nDATA;\n#1=IFCWALL('0000000000000000000001',$,'A',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;", { name: 'x.ifc' });
        const at = x => ({ min: { x, y: 0, z: 1043000 }, max: { x: x + 2, y: 3, z: 1043002 } });
        engine._viewer = { elementBoxes: () => new Map([[1, at(-743000)], [2, at(-743001)], [3, at(0)]]), worldToIfcCoords: (_, [x, y, z]) => [x, -z, y] };
        const place = await engine.placementOf([id]);
        expect(`${place.source} ${Math.round(place.map[0])} ${Math.abs(place.lat - 50.08) < 0.03}`).toBe('shape -742999 true');
    });

    it('knows the Czech system by its name', () => {
        expect(parseEpsgCode('S-JTSK / Krovak East North')).toBe('EPSG:5514');
        expect(parseEpsgCode('epsg 32633')).toBe('EPSG:32633');
        expect(parseEpsgCode('Local')).toBe(null);
    });

    it('S-JTSK leads to the right place on Earth', async () => {
        const { lat, lon } = await toLatLon([-743100, -1043000], 'EPSG:5514');
        expect(Math.abs(lat - 50.08) < 0.03 && Math.abs(lon - 14.43) < 0.05).toBe(true);
    });
});

describe('3D viewer tools: 3D Tiles', () => {
    let THREE, buildTileset, geodeticToEcef;
    beforeEach(async () => {
        THREE = await import('three');
        ({ buildTileset } = await import('../../assets/js/3d/ifc-engine/export/tileset-builder.js'));
        ({ geodeticToEcef } = await import('../../assets/js/3d/ifc-engine/export/ecef-transform.js'));
    });
    const position = { lat: 50, lon: 14, h: 300, rotation: 0 };
    const box = { min: [0, 5, -8], max: [4, 9, -2] };
    const place = (tileset, point) => new THREE.Vector3(...point).applyMatrix4(new THREE.Matrix4().fromArray(tileset.root.transform));

    it('puts the chosen point of the model on the chosen place', () => {
        const tileset = buildTileset({ position, base: [2, 5, -5], box });
        expect(place(tileset, [2, 5, 5]).distanceTo(new THREE.Vector3(...geodeticToEcef(50, 14, 300))) < 1e-6).toBe(true);
    });

    it('turns the model and keeps up pointing up', () => {
        const tileset = buildTileset({ position: { ...position, rotation: 90 }, base: [0, 0, 0], box });
        const north = place(tileset, [100, 0, 0]);
        expect(north.distanceTo(new THREE.Vector3(...geodeticToEcef(50 + 100 / 111229, 14, 300))) < 0.1).toBe(true);
        expect(place(tileset, [0, 0, 100]).distanceTo(new THREE.Vector3(...geodeticToEcef(50, 14, 400))) < 1e-6).toBe(true);
    });

    it('the bounding box has its height on the third axis', () => {
        expect(buildTileset({ position, base: [0, 0, 0], box }).root.boundingVolume.box.join()).toBe('2,5,7,2,0,0,0,3,0,0,0,2');
    });
});

describe('3D viewer tools: walking', () => {
    let THREE, WalkMode;
    beforeEach(async () => {
        THREE = await import('three');
        ({ WalkMode } = await import('../../assets/js/3d/ifc-engine/viewer/walk-mode.js'));
    });
    const scene = (...parts) => {
        const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
        camera.position.set(0, 20, 20);
        const meshes = [[[40, 0.2, 40], [0, -0.1, 0], 'IFCSLAB'], ...parts].map(([size, at, ifcType, visible = true]) => {
            const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size).translate(...at));
            mesh.userData = { modelId: 'm', expressId: 1, ifcType };
            mesh.visible = visible;
            return mesh;
        });
        const viewer = {
            _camera: camera, _canvas: document.createElement('canvas'),
            _controls: { target: new THREE.Vector3(0, 20, 0), enabled: true, update() {} },
            _models: new Map([['m', { meshes }]]), _activeSectionPlanes: () => null, setProjection() {}
        };
        const walk = new WalkMode(viewer);
        const go = (seconds, direction = 'forward') => {
            walk.press(direction, true);
            for (let t = 0; t < seconds; t += 0.05) {
                walk.step(0.05);
            }
            walk.press(direction, false);
        };
        return { viewer, walk, go, camera };
    };

    it('starts with the eyes of a person above the chosen point and goes forward', () => {
        const { walk, go, camera } = scene();
        walk.start([0, 0, 0]);
        expect(camera.position.y.toFixed(2)).toBe('1.70');
        go(1);
        expect(camera.position.z < -2 && Math.abs(camera.position.x) < 0.01 && Math.abs(camera.position.y - 1.7) < 0.01).toBe(true);
        walk.stop();
    });

    it('a wall stops the walk, a door and a hidden wall do not', () => {
        const wall = [[10, 3, 0.2], [0, 1.5, -2]];
        const end = part => {
            const { walk, go, camera } = scene(part);
            walk.start([0, 0, 0]);
            go(2);
            walk.stop();
            return camera.position.z;
        };
        expect(end([...wall, 'IFCWALL']) > -1.8).toBe(true);
        expect(end([...wall, 'IFCDOOR']) < -4).toBe(true);
        expect(end([...wall, 'IFCWALL', false]) < -4).toBe(true);
    });

    it('climbs a step and comes down again', () => {
        const { walk, go, camera } = scene([[4, 0.3, 2], [0, 0.15, -2], 'IFCSTAIR']);
        walk.start([0, 0, 0]);
        go(0.7);
        expect(Math.abs(camera.position.y - 2) < 0.02).toBe(true);
        go(1.5);
        expect(Math.abs(camera.position.y - 1.7) < 0.02).toBe(true);
        walk.stop();
    });

    it('gives the view back when it ends', () => {
        const { viewer, walk } = scene();
        walk.start([0, 0, 0]);
        expect(viewer._controls.enabled).toBe(false);
        walk.stop();
        expect(`${viewer._controls.enabled} ${viewer._camera.fov} ${walk.isActive()}`).toBe('true 50 false');
    });
});

describe('3D viewer tools: search by meaning', () => {
    // Stands for the language model: one axis per known word.
    const WORDS = ['door', 'wall', 'fire'];
    const calls = [];
    const embed = async texts => {
        calls.push(...texts);
        return texts.map(text => Float32Array.from(WORDS, word => (text.toLowerCase().includes(word) ? 1 : 0)));
    };
    const items = [
        { expressId: 1, ifcType: 'IFCDOOR', name: 'D1:123456', text: 'door fire' },
        { expressId: 2, ifcType: 'IFCWALL', name: 'W1', text: 'wall' },
        { expressId: 3, ifcType: 'IFCWALL', name: 'W2', text: 'wall' }
    ];

    it('computes every different text once and remembers it for the same content', async () => {
        const { indexElements } = await import('../../assets/js/3d/ifc-engine/rag/rag-index.js');
        const key = `test-${Date.now()}`;
        calls.length = 0;
        const steps = [];
        const first = await indexElements({ key, items, embed, onProgress: step => steps.push(`${step.done}/${step.total}`) });
        expect(calls.join()).toBe('wall,door fire');
        expect(steps.at(-1)).toBe('2/2');
        const second = await indexElements({ key, items, embed });
        expect(calls.length).toBe(2);
        expect([...second.vectors.keys()].join()).toBe([...first.vectors.keys()].join());
    });

    it('puts the closest elements first', async () => {
        const { indexElements, closest } = await import('../../assets/js/3d/ifc-engine/rag/rag-index.js');
        const index = await indexElements({ key: null, items, embed });
        const [query] = await embed(['wall']);
        expect(closest(query, [index], 2).map(found => found.item.expressId).join()).toBe('2,3');
    });

    it('describes an element in words, without the number of the author program', async () => {
        const { describeElement } = await import('../../assets/js/3d/ifc-engine/rag/rag-index.js');
        expect(describeElement({ ifcType: 'IFCWALLSTANDARDCASE', name: 'Zeď 300:2433587', storey: '1NP', properties: [['FireRating', 'EI 60']] })).toBe('wall, Zeď 300, 1NP, FireRating: EI 60');
    });

    it('leaves out properties that most elements share, they say nothing about one of them', async () => {
        const { describeElements } = await import('../../assets/js/3d/ifc-engine/rag/rag-index.js');
        const texts = describeElements(['Okno', 'Zeď', 'Krov', 'Základ'].map((name, i) => ({
            ifcType: 'IFCWALL', name, properties: [['Část', 'Architektura'], ['Poznámka', `druh ${'abcd'[i]}`], ['Kód', 'P1']]
        })));
        expect(texts[0]).toBe('wall, Okno, Poznámka: druh a');
    });
});

describe('3D viewer: elements with the same GUID', () => {
    it('stay in the model both', async () => {
        const { IfcEngine } = await import('../../assets/js/3d/ifc-engine/index.js');
        const engine = new IfcEngine({});
        await engine.loadIfc(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'A',$,$,$,$,$,$);
#2=IFCWALL('0000000000000000000001',$,'B',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;`, { name: 'x.ifc' });
        expect(engine.search({}).map(item => item.name).sort().join()).toBe('A,B');
    });
});
