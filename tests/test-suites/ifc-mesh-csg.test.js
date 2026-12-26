/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// Openings (IfcRelVoidsElement) and general boolean results. Volumes are hand-computed.
describe('IFC openings and general booleans', () => {
    let buildEntityGeometry, parseStepText, EntityIndex;
    beforeEach(async () => {
        ({ buildEntityGeometry } = await import('../../assets/js/3d/ifc-engine/geometry/geometry-core.js'));
        ({ parseStepText } = await import('../../assets/js/3d/ifc-engine/parser/step-parser.js'));
        ({ EntityIndex } = await import('../../assets/js/3d/ifc-engine/parser/entity-index.js'));
    });

    let nextId;
    const lines = [];
    const add = text => {
        const id = nextId++;
        lines.push(`#${id}=${text};`);
        return `#${id}`;
    };
    const point = p => add(`IFCCARTESIANPOINT((${p.map(v => v.toFixed(6)).join(',')}))`);
    const placement = (p, axis = [0, 0, 1], ref = [1, 0, 0]) =>
        add(`IFCAXIS2PLACEMENT3D(${point(p)},${add(`IFCDIRECTION((${axis.join('.,')}.))`)},${add(`IFCDIRECTION((${ref.join('.,')}.))`)})`);
    // Box with min corner `p` and the given size.
    const box = (p, [x, y, z]) => add(`IFCEXTRUDEDAREASOLID(${add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${x}.,${y}.)`.replace(/(\d\.\d+)\./g, '$1'))},${placement([p[0] + x / 2, p[1] + y / 2, p[2]])},${add('IFCDIRECTION((0.,0.,1.))')},${Number(z).toFixed(4)})`);
    const cylinder = (p, radius, depth, axis) => add(`IFCRIGHTCIRCULARCYLINDER(${placement(p, axis, axis[2] ? [1, 0, 0] : [0, 0, 1])},${depth.toFixed(4)},${radius.toFixed(4)})`);
    const boolean = (operator, a, b) => add(`IFCBOOLEANRESULT(.${operator}.,${a},${b})`);
    function product(type, items, at = [0, 0, 0], identifier = 'Body') {
        const representation = add(`IFCSHAPEREPRESENTATION($,'${identifier}','Mixed',(${items.join(',')}))`);
        const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${representation}))`);
        return add(`${type}('g${nextId}',$,$,$,$,${add(`IFCLOCALPLACEMENT($,${placement(at)})`)},${shape},$)`);
    }
    const voids = (host, opening) => add(`IFCRELVOIDSELEMENT('r${nextId}',$,$,$,${host},${opening})`);
    const start = () => {
        nextId = 1;
        lines.length = 0;
    };
    function build(ref) {
        const parsed = parseStepText(`ISO-10303-21; HEADER; FILE_SCHEMA(('IFC4')); ENDSEC; DATA; ${lines.join('\n')} ENDSEC; END-ISO-10303-21;`);
        return buildEntityGeometry(new EntityIndex(parsed.entities), Number(ref.slice(1)));
    }
    function mesh(item) {
        const g = item.bufferGeometry;
        const p = g.attributes.position.array;
        const index = g.index ? Array.from(g.index.array) : Array.from({ length: p.length / 3 }, (_, i) => i);
        return { p, index };
    }
    function volume(result) {
        let total = 0;
        for (const item of result.items) {
            const { p, index } = mesh(item);
            for (let i = 0; i < index.length; i += 3) {
                const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
                total += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
            }
        }
        return total / 6;
    }
    // Directed edges must cancel out: no cracks and no T-junctions.
    function openEdges(result) {
        let open = 0;
        for (const item of result.items) {
            const { p, index } = mesh(item);
            const key = i => [0, 1, 2].map(k => Math.round(p[i * 3 + k] * 2e3)).join();
            const edges = new Map();
            for (let i = 0; i < index.length; i += 3) {
                for (let k = 0; k < 3; k++) {
                    const a = key(index[i + k]), b = key(index[i + (k + 1) % 3]);
                    if (a === b) continue;
                    edges.set(`${a}|${b}`, (edges.get(`${a}|${b}`) || 0) + 1);
                }
            }
            for (const [name, count] of edges) if ((edges.get(name.split('|').reverse().join('|')) || 0) !== count) open++;
        }
        return open;
    }
    const near = (actual, expected, tolerance = 1e-3) => {
        if (Math.abs(actual - expected) > tolerance * Math.max(1, Math.abs(expected))) throw new Error(`Expected ${expected} but got ${actual}`);
    };

    it('cuts a window out of a wall', () => {
        start();
        const wall = product('IFCWALL', [box([0, 0, 0], [10, 1, 3])]);
        voids(wall, product('IFCOPENINGELEMENT', [box([4, -1, 1], [2, 3, 1])]));
        const result = build(wall);
        near(volume(result), 30 - 2);
        expect(openEdges(result)).toBe(0);
        expect(result.diagnostics.exactBooleanDifferenceCount).toBe(1);
    });

    it('cuts an opening exactly as thick as the wall', () => {
        start();
        const wall = product('IFCWALL', [box([0, 0, 0], [10, 1, 3])]);
        voids(wall, product('IFCOPENINGELEMENT', [box([4, 0, 0], [2, 1, 2])]));
        const result = build(wall);
        near(volume(result), 30 - 4);
        expect(openEdges(result)).toBe(0);
    });

    it('cuts several, overlapping and recessed openings', () => {
        start();
        const wall = product('IFCWALL', [box([0, 0, 0], [10, 1, 3])]);
        voids(wall, product('IFCOPENINGELEMENT', [box([1, -1, 1], [2, 3, 1])]));
        voids(wall, product('IFCOPENINGELEMENT', [box([2, -1, 1], [2, 3, 1])]));
        voids(wall, product('IFCOPENINGELEMENT', [box([6, 0.5, 1], [1, 1, 1])]));
        const result = build(wall);
        near(volume(result), 30 - 3 - 0.5);
        expect(openEdges(result)).toBe(0);
    });

    it('cuts a round opening', () => {
        start();
        const wall = product('IFCWALL', [box([0, 0, 0], [10, 1, 3])]);
        voids(wall, product('IFCOPENINGELEMENT', [cylinder([5, -1, 1.5], 0.5, 3, [0, 1, 0])]));
        const result = build(wall);
        near(volume(result), 30 - Math.PI * 0.25, 2e-3);
        expect(openEdges(result)).toBe(0);
    });

    it('respects the placements of both elements far from the origin', () => {
        start();
        const at = [-740000, -1040000, 250];
        const wall = product('IFCWALL', [box([0, 0, 0], [10, 1, 3])], at);
        voids(wall, product('IFCOPENINGELEMENT', [box([0, -1, 0], [2, 3, 1])], [at[0] + 4, at[1], at[2] + 1]));
        const result = build(wall);
        near(volume(result), 28);
        expect(openEdges(result)).toBe(0);
    });

    it('leaves the element alone when the opening misses it or is only a reference', () => {
        start();
        const wall = product('IFCWALL', [box([0, 0, 0], [10, 1, 3])]);
        voids(wall, product('IFCOPENINGELEMENT', [box([20, 0, 0], [2, 1, 2])]));
        voids(wall, product('IFCOPENINGELEMENT', [box([4, 0, 0], [2, 1, 2])], [0, 0, 0], 'Reference'));
        near(volume(build(wall)), 30);
    });

    it('does not shave slivers off a hole the body already has', () => {
        start();
        const circle = add(`IFCCIRCLE(${add(`IFCAXIS2PLACEMENT2D(${add('IFCCARTESIANPOINT((5.,1.5))')},$)`)},0.5)`);
        const ring = add(`IFCTRIMMEDCURVE(${circle},(IFCPARAMETERVALUE(0.1)),(IFCPARAMETERVALUE(6.383185)),.T.,.PARAMETER.)`);
        const outline = add(`IFCPOLYLINE((${[[0, 0], [10, 0], [10, 3], [0, 3], [0, 0]].map(p => add(`IFCCARTESIANPOINT((${p.map(v => v.toFixed(1)).join(',')}))`)).join(',')}))`);
        const profile = add(`IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,${outline},(${ring}))`);
        const slab = product('IFCSLAB', [add(`IFCEXTRUDEDAREASOLID(${profile},$,${add('IFCDIRECTION((0.,0.,1.))')},1.)`)]);
        const before = mesh(build(slab).items[0]).index.length;
        voids(slab, product('IFCOPENINGELEMENT', [cylinder([5, 1.5, -1], 0.5, 3, [0, 0, 1])]));
        expect(mesh(build(slab).items[0]).index.length).toBe(before);
    });

    it('the opening that swallows the element leaves nothing', () => {
        start();
        const wall = product('IFCWALL', [box([0, 0, 0], [1, 1, 1])]);
        voids(wall, product('IFCOPENINGELEMENT', [box([-1, -1, -1], [3, 3, 3])]));
        expect(build(wall).items.length).toBe(0);
    });

    for (const [operator, expected] of [['UNION', 8 + 8 - 1], ['INTERSECTION', 1], ['DIFFERENCE', 7]]) {
        it(`evaluates ${operator} of two boxes`, () => {
            start();
            const a = add(`IFCBLOCK(${placement([0, 0, 0])},2.,2.,2.)`);
            const b = add(`IFCBLOCK(${placement([1, 1, 1])},2.,2.,2.)`);
            const result = build(product('IFCMEMBER', [boolean(operator, a, b)]));
            near(volume(result), expected);
            expect(openEdges(result)).toBe(0);
            expect(result.diagnostics.fallbackGeometryCount).toBe(0);
        });
    }

    it('evaluates a nested CSG tree', () => {
        start();
        const a = add(`IFCBLOCK(${placement([0, 0, 0])},4.,4.,2.)`);
        const b = add(`IFCBLOCK(${placement([1, 1, 1])},2.,2.,2.)`);
        const tree = boolean('DIFFERENCE', boolean('DIFFERENCE', a, b), cylinder([2, 2, -1], 0.5, 3, [0, 0, 1]));
        const result = build(product('IFCMEMBER', [add(`IFCCSGSOLID(${tree})`)]));
        near(volume(result), 32 - 4 - Math.PI * 0.25, 2e-3);
        expect(openEdges(result)).toBe(0);
        expect(result.diagnostics.fallbackGeometryCount).toBe(0);
    });

    it('clips with a half space bounded by a non-convex polygon', () => {
        start();
        const body = add(`IFCBLOCK(${placement([0, 0, 0])},4.,4.,2.)`);
        // L-shaped boundary of area 3, removes everything above z = 1.
        const corners = [[1, 1], [3, 1], [3, 2], [2, 2], [2, 3], [1, 3], [1, 1]].map(p => add(`IFCCARTESIANPOINT((${p[0]}.,${p[1]}.))`));
        const half = add(`IFCPOLYGONALBOUNDEDHALFSPACE(${add(`IFCPLANE(${placement([0, 0, 1])})`)},.F.,${placement([0, 0, 0])},${add(`IFCPOLYLINE((${corners.join(',')}))`)})`);
        const result = build(product('IFCMEMBER', [add(`IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,${body},${half})`)]));
        near(volume(result), 32 - 3);
        expect(openEdges(result)).toBe(0);
        expect(result.diagnostics.fallbackGeometryCount).toBe(0);
    });
});
