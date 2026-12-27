/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
describe('IFC brep: splines, voids, collapsed sides and missing seams', () => {
    const W = Math.SQRT1_2;
    let api, parseStepText, EntityIndex;

    beforeEach(async () => {
        api = await import('../../assets/js/3d/ifc-engine/geometry/advanced-brep.js');
        ({ parseStepText } = await import('../../assets/js/3d/ifc-engine/parser/step-parser.js'));
        ({ EntityIndex } = await import('../../assets/js/3d/ifc-engine/parser/entity-index.js'));
    });

    /** STEP writer; every method returns the reference of the new entity. */
    function model() {
        let next = 1, text = '';
        const add = (type, params) => {
            text += `#${next}=${type}(${params});\n`;
            return `#${next++}`;
        };
        const f = {
            add,
            list: items => `(${items.join(',')})`,
            point: p => add('IFCCARTESIANPOINT', `(${p.join(',')})`),
            direction: d => add('IFCDIRECTION', `(${d.join(',')})`),
            placement: (o = [0, 0, 0], z = [0, 0, 1], x = [1, 0, 0]) => add('IFCAXIS2PLACEMENT3D', `${f.point(o)},${f.direction(z)},${f.direction(x)}`),
            vertex: p => add('IFCVERTEXPOINT', f.point(p)),
            edge: (a, b, curve, sense = '.T.') => add('IFCEDGECURVE', `${a},${b},${curve},${sense}`),
            line: (a, b) => add('IFCPOLYLINE', f.list([f.point(a), f.point(b)])),
            circle: (r, ...at) => add('IFCCIRCLE', `${f.placement(...at)},${r}`),
            loop: edges => add('IFCEDGELOOP', f.list(edges.map(([edge, sense = '.T.']) => add('IFCORIENTEDEDGE', `*,*,${edge},${sense}`)))),
            face: (surface, loops, sense = '.T.') => add('IFCADVANCEDFACE',
                `${f.list(loops.map((loop, i) => add(i ? 'IFCFACEBOUND' : 'IFCFACEOUTERBOUND', `${loop},.T.`)))},${surface},${sense}`),
            shell: faces => add('IFCCLOSEDSHELL', f.list(faces)),
            brep: faces => add('IFCADVANCEDBREP', f.shell(faces)),
            build: (id, name = 'advancedBrepToGeometry') => {
                const parsed = parseStepText(`ISO-10303-21; HEADER; FILE_SCHEMA(('IFC4')); ENDSEC; DATA; ${text} ENDSEC; END-ISO-10303-21;`);
                return api[name](new EntityIndex(parsed.entities), Number(id.slice(1)));
            }
        };
        return f;
    }

    function measure(g) {
        const p = g.attributes.position, ix = g.index.array, edges = new Map(), corners = new Map();
        // Vertices on creases are doubled because of their normals.
        const corner = i => {
            const key = [p.getX(i), p.getY(i), p.getZ(i)].map(v => v.toFixed(5)).join('|');
            return corners.get(key) ?? corners.set(key, corners.size).size - 1;
        };
        let volume = 0, area = 0;
        for (let i = 0; i < ix.length; i += 3) {
            const [a, b, c] = [0, 1, 2].map(k => [p.getX(ix[i + k]), p.getY(ix[i + k]), p.getZ(ix[i + k])]);
            const u = b.map((v, k) => v - a[k]), v = c.map((w, k) => w - a[k]);
            const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            volume += (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6;
            area += Math.hypot(...n) / 2;
            for (let k = 0; k < 3; k++) {
                const q = corner(ix[i + k]), r = corner(ix[i + (k + 1) % 3]);
                edges.set(`${q}|${r}`, (edges.get(`${q}|${r}`) || 0) + 1);
            }
        }
        const open = [...edges].filter(([key, count]) => edges.get(key.split('|').reverse().join('|')) !== count).length;
        return { volume, area, open };
    }
    const near = (value, expected, relative) => {
        if (!(Math.abs(value - expected) <= Math.abs(expected) * relative)) {
            throw new Error(`Expected ${expected} ± ${relative * 100} %, got ${value}`);
        }
    };
    function whole(g) {
        expect(g !== null).toBe(true);
        expect(JSON.stringify(g.userData.advancedBrep.skippedFaces)).toBe('[]');
        const m = measure(g);
        expect(m.open).toBe(0);
        return m;
    }

    /** Cylinder r = 2, h = 5; the side is an exact rational spline, closed, without any mark that it is. */
    function splineCylinder(f, { seam = true } = {}) {
        const vertices = [0, 5].map(z => f.vertex([2, 0, z]));
        const circles = [0, 5].map((z, i) => f.edge(vertices[i], vertices[i], f.circle(2, [0, 0, z])));
        const around = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
        const controls = around.map(([x, y]) => f.list([0, 5].map(z => f.point([2 * x, 2 * y, z]))));
        const weights = around.map((_, i) => (i % 2 ? `(${W},${W})` : '(1.,1.)'));
        const side = f.add('IFCRATIONALBSPLINESURFACEWITHKNOTS',
            `2,1,${f.list(controls)},.UNSPECIFIED.,.U.,.U.,.U.,(3,2,2,2,3),(2,2),(0.,1.,2.,3.,4.),(0.,5.),.UNSPECIFIED.,${f.list(weights)}`);
        const line = f.edge(vertices[0], vertices[1], f.line([2, 0, 0], [2, 0, 5]));
        const bounds = seam
            ? [f.loop([[circles[0]], [line], [circles[1], '.F.'], [line, '.F.']])]
            : [f.loop([[circles[0]]]), f.loop([[circles[1], '.F.']])];
        return [
            f.face(side, bounds),
            f.face(f.add('IFCPLANE', f.placement([0, 0, 0])), [f.loop([[circles[0], '.F.']])], '.F.'),
            f.face(f.add('IFCPLANE', f.placement([0, 0, 5])), [f.loop([[circles[1]]])])
        ];
    }

    for (const seam of [true, false]) {
        it(`rational spline cylinder ${seam ? 'with' : 'without'} a seam is closed and has the right volume`, () => {
            const f = model();
            near(whole(f.build(f.brep(splineCylinder(f, { seam })))).volume, 20 * Math.PI, 0.003);
        });
    }

    it('cylindrical surface without a seam joins both circles', () => {
        const f = model(), faces = splineCylinder(f, { seam: false });
        const circles = [0, 5].map(z => {
            const v = f.vertex([2, 0, z]);
            return f.edge(v, v, f.circle(2, [0, 0, z]));
        });
        faces[0] = f.face(f.add('IFCCYLINDRICALSURFACE', `${f.placement()},2.`), [f.loop([[circles[0]]]), f.loop([[circles[1], '.F.']])]);
        near(whole(f.build(f.brep(faces))).volume, 20 * Math.PI, 0.003);
    });

    it('sphere from two halves reaches both poles', () => {
        const f = model(), south = f.vertex([0, 0, -2]), north = f.vertex([0, 0, 2]);
        const sphere = f.add('IFCSPHERICALSURFACE', `${f.placement()},2.`);
        const meridian = x => f.edge(south, north, f.add('IFCTRIMMEDCURVE',
            `${f.circle(2, [0, 0, 0], [0, -x, 0], [0, 0, -1])},(${f.point([0, 0, -2])}),(${f.point([0, 0, 2])}),.T.,.CARTESIAN.`));
        const right = meridian(1), left = meridian(-1);
        const faces = [
            f.face(sphere, [f.loop([[left, '.F.'], [right]])]),
            f.face(sphere, [f.loop([[right, '.F.'], [left]])])
        ];
        near(whole(f.build(f.brep(faces))).volume, 32 * Math.PI / 3, 0.005);
    });

    it('whole sphere may be given by one seam or by a single vertex', () => {
        for (const seam of [true, false]) {
            const f = model(), south = f.vertex([0, 0, -2]), north = f.vertex([0, 0, 2]);
            const half = f.edge(south, north, f.circle(2, [0, 0, 0], [0, -1, 0], [0, 0, -1]));
            const loop = seam ? f.loop([[half], [half, '.F.']]) : f.add('IFCVERTEXLOOP', south);
            const g = f.build(f.brep([f.face(f.add('IFCSPHERICALSURFACE', `${f.placement()},2.`), [loop])]));
            near(whole(g).volume, 32 * Math.PI / 3, 0.005);
        }
    });

    it('hemisphere is closed by the pole on the side of the face', () => {
        for (const up of [true, false]) {
            const f = model(), v = f.vertex([2, 0, 0]), equator = f.edge(v, v, f.circle(2));
            const faces = [
                f.face(f.add('IFCSPHERICALSURFACE', `${f.placement()},2.`), [f.loop([[equator, up ? '.T.' : '.F.']])]),
                f.face(f.add('IFCPLANE', f.placement()), [f.loop([[equator, up ? '.F.' : '.T.']])], up ? '.F.' : '.T.')
            ];
            const g = f.build(f.brep(faces));
            near(whole(g).volume, 16 * Math.PI / 3, 0.005);
            const z = g.userData.localOrigin[2];
            near(z, up ? 1 : -1, 1e-3);
        }
    });

    it('spline patch with a collapsed side is a triangle', () => {
        const f = model(), [a, b, top] = [[0, 0, 0], [4, 0, 0], [0, 3, 0]];
        const controls = f.list([f.list([f.point(a), f.point(top)]), f.list([f.point(b), f.point(top)])]);
        const s = f.add('IFCBSPLINESURFACEWITHKNOTS', `1,1,${controls},.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.`);
        const [va, vb, vt] = [a, b, top].map(f.vertex);
        const loop = f.loop([[f.edge(va, vb, f.line(a, b))], [f.edge(vb, vt, f.line(b, top))], [f.edge(vt, va, f.line(top, a))]]);
        near(measure(f.build(f.brep([f.face(s, [loop])]))).area, 6, 1e-6);
    });

    it('edge given only by a parameter curve lies on its surface', () => {
        const f = model(), faces = splineCylinder(f), v = f.vertex([2, 0, 5]);
        const cylinder = f.add('IFCCYLINDRICALSURFACE', `${f.placement()},2.`);
        const flat = f.add('IFCPOLYLINE', f.list([f.point([0, 5]), f.point([2 * Math.PI, 5])]));
        const top = f.edge(v, v, f.add('IFCPCURVE', `${cylinder},${flat}`));
        faces[2] = f.face(f.add('IFCPLANE', f.placement([0, 0, 5])), [f.loop([[top]])]);
        const g = f.build(f.brep(faces));
        expect(g.userData.advancedBrep.partial).toBe(false);
        near(measure(g).volume, 20 * Math.PI, 0.003);
    });

    it('swept surface keeps the corners of its profile', () => {
        const f = model();
        const profile = f.add('IFCARBITRARYOPENPROFILEDEF', `.CURVE.,$,${f.add('IFCPOLYLINE', f.list([[0, 0], [1, 1], [3, 0]].map(f.point)))}`);
        const s = f.add('IFCSURFACEOFLINEAREXTRUSION', `${profile},${f.placement()},${f.direction([0, 0, 1])},2.`);
        const g = f.build(s, 'boundedSurfaceToGeometry');
        near(measure(g).area, 2 * (Math.SQRT2 + Math.sqrt(5)), 1e-6);
    });

    function box(f, from, to) {
        const p = [0, 1, 2, 3, 4, 5, 6, 7].map(i => [0, 1, 2].map(k => (i >> k & 1 ? to[k] : from[k])));
        return [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].map(ids =>
            f.add('IFCFACE', `(${f.add('IFCFACEOUTERBOUND', `${f.add('IFCPOLYLOOP', f.list(ids.map(i => f.point(p[i]))))},.T.`)})`));
    }

    it('twisted patch is divided although its sides and rulings are straight', () => {
        // Square prism turned by 60° at the top; the sides are ruled surfaces, volume = 1 - 1/6.
        const f = model(), ring = (z, turn) => [0, 1, 2, 3].map(i => {
            const angle = (i + 0.5) * Math.PI / 2 + turn;
            return [Math.SQRT1_2 * Math.cos(angle), Math.SQRT1_2 * Math.sin(angle), z];
        });
        const low = ring(0, 0), high = ring(1, Math.PI / 3), join = (a, b) => f.edge(f.vertex(a), f.vertex(b), f.line(a, b));
        const faces = low.map((a, i) => {
            const k = (i + 1) % 4, [b, c, d] = [low[k], high[k], high[i]];
            const s = f.add('IFCBSPLINESURFACEWITHKNOTS', `1,1,${f.list([[a, d], [b, c]].map(row => f.list(row.map(f.point))))
            },.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.`);
            return f.face(s, [f.loop([[join(a, b)], [join(b, c)], [join(c, d)], [join(d, a)]])]);
        });
        const lid = (points, z, sense) => f.face(f.add('IFCPLANE', f.placement([0, 0, z])),
            [f.loop(points.map((p, i) => [join(p, points[(i + 1) % 4])]))], sense);
        faces.push(lid([...low].reverse(), 0, '.F.'), lid(high, 1, '.T.'));
        // The straight sides are divided on the patches only, so their edges do not pair up.
        const g = f.build(f.brep(faces));
        expect(g.userData.advancedBrep.partial).toBe(false);
        near(measure(g).volume, 5 / 6, 0.003);
    });

    it('axis of a revolved surface may be given in the coordinates of the face', () => {
        for (const placed of [true, false]) {
            const f = model(), faces = splineCylinder(f);
            const profile = f.add('IFCARBITRARYOPENPROFILEDEF', `.CURVE.,$,${f.line([0, 0], [5, 0])}`);
            // Profile x runs up along the side of the cylinder, its origin lies at (2, 0, 0).
            const at = f.placement([2, 0, 0], [0, 1, 0], [0, 0, 1]);
            const axis = f.add('IFCAXIS1PLACEMENT', placed
                ? `${f.point([0, -2, 0])},${f.direction([1, 0, 0])}` : `${f.point([0, 0, 0])},${f.direction([0, 0, 1])}`);
            const vertices = [0, 5].map(z => f.vertex([2, 0, z]));
            const circles = [0, 5].map((z, i) => f.edge(vertices[i], vertices[i], f.circle(2, [0, 0, z])));
            const line = f.edge(vertices[0], vertices[1], f.line([2, 0, 0], [2, 0, 5]));
            faces[0] = f.face(f.add('IFCSURFACEOFREVOLUTION', `${profile},${at},${axis}`),
                [f.loop([[circles[0]], [line], [circles[1], '.F.'], [line, '.F.']])]);
            near(whole(f.build(f.brep(faces))).volume, 20 * Math.PI, 0.003);
        }
    });

    it('void is taken out of the volume whichever way its faces are turned', () => {
        for (const type of ['IFCFACETEDBREPWITHVOIDS', 'IFCADVANCEDBREPWITHVOIDS']) {
            const f = model(), hole = f.shell(box(f, [1, 1, 1], [2, 2, 2]));
            const g = f.build(f.add(type, `${f.shell(box(f, [0, 0, 0], [4, 4, 4]))},(${hole})`));
            near(whole(g).volume, 63, 1e-6);
        }
    });

    it('bounded plane and trimmed surface are drawn as items', () => {
        const f = model(), plane = f.add('IFCPLANE', f.placement([5, 5, 5], [0, 1, 0]));
        const square = (a, b) => f.add('IFCPOLYLINE', f.list([[a, a], [b, a], [b, b], [a, b], [a, a]].map(f.point)));
        const bounded = f.add('IFCCURVEBOUNDEDPLANE', `${plane},${square(0, 4)},(${square(1, 2)})`);
        near(measure(f.build(bounded, 'boundedSurfaceToGeometry')).area, 15, 1e-6);
        const cylinder = f.add('IFCCYLINDRICALSURFACE', `${f.placement()},2.`);
        const quarter = f.add('IFCRECTANGULARTRIMMEDSURFACE', `${cylinder},0.,0.,${Math.PI / 2},3.,.T.,.T.`);
        near(measure(f.build(quarter, 'boundedSurfaceToGeometry')).area, 3 * Math.PI, 0.003);
    });
});
