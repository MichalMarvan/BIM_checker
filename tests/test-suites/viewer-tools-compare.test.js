/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// Tools of the 3D viewer that compute something: clashes, comparison of versions, construction progress.

describe('3D viewer tools: clashes', () => {
    let THREE, detectClashes;
    beforeEach(async () => {
        THREE = await import('three');
        ({ detectClashes } = await import('../../assets/js/3d/ifc-engine/viewer/clash-detector.js'));
    });
    const box = (size, at, turn = 0) => new THREE.BoxGeometry(...size).rotateY(turn).translate(...at);
    /** parts: [geometry, type?] in metres; expressId is the position from 1. */
    const viewerOf = (...parts) => {
        const meshes = parts.map(([geometry, ifcType = 'IFCWALL'], i) => {
            const mesh = new THREE.Mesh(geometry);
            mesh.userData = { modelId: 'm', expressId: i + 1, ifcType };
            return mesh;
        });
        return { _models: new Map([['m', { meshes }]]) };
    };
    const wall = () => [box([4, 3, 0.3], [0, 1.5, 0])];
    const run = async (viewer, options) => (await detectClashes(viewer, options)).clashes;

    it('a pipe through a wall is a clash as deep as the pipe is thick', async () => {
        const pipe = new THREE.CylinderGeometry(0.05, 0.05, 2, 24).rotateX(Math.PI / 2).translate(0.5, 1, 0);
        const [clash, ...more] = await run(viewerOf(wall(), [pipe, 'IFCPIPESEGMENT']));
        expect(more.length).toBe(0);
        expect(clash.type).toBe('hard');
        expect(clash.overlap > 85 && clash.overlap < 101).toBe(true);
        expect(Math.hypot(clash.point[0] - 0.5, clash.point[1] - 1) < 0.05).toBe(true);
    });

    it('a pipe that only ends inside a wall is a clash', async () => {
        const pipe = new THREE.CylinderGeometry(0.05, 0.05, 1, 24).rotateX(Math.PI / 2).translate(0, 1, 0.55);
        const [clash] = await run(viewerOf(wall(), [pipe]));
        expect(clash.overlap > 60 && clash.overlap < 101).toBe(true);
    });

    it('touching elements do not clash', async () => {
        expect((await run(viewerOf(wall(), [box([4, 0.2, 4], [0, -0.1, 0]), 'IFCSLAB']))).length).toBe(0);
        const turned = [box([1, 1, 1], [0, 0, 0], 0.5), 'IFCWALL'];
        const beside = [box([1, 1, 1], [Math.cos(0.5), 0, -Math.sin(0.5)], 0.5), 'IFCSLAB'];
        expect((await run(viewerOf(turned, beside))).length).toBe(0);
    });

    it('boxes around elements overlapping is not enough', async () => {
        const slanted = [box([4, 0.2, 0.2], [0, 0, 0], Math.PI / 4)];
        expect((await run(viewerOf(slanted, [box([0.5, 0.5, 0.5], [1, 0, 1]), 'IFCCOLUMN']))).length).toBe(0);
    });

    it('an element completely inside another one is a clash', async () => {
        const [clash] = await run(viewerOf([box([2, 2, 2], [0, 0, 0])], [box([0.2, 0.3, 0.4], [0.3, 0, 0]), 'IFCCOLUMN']));
        expect(Math.round(clash.overlap)).toBe(200);
    });

    it('a small overlap is left out by the tolerance', async () => {
        const viewer = () => viewerOf(wall(), [box([4, 0.2, 4], [0, -0.08, 0]), 'IFCSLAB']);
        expect((await run(viewer(), { toleranceMm: 30 })).length).toBe(0);
        expect((await run(viewer(), { toleranceMm: 5 })).length).toBe(1);
    });

    it('too small a gap is found only when asked for', async () => {
        const viewer = () => viewerOf(wall(), [box([1, 1, 0.2], [0, 1, 0.3])]);
        expect((await run(viewer())).length).toBe(0);
        const [clash] = await run(viewer(), { clearanceMm: 100 });
        expect(clash.type).toBe('clearance');
        expect(Math.round(clash.distance)).toBe(50);
    });

    it('the same element twice is a duplicate, not a clash', async () => {
        const found = await run(viewerOf(wall(), wall()));
        expect(found.map(c => c.type).join()).toBe('duplicate');
    });

    it('compares only the chosen groups and leaves spaces out', async () => {
        const viewer = viewerOf(wall(), [box([1, 1, 1], [0, 1, 0]), 'IFCSLAB'], [box([5, 5, 5], [0, 1, 0]), 'IFCSPACE']);
        expect((await run(viewer)).length).toBe(1);
        const item = expressId => [{ modelId: 'm', expressId }];
        expect((await run(viewer, { a: item(1), b: item(1) })).length).toBe(0);
        expect((await run(viewer, { a: item(3), b: item(1) })).length).toBe(1);
    });

    it('an open surface has no inside', async () => {
        const open = new THREE.BoxGeometry(3, 3, 3).toNonIndexed();
        const triangles = open.getAttribute('position').array;
        open.setAttribute('position', new THREE.BufferAttribute(triangles.slice(3 * 18), 3));   // without two sides
        open.deleteAttribute('normal');
        open.deleteAttribute('uv');
        expect((await run(viewerOf([open], [box([1, 1, 1], [0.2, 0.1, 0]), 'IFCCOLUMN']))).length).toBe(0);
    });

    it('can be stopped', async () => {
        const stop = new AbortController();
        stop.abort();
        expect((await detectClashes(viewerOf(wall(), [box([1, 1, 1], [0, 1, 0])]), { signal: stop.signal })).stats.stopped).toBe(true);
    });
});

