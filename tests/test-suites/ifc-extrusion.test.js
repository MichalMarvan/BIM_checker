/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// Extrusion direction, profile outlines and extruded differences. Volumes are hand-computed.
describe('IFC extrusions and profiles', () => {
    let buildEntityGeometry, parseStepText, EntityIndex;
    beforeEach(async () => {
        ({ buildEntityGeometry } = await import('../../assets/js/3d/ifc-engine/geometry/geometry-core.js'));
        ({ parseStepText } = await import('../../assets/js/3d/ifc-engine/parser/step-parser.js'));
        ({ EntityIndex } = await import('../../assets/js/3d/ifc-engine/parser/entity-index.js'));
    });

    // `solid` defines #100 and what it needs, #1 to #9 are taken.
    function measure(solid) {
        const text = `ISO-10303-21; HEADER; FILE_SCHEMA(('IFC4')); ENDSEC; DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#100));
#4=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));
#5=IFCMEMBER('m',$,$,$,$,$,#4,$);
${solid} ENDSEC; END-ISO-10303-21;`;
        const { items } = buildEntityGeometry(new EntityIndex(parseStepText(text).entities), 5);
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        let volume = 0;
        for (const { bufferGeometry: g } of items) {
            const origin = g.userData.localOrigin || [0, 0, 0];
            const p = g.attributes.position.array;
            for (let i = 0; i < p.length; i++) {
                min[i % 3] = Math.min(min[i % 3], p[i] + origin[i % 3]);
                max[i % 3] = Math.max(max[i % 3], p[i] + origin[i % 3]);
            }
            const index = g.index.array;
            for (let i = 0; i < index.length; i += 3) {
                const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
                volume += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
            }
        }
        return { min, max, volume };
    }
    const near = (actual, expected, tolerance = 1e-3) => {
        if (!(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)))) throw new Error(`Expected ${expected} but got ${actual}`);
    };
    const box = ({ min, max }, expectedMin, expectedMax) => [...min, ...max].forEach((v, i) => near(v, [...expectedMin, ...expectedMax][i]));
    // Profile #10 extruded by 1.
    const area = profile => measure(`${profile} #100=IFCEXTRUDEDAREASOLID(#10,$,#2,1.);`).volume;
    const plate = '#10=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#11); #11=IFCINDEXEDPOLYCURVE(#12,$,$); #12=IFCCARTESIANPOINTLIST2D(((0.,0.),(4.,0.),(4.,1.),(0.,1.)));';

    it('extruding downwards does not mirror the outline', () => {
        const result = measure(`${plate} #13=IFCDIRECTION((0.,0.,-1.)); #100=IFCEXTRUDEDAREASOLID(#10,$,#13,3.);`);
        box(result, [0, 0, -3], [4, 1, 0]);
        near(result.volume, 12);
    });

    it('a slanted extrusion shears the outline instead of turning it', () => {
        const result = measure(`${plate} #13=IFCDIRECTION((1.,0.,1.)); #100=IFCEXTRUDEDAREASOLID(#10,$,#13,${3 * Math.SQRT2});`);
        box(result, [0, 0, 0], [7, 1, 3]);
        near(result.volume, 12);
    });

    it('keeps the corner where an arc is followed by a line', () => {
        const r = Math.SQRT1_2;
        near(area(`#10=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#11);
#11=IFCINDEXEDPOLYCURVE(#12,(IFCARCINDEX((1,2,3)),IFCLINEINDEX((3,4)),IFCARCINDEX((4,5,6)),IFCLINEINDEX((6,1))),.F.);
#12=IFCCARTESIANPOINTLIST2D(((2.,0.),(${2 * r},${2 * r}),(0.,2.),(0.,1.),(${r},${r}),(1.,0.)));`), Math.PI * 0.75, 4e-3);
    });

    it('two half-circle arcs make a round enough circle', () => {
        near(area(`#10=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#11);
#11=IFCINDEXEDPOLYCURVE(#12,(IFCARCINDEX((1,2,3)),IFCARCINDEX((3,4,1))),.F.);
#12=IFCCARTESIANPOINTLIST2D(((-1.,0.),(0.,-1.),(1.,0.),(0.,1.)));`), Math.PI, 4e-3);
    });

    const corner = r => (4 - Math.PI) * r * r; // material missing in four rounded corners
    for (const [name, profile, expected] of [
        ['rounded rectangle', 'IFCROUNDEDRECTANGLEPROFILEDEF(.AREA.,$,$,4.,2.,0.5)', 8 - corner(0.5)],
        ['hollow rectangle', 'IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,$,4.,2.,0.25,0.25,0.5)', 8 - corner(0.5) - (3.5 * 1.5 - corner(0.25))],
        ['I shape', 'IFCISHAPEPROFILEDEF(.AREA.,$,$,4.,4.,0.5,0.5,0.5,$,$)', 4 + 1.5 + corner(0.5)],
        ['L shape', 'IFCLSHAPEPROFILEDEF(.AREA.,$,$,4.,3.,0.5,0.5,0.25,$)', 1.5 + 1.75 + corner(0.5) / 4 - corner(0.25) / 2],
        ['T shape', 'IFCTSHAPEPROFILEDEF(.AREA.,$,$,4.,4.,0.5,0.5,0.5,$,$,$,$)', 2 + 1.75 + corner(0.5) / 2],
        ['U shape', 'IFCUSHAPEPROFILEDEF(.AREA.,$,$,4.,3.,0.5,0.5,0.5,0.25,$)', 3 + 1.5 + corner(0.5) / 2 - corner(0.25) / 2],
        ['Z shape', 'IFCZSHAPEPROFILEDEF(.AREA.,$,$,4.,3.,0.5,0.5,0.5,0.25)', 3 + 1.5 + corner(0.5) / 2 - corner(0.25) / 2],
        ['C shape with lips', 'IFCCSHAPEPROFILEDEF(.AREA.,$,$,4.,3.,0.25,1.,$)', 1 + 2 * 2.75 * 0.25 + 2 * 0.75 * 0.25]
    ]) {
        it(`area of the ${name} profile`, () => near(area(`#10=${profile};`), expected, 7e-3)); // arcs are polygons
    }

    it('derived, mirrored, composite and centre-line profiles', () => {
        near(area(`#10=IFCDERIVEDPROFILEDEF(.AREA.,$,#20,#21,$); #20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);
#21=IFCCARTESIANTRANSFORMATIONOPERATOR2D($,$,#22,2.); #22=IFCCARTESIANPOINT((5.,0.));`), 8);
        near(area('#10=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#20,#21),$); #20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.); #21=IFCRECTANGLEPROFILEDEF(.AREA.,$,#22,1.,1.); #22=IFCAXIS2PLACEMENT2D(#23,$); #23=IFCCARTESIANPOINT((5.,0.));'), 3);
        near(area('#10=IFCCENTERLINEPROFILEDEF(.AREA.,$,#20,0.5); #20=IFCINDEXEDPOLYCURVE(#21,$,$); #21=IFCCARTESIANPOINTLIST2D(((0.,0.),(4.,0.),(4.,3.)));'), 0.5 * 7);
        const mirrored = measure(`${plate.replace('#10=', '#20=')} #10=IFCMIRROREDPROFILEDEF(.AREA.,$,#20,*,$); #100=IFCEXTRUDEDAREASOLID(#10,$,#2,1.);`);
        box(mirrored, [-4, 0, 0], [0, 1, 1]);
        near(mirrored.volume, 4);
    });

    function difference(cutter) {
        return measure(`#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,4.); #20=IFCEXTRUDEDAREASOLID(#10,$,#2,2.);
#30=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.); #31=IFCEXTRUDEDAREASOLID(#30,#32,#2,${cutter.depth}); #32=IFCAXIS2PLACEMENT3D(#33,$,$);
#33=IFCCARTESIANPOINT((${cutter.at.map(v => v.toFixed(3)).join()})); #100=IFCBOOLEANRESULT(.DIFFERENCE.,#20,#31);`).volume;
    }
    it('a recess stays a recess', () => near(difference({ at: [0, 0, 1], depth: '5.' }), 31));
    it('a hole across the edge only removes what is inside', () => near(difference({ at: [2, 0, -1], depth: '5.' }), 31));
    it('a hole through the whole body', () => near(difference({ at: [0, 0, -1], depth: '5.' }), 30));
});
