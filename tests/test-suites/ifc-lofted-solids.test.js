/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
describe('IFC solids: sloped profiles, tapers, revolutions, pipes and faces with holes', () => {
    let core, parseStepText, EntityIndex;

    beforeEach(async () => {
        core = await import('../../assets/js/3d/ifc-engine/geometry/geometry-core.js');
        ({ parseStepText } = await import('../../assets/js/3d/ifc-engine/parser/step-parser.js'));
        ({ EntityIndex } = await import('../../assets/js/3d/ifc-engine/parser/entity-index.js'));
    });

    const BASE = `#1=IFCCARTESIANPOINT((0.,0.,0.)); #2=IFCAXIS2PLACEMENT3D(#1,$,$); #3=IFCDIRECTION((0.,0.,1.)); #4=IFCDIRECTION((0.,1.,0.));
#5=IFCDIRECTION((1.,0.,0.));`;
    const DEGREES = `#80=IFCUNITASSIGNMENT((#81)); #81=IFCCONVERSIONBASEDUNIT(#82,.PLANEANGLEUNIT.,'DEGREE',#83);
#82=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0); #83=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#84); #84=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);`;

    /** Volume, bounds and open edges of a product whose body is item #100. */
    function solid(step) {
        const text = `${BASE} ${step}
#90=IFCSHAPEREPRESENTATION($,'Body','SolidModel',(#100)); #91=IFCPRODUCTDEFINITIONSHAPE($,$,(#90)); #92=IFCBEAM('0',$,$,$,$,$,#91,$,$);`;
        const { entities } = parseStepText(`ISO-10303-21; HEADER; FILE_SCHEMA(('IFC4')); ENDSEC; DATA; ${text} ENDSEC; END-ISO-10303-21;`);
        const { items } = core.buildEntityGeometry(new EntityIndex(entities), 92);
        expect(items.length).toBe(1);
        const g = items[0].bufferGeometry, o = g.userData.localOrigin || [0, 0, 0];
        const p = g.attributes.position, ix = g.index.array, corners = new Map(), edges = new Map();
        const at = i => [p.getX(i), p.getY(i), p.getZ(i)];
        const corner = i => {
            const key = at(i).map(v => v.toFixed(4)).join('|');
            return corners.get(key) ?? corners.set(key, corners.size).size - 1;
        };
        let volume = 0, area = 0;
        for (let i = 0; i < ix.length; i += 3) {
            const [a, b, c] = [at(ix[i]), at(ix[i + 1]), at(ix[i + 2])];
            const u = b.map((v, k) => v - a[k]), v = c.map((w, k) => w - a[k]);
            const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            volume += (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6;
            area += Math.hypot(...n) / 2;
            [0, 1, 2].forEach(k => {
                const q = corner(ix[i + k]), r = corner(ix[i + (k + 1) % 3]);
                if (q !== r) {
                    edges.set(`${q}|${r}`, (edges.get(`${q}|${r}`) || 0) + 1);
                }
            });
        }
        g.computeBoundingBox();
        return {
            volume, area,
            open: [...edges].filter(([key, count]) => edges.get(key.split('|').reverse().join('|')) !== count).length,
            min: g.boundingBox.min.toArray().map((v, i) => v + o[i]), max: g.boundingBox.max.toArray().map((v, i) => v + o[i])
        };
    }
    const near = (value, expected, relative = 1e-4) => {
        if (!(Math.abs(value - expected) <= Math.max(1e-3, Math.abs(expected)) * relative)) {
            throw new Error(`Expected ${expected} ± ${relative * 100} %, got ${value}`);
        }
    };
    const bounds = (m, expected, tolerance = 1e-3) => [...m.min, ...m.max].forEach((v, i) => {
        if (Math.abs(v - expected[i]) > tolerance) {
            throw new Error(`Bound ${i}: expected ${expected[i]}, got ${v}`);
        }
    });
    const extruded = (profile, depth) => solid(`#10=${profile}; #100=IFCEXTRUDEDAREASOLID(#10,#2,#3,${depth}.); ${DEGREES}`);
    const degrees = percent => Math.atan(percent / 100) * 180 / Math.PI;

    // Cross-sections [cm²] from the tables of DIN 1025-1, DIN 1026-1 and EN 10055.
    for (const [name, profile, table] of [
        ['INP 200', `IFCISHAPEPROFILEDEF(.AREA.,$,$,90.,200.,7.5,11.3,7.5,4.5,${degrees(14)})`, 33.4],
        ['INP 300', `IFCISHAPEPROFILEDEF(.AREA.,$,$,125.,300.,10.8,16.2,10.8,6.5,${degrees(14)})`, 69.0],
        ['UPN 200', `IFCUSHAPEPROFILEDEF(.AREA.,$,$,200.,75.,8.5,11.5,11.5,6.,${degrees(8)})`, 32.2],
        ['UPN 120', `IFCUSHAPEPROFILEDEF(.AREA.,$,$,120.,55.,7.,9.,9.,4.5,${degrees(8)})`, 17.0],
        ['T 50', `IFCTSHAPEPROFILEDEF(.AREA.,$,$,50.,50.,6.,6.,6.,3.,1.5,${degrees(2)},${degrees(2)})`, 5.66]
    ]) {
        it(`${name} has the cross-section from the tables`, () => {
            const m = extruded(profile, 100);
            expect(m.open).toBe(0);
            near(m.volume / 1e4, table, 0.006);
        });
    }

    it('sloped legs of an angle keep its outer size', () => {
        const m = extruded(`IFCLSHAPEPROFILEDEF(.AREA.,$,$,100.,60.,10.,$,$,${degrees(5)})`, 10);
        bounds(m, [-30, -50, 0, 30, 50, 10]);
        expect(m.open).toBe(0);
    });

    it('centre of gravity of an IFC2x3 profile is not taken for a radius', () => {
        near(extruded('IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,100.,200.,10.,20.,$,60.,10.,$,90.)', 1).volume, 2000 + 600 + 1700, 1e-5);
    });

    it('holes and outlines of a profile may be whole circles, ellipses and splines', () => {
        const step = `#10=IFCAXIS2PLACEMENT2D(#11,$); #11=IFCCARTESIANPOINT((0.,0.)); #12=IFCCIRCLE(#10,1.); #13=IFCELLIPSE(#10,3.,2.);
#14=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#13,(#12)); #100=IFCEXTRUDEDAREASOLID(#14,#2,#3,2.);`;
        const m = solid(step);
        expect(m.open).toBe(0);
        near(m.volume, 2 * (6 - 1) * Math.PI, 0.004);
    });

    it('tapered extrusion changes between both profiles', () => {
        const m = solid('#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,4.); #11=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,2.); #100=IFCEXTRUDEDAREASOLIDTAPERED(#10,#2,#3,3.,#11);');
        expect(m.open).toBe(0);
        near(m.volume, 28);
        bounds(m, [-2, -2, 0, 2, 2, 3]);
    });

    it('tapered extrusion joins outlines with a different number of points', () => {
        const m = solid('#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,4.); #11=IFCCIRCLEPROFILEDEF(.AREA.,$,$,1.); #100=IFCEXTRUDEDAREASOLIDTAPERED(#10,#2,#3,3.,#11);');
        expect(m.open).toBe(0);
        expect(m.volume > 20 && m.volume < 32).toBe(true);
    });

    const AXIS = '#20=IFCAXIS1PLACEMENT(#1,#4);';
    const composite = `#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,#12,1.,1.); #11=IFCRECTANGLEPROFILEDEF(.AREA.,$,#14,1.,1.);
#12=IFCAXIS2PLACEMENT2D(#13,$); #13=IFCCARTESIANPOINT((10.,0.)); #14=IFCAXIS2PLACEMENT2D(#15,$); #15=IFCCARTESIANPOINT((10.,3.));
#16=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#10,#11),$);`;

    it('composite profile is revolved with all its parts', () => {
        const m = solid(`${composite} ${AXIS} #100=IFCREVOLVEDAREASOLID(#16,#2,#20,6.283185307179586);`);
        expect(m.open).toBe(0);
        near(m.volume, 2 * 20 * Math.PI, 0.004);
        bounds(m, [-10.5, -0.5, -10.5, 10.5, 3.5, 10.5]);
    });

    it('angle of a revolution is in the unit of the project and its ends are closed', () => {
        const m = solid(`${composite} ${AXIS} ${DEGREES} #100=IFCREVOLVEDAREASOLID(#16,#2,#20,90.);`);
        expect(m.open).toBe(0);
        near(m.volume, 10 * Math.PI, 0.004);
        bounds(m, [0, -0.5, -10.5, 10.5, 3.5, 0]);
    });

    it('tapered revolution changes between both profiles', () => {
        const m = solid(`#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,#12,2.,2.); #11=IFCRECTANGLEPROFILEDEF(.AREA.,$,#12,1.,1.); #12=IFCAXIS2PLACEMENT2D(#13,$);
#13=IFCCARTESIANPOINT((10.,0.)); ${AXIS} #100=IFCREVOLVEDAREASOLIDTAPERED(#10,#2,#20,1.5707963267948966,#11);`);
        expect(m.open).toBe(0);
        near(m.volume, 7 / 3 * 5 * Math.PI, 0.01);
    });

    // Straight 10, quarter circle of radius 5, straight 10.
    const BENT = `#30=IFCPOLYLINE((#31,#32)); #31=IFCCARTESIANPOINT((0.,0.,0.)); #32=IFCCARTESIANPOINT((10.,0.,0.));
#33=IFCCIRCLE(#34,5.); #34=IFCAXIS2PLACEMENT3D(#35,#3,#5); #35=IFCCARTESIANPOINT((10.,5.,0.));
#36=IFCTRIMMEDCURVE(#33,(IFCPARAMETERVALUE(270.)),(IFCPARAMETERVALUE(0.)),.T.,.PARAMETER.);
#37=IFCPOLYLINE((#38,#39)); #38=IFCCARTESIANPOINT((15.,5.,0.)); #39=IFCCARTESIANPOINT((15.,15.,0.));
#40=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#30); #41=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#36); #42=IFCCOMPOSITECURVESEGMENT(.DISCONTINUOUS.,.T.,#37);
#43=IFCCOMPOSITECURVE((#40,#41,#42),.F.); ${DEGREES}`;
    const LENGTH = 20 + 2.5 * Math.PI;
    const disk = Math.sin(Math.PI / 8) * 8;   // area of the regular 16-gon in a unit circle

    it('bent bar follows lines and arcs and has closed ends', () => {
        const m = solid(`${BENT} #100=IFCSWEPTDISKSOLID(#43,1.,$,0.,92.);`);
        expect(m.open).toBe(0);
        near(m.volume, disk * LENGTH, 0.002);
        bounds(m, [0, -1, -1, 16, 15, 1], 0.08);
    });

    it('pipe is hollow', () => {
        const m = solid(`${BENT} #100=IFCSWEPTDISKSOLID(#43,1.,0.5,$,$);`);
        expect(m.open).toBe(0);
        near(m.volume, disk * 0.75 * LENGTH, 0.002);
    });

    it('arcs of an indexed curve are arcs, not chords', () => {
        const m = solid(`#30=IFCCARTESIANPOINTLIST3D(((5.,0.,0.),(0.,5.,0.),(-5.,0.,0.))); #31=IFCINDEXEDPOLYCURVE(#30,(IFCARCINDEX((1,2,3))),.F.);
#100=IFCSWEPTDISKSOLID(#31,0.5,$,$,$);`);
        near(m.volume, disk / 4 * 5 * Math.PI, 0.002);
        expect(m.open).toBe(0);
    });

    it('sharp corner of a pipe is mitred and a fillet rounds it', () => {
        const path = '#30=IFCPOLYLINE((#31,#32,#33)); #31=IFCCARTESIANPOINT((0.,0.,0.)); #32=IFCCARTESIANPOINT((10.,0.,0.)); #33=IFCCARTESIANPOINT((10.,10.,0.));';
        const sharp = solid(`${path} #100=IFCSWEPTDISKSOLID(#30,1.,$,$,$);`);
        near(sharp.volume, disk * 20, 1e-3);
        bounds(sharp, [0, -1, -1, 11, 10, 1], 0.03);
        const round = solid(`${path} #100=IFCSWEPTDISKSOLIDPOLYGONAL(#30,1.,$,$,$,4.);`);
        near(round.volume, disk * (12 + 2 * Math.PI), 0.004);
        expect(sharp.open + round.open).toBe(0);
    });

    it('closed directrix gives a ring without ends', () => {
        const m = solid('#30=IFCCIRCLE(#2,5.); #100=IFCSWEPTDISKSOLID(#30,1.,$,$,$);');
        expect(m.open).toBe(0);
        near(m.volume, disk * 10 * Math.PI, 0.004);
    });

    it('profile swept along a curve on a surface keeps its x axis along the normal', () => {
        const m = solid(`${BENT} #50=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.); #51=IFCPLANE(#2); #100=IFCSURFACECURVESWEPTAREASOLID(#50,#2,#43,$,$,#51);`);
        expect(m.open).toBe(0);
        near(m.volume, 2 * LENGTH, 0.002);
        bounds(m, [0, -0.5, -1, 15.5, 15, 1], 0.02);
    });

    it('fixed reference sweep takes any profile', () => {
        const m = solid(`${BENT} #50=IFCISHAPEPROFILEDEF(.AREA.,$,$,2.,2.,0.5,0.5,$,$,$); #100=IFCFIXEDREFERENCESWEPTAREASOLID(#50,#2,#43,$,$,#3);`);
        expect(m.open).toBe(0);
        near(m.volume, 2.5 * LENGTH, 0.002);
    });

    it('opening in a face of a faceted brep stays open', () => {
        const loop = (id, points) => `#${id}=IFCPOLYLOOP((${points.map((_, i) => `#${id * 10 + i}`).join(',')})); ${
            points.map((p, i) => `#${id * 10 + i}=IFCCARTESIANPOINT((${p.join(',')}));`).join(' ')}`;
        const step = `${loop(20, [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]])} ${loop(21, [[1, 1, 0], [1, 2, 0], [2, 2, 0], [2, 1, 0]])}
#22=IFCFACEBOUND(#21,.T.); #23=IFCFACEOUTERBOUND(#20,.T.); #24=IFCFACE((#22,#23)); #25=IFCCLOSEDSHELL((#24)); #100=IFCFACETEDBREP(#25);`;
        near(solid(step).area, 15, 1e-6);
    });
});