describe('3D viewer tools: comparison of versions', () => {
    const file = (walls, storeys = '') => `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);
#3=IFCBUILDINGSTOREY('0000000000000000000003',$,'1NP',$,$,$,$,$,.ELEMENT.,0.);
#9=IFCBUILDINGSTOREY('0000000000000000000009',$,'2NP',$,$,$,$,$,.ELEMENT.,3.);
#11=IFCRELAGGREGATES('0000000000000000000011',$,$,$,#1,(#3,#9));
${walls}
ENDSEC;
END-ISO-10303-21;`;
    const wall = (id, name, storey = 3, fire = 'EI30') => `#${id}=IFCWALL('00000000000000000000${id}',$,'${name}',$,$,$,$,$,$);
#${id}1=IFCRELCONTAINEDINSPATIALSTRUCTURE('000000000000000000${id}11',$,$,$,(#${id}),#${storey});
#${id}2=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('${fire}'),$);
#${id}3=IFCPROPERTYSET('000000000000000000${id}13',$,'Pset_WallCommon',$,(#${id}2));
#${id}4=IFCRELDEFINESBYPROPERTIES('000000000000000000${id}14',$,$,$,(#${id}),#${id}3);`;
    const compare = async (first, second, sizes) => {
        const { IfcEngine } = await import('../../assets/js/3d/ifc-engine/index.js');
        const engine = new IfcEngine({});
        const a = await engine.loadIfc(file(first), { name: 'a.ifc' });
        const b = await engine.loadIfc(file(second), { name: 'b.ifc' });
        if (sizes) {
            engine._viewer = { elementBoxes: id => new Map([[40, { min: { x: 0, y: 0, z: 0 }, max: sizes[id === a ? 0 : 1] }]]) };
        }
        return engine.computeDiff(a, b);
    };

    it('sorts elements into added, removed, changed and same', async () => {
        const diff = await compare(`${wall(40, 'A')}\n${wall(41, 'B')}\n${wall(42, 'C')}`, `${wall(40, 'A')}\n${wall(42, 'C2')}\n${wall(43, 'D')}`);
        expect(diff.added.map(e => e.name).join()).toBe('D');
        expect(diff.removed.map(e => e.name).join()).toBe('B');
        expect(diff.changed.map(e => e.v2.name).join()).toBe('C2');
        expect(diff.same.filter(e => e.ifcType === 'IFCWALL').length).toBe(1);
    });

    it('says what has changed: name, storey, property', async () => {
        const { changed } = await compare(wall(40, 'A'), wall(40, 'B', 9, 'EI60'));
        expect(changed.length).toBe(1);
        expect(changed[0].changes.map(c => `${c.kind} ${c.name || ''} ${c.from}>${c.to}`).join('|')).toBe('attribute Name A>B|storey  1NP>2NP|property Pset_WallCommon.FireRating EI30>EI60');
    });

    it('an element with a new GUID is still the same one when it did not move', async () => {
        const renumbered = wall(40, 'A').replace("('0000000000000000000040'", "('0000000000000000000077'");
        const at = x => ({ x, y: 1, z: 1 });
        expect((await compare(wall(40, 'A'), renumbered, [at(1), at(1)])).added.length).toBe(0);
        const moved = await compare(wall(40, 'A'), renumbered, [at(1), at(9)]);
        expect([moved.added.length, moved.removed.length, moved.changed.length].join()).toBe('1,1,0');
    });

    it('notices another size', async () => {
        const { changed } = await compare(wall(40, 'A'), wall(40, 'A'), [{ x: 1, y: 2, z: 3 }, { x: 1, y: 2.5, z: 3 }]);
        expect(changed[0].changes.map(c => c.kind).join()).toBe('shape');
    });
});

describe('3D viewer tools: construction progress', () => {
    let schedule;
    beforeEach(async () => {
        schedule = await import('../../assets/js/3d/ifc-engine/schedule/timeline-engine.js');
    });
    const GUID = '2O2Fr$t4X7Zf8NOew3FLOH';

    it('a task is in progress on its last day and done the day after', () => {
        const task = { start: '2026-03-01', end: '2026-03-05' };
        expect(['2026-02-28', '2026-03-01', '2026-03-05', '2026-03-06'].map(day => schedule.taskStatusAt(task, day)).join()).toBe('not-started,in-progress,in-progress,completed');
    });

    it('elements can be named by GUID, type or storey', () => {
        const engine = {
            search: () => [{ modelId: 'm', expressId: 1, ifcType: 'IFCWALL', guid: GUID }, { modelId: 'm', expressId: 2, ifcType: 'IFCSLAB', guid: 'x' }, { modelId: 'm', expressId: 3, ifcType: 'IFCDOOR', guid: 'y' }],
            storeyNames: () => new Map([['m|3', '2. NP']])
        };
        const found = schedule.resolveElements(engine, { tasks: [{ elements: [GUID] }, { elements: ['IfcSlab', 'storey:2. np'] }, { elements: [] }] });
        expect(found.map(items => items.map(i => i.expressId).join()).join('|')).toBe('1|2,3|');
    });

    it('CSV understands Czech and English headings and survives a round trip', async () => {
        const { parseScheduleCsv, writeScheduleCsv } = await import('../../assets/js/3d/ifc-engine/schedule/csv-parser.js');
        const czech = parseScheduleCsv(`Název;Začátek;Konec;Prvky\nZáklady;1.3.2026;5.3.2026;${GUID};\n"Stěny";2026-03-06;2026-03-20;"storey:1NP;IfcWall"`);
        expect(czech.tasks.map(t => `${t.name} ${t.start} ${t.end} ${t.elements.join('+')}`).join('|')).toBe(`Základy 2026-03-01 2026-03-05 ${GUID}|Stěny 2026-03-06 2026-03-20 storey:1NP+IfcWall`);
        expect(parseScheduleCsv(writeScheduleCsv(czech)).tasks.map(t => t.elements)).toEqual(czech.tasks.map(t => t.elements));
        expect(parseScheduleCsv('id,name,start,end\n1,A,2026-01-01,2026-01-02').tasks.length).toBe(1);
    });

    it('a schedule in the model brings its elements', async () => {
        const { IfcEngine } = await import('../../assets/js/3d/ifc-engine/index.js');
        const engine = new IfcEngine({});
        const id = await engine.loadIfc(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCWALL('${GUID}',$,'A',$,$,$,$,$,$);
#2=IFCWORKSCHEDULE('0000000000000000000002',$,'Plan',$,$,$,'2026-01-01',$,$,$,$,'2026-01-01',$,$);
#3=IFCTASKTIME($,$,$,$,$,'2026-03-01T00:00:00','2026-03-05T00:00:00',$,$,$,$,$,$,$,$,$,$,$,$,$);
#4=IFCTASK('0000000000000000000004',$,'Zdi',$,$,$,$,$,$,.F.,$,#3,$);
#5=IFCRELASSIGNSTOCONTROL('0000000000000000000005',$,$,$,(#4),$,#2);
#6=IFCRELASSIGNSTOPRODUCT('0000000000000000000006',$,$,$,(#4),$,#1);
ENDSEC;
END-ISO-10303-21;`, { name: 'x.ifc' });
        const found = engine.parseIfcWorkSchedule(id, 2);
        expect(found.tasks.map(t => `${t.name} ${t.start} ${t.end} ${t.elements}`).join()).toBe(`Zdi 2026-03-01 2026-03-05 ${GUID}`);
    });
});
