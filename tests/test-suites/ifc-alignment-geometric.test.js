/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
describe('ifc-alignment-geometric — osa z geometrické vrstvy', () => {
    let parseIfcAlignment, sampleAlignment, parseStepText, EntityIndex;
    async function mods() {
        if (!parseIfcAlignment) {
            ({ parseIfcAlignment } = await import('../../assets/js/3d/ifc-engine/alignment/ifc-alignment-parser.js'));
            ({ sampleAlignment } = await import('../../assets/js/3d/ifc-engine/alignment/discretize.js'));
            ({ parseStepText } = await import('../../assets/js/3d/ifc-engine/parser/step-parser.js'));
            ({ EntityIndex } = await import('../../assets/js/3d/ifc-engine/parser/entity-index.js'));
        }
    }
    function idx(step) { return new EntityIndex(parseStepText(step).entities); }
    // Alignment s geometrickou vrstvou (gradient: přímka 200 m, 2 % od z=10),
    // referent STATION 633.66 na DistanceAlong 0, žádná business vrstva.
    const FIXTURE = `
#1=IFCCARTESIANPOINT((0.,0.));
#2=IFCDIRECTION((1.,0.));
#3=IFCAXIS2PLACEMENT2D(#1,#2);
#5=IFCVECTOR(#2,1.);
#4=IFCLINE(#1,#5);
#6=IFCCURVESEGMENT(.CONTINUOUS.,#3,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(200.),#4);
#7=IFCCOMPOSITECURVE((#6),.F.);
#10=IFCCARTESIANPOINT((0.,10.));
#11=IFCDIRECTION((1.,0.02));
#12=IFCAXIS2PLACEMENT2D(#10,#11);
#13=IFCVECTOR(#11,1.);
#14=IFCLINE(#10,#13);
#15=IFCCURVESEGMENT(.CONTSAMEGRADIENT.,#12,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(200.),#14);
#30=IFCGRADIENTCURVE((#15),.F.,#7,$);
#100=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#3,$);
#101=IFCSHAPEREPRESENTATION(#100,'Axis','Curve3D',(#30));
#102=IFCPRODUCTDEFINITIONSHAPE($,$,(#101));
#110=IFCALIGNMENT('0W92lwwpyrDvTaewXDE7ns',$,'TestOsa',$,$,$,#102,.NOTDEFINED.);
#120=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#30);
#121=IFCAXIS2PLACEMENTLINEAR(#120,$,$);
#122=IFCLINEARPLACEMENT($,#121,$);
#123=IFCREFERENT('37CmypgUFO5oyIKudoFewu',$,'0+633.660',$,$,#122,$,.STATION.);
#124=IFCRELNESTS('2aaaaaaaaaaaaaaaaaaaaa',$,$,$,#110,(#123));
#130=IFCPROPERTYSINGLEVALUE('Station',$,IFCLENGTHMEASURE(633.6605),$);
#131=IFCPROPERTYSET('1tZhsb0We7JneU_lRnrLvu',$,'Pset_Stationing',$,(#130));
#132=IFCRELDEFINESBYPROPERTIES('2bbbbbbbbbbbbbbbbbbbbb',$,$,$,(#123),#131);
`;
    it('presampled z gradient curve včetně výšky', async () => {
        await mods();
        const a = parseIfcAlignment(idx(FIXTURE), 110);
        expect(!!a.presampled).toBe(true);
        expect(a.presampled.points.length > 2).toBe(true);
        const last = a.presampled.points[a.presampled.points.length - 1];
        expect(Math.abs(last[0] - 200) < 0.01).toBe(true);
        expect(Math.abs(last[2] - 14) < 0.01).toBe(true);  // 10 + 0.02·200
    });
    it('staStart z referentu posune stations', async () => {
        await mods();
        const a = parseIfcAlignment(idx(FIXTURE), 110);
        expect(Math.abs(a.staStart - 633.6605) < 1e-6).toBe(true);
        expect(Math.abs(a.presampled.stations[0] - 633.6605) < 1e-6).toBe(true);
    });
    it('sampleAlignment vrací presampled beze změny', async () => {
        await mods();
        const a = parseIfcAlignment(idx(FIXTURE), 110);
        const s = sampleAlignment(a);
        expect(s).toBe(a.presampled);
    });
    it('hasProfile příznak pro UI', async () => {
        await mods();
        const a = parseIfcAlignment(idx(FIXTURE), 110);
        expect(!!a.verticalProfile).toBe(true);
    });
    it('bez geometrické vrstvy → business fallback (stávající chování)', async () => {
        await mods();
        const bare = `
#110=IFCALIGNMENT('0W92lwwpyrDvTaewXDE7ns',$,'TestOsa',$,$,$,$,.NOTDEFINED.);
`;
        const a = parseIfcAlignment(idx(bare), 110);
        expect(a.presampled === undefined || a.presampled === null).toBe(true);
        expect(a.elements.length).toBe(0);
    });
    it('presampled funguje i PO index.compact() (viewer parsuje osu až po loadu)', async () => {
        await mods();
        const index = idx(FIXTURE);
        index.compact();
        // Representation chain (PDS → ShapeRep → GradientCurve) musí kompakci přežít
        const a = parseIfcAlignment(index, 110);
        expect(!!a.presampled).toBe(true);
        expect(a.presampled.points.length > 2).toBe(true);
        const last = a.presampled.points[a.presampled.points.length - 1];
        expect(Math.abs(last[2] - 14) < 0.01).toBe(true);
        expect(Math.abs(a.staStart - 633.6605) < 1e-6).toBe(true);
    });
    // Business-only soubor (bez Representation): 8-atributové IfcAlignmentSegment
    // (DesignParameters POSLEDNÍ, žádný PredefinedType) + business niveleta.
    const BUSINESS_FIXTURE = `
#1=IFCCARTESIANPOINT((10.,20.));
#27=IFCALIGNMENTHORIZONTALSEGMENT($,$,#1,0.,0.,0.,150.,$,.LINE.);
#28=IFCALIGNMENTSEGMENT('3YvcpaVtcGClbe0DaJxd62',$,'Segment 1',$,$,$,$,#27);
#98=IFCALIGNMENTHORIZONTAL('34J09cRzxXuCqXhasTu_CA',$,'Horizontal',$,$,$,$);
#99=IFCRELNESTS('13IHU_CaLQjnx8VnojY1_I',$,$,$,#98,(#28));
#100=IFCALIGNMENTVERTICALSEGMENT($,$,0.,100.,50.,0.02,0.02,$,.CONSTANTGRADIENT.);
#101=IFCALIGNMENTSEGMENT('1BSoTLfMG3hJDX_j$dLXWi',$,'V1',$,$,$,$,#100);
#102=IFCALIGNMENTVERTICALSEGMENT($,$,100.,50.,52.,0.02,-0.02,$,.PARABOLICARC.);
#103=IFCALIGNMENTSEGMENT('0TqjSeSxl8WWp0DlQ_Vyx9',$,'V2',$,$,$,$,#102);
#144=IFCALIGNMENTVERTICAL('2NEbpnlbtsp0bjwvnPDtIf',$,'Vertical',$,$,$,$);
#145=IFCRELNESTS('3jxyruuZj67Svd9jwMEg18',$,$,$,#144,(#101,#103));
#524=IFCALIGNMENT('0W92lwwpyrDvTaewXDE7ns',$,'BusinessOsa',$,$,$,$,.NOTDEFINED.);
#525=IFCRELNESTS('0hXRpY0LaBu3x6EHuUMex4',$,$,$,#524,(#98,#144));
`;
    it('business fallback: 8-atributový IfcAlignmentSegment (DesignParameters poslední)', async () => {
        await mods();
        const a = parseIfcAlignment(idx(BUSINESS_FIXTURE), 524);
        expect(a.elements.length).toBe(1);
        expect(a.elements[0].type).toBe('line');
        expect(Math.abs(a.elements[0].length - 150) < 1e-9).toBe(true);
    });
    it('business niveleta: CONSTANTGRADIENT + PARABOLICARC', async () => {
        await mods();
        const a = parseIfcAlignment(idx(BUSINESS_FIXTURE), 524);
        expect(!!a.verticalProfile).toBe(true);
        const s = sampleAlignment(a);
        // z(0)=50, z(50)=51, z(100)=52; parabola: z(125)=52+0.02·25+((−0.02−0.02)/(2·50))·625=52.25
        function zAt(sta) {
            let best = null, bd = Infinity;
            for (let i = 0; i < s.stations.length; i++) {
                const d = Math.abs(s.stations[i] - sta);
                if (d < bd) { bd = d; best = s.points[i][2]; }
            }
            return best;
        }
        expect(Math.abs(zAt(0) - 50) < 0.01).toBe(true);
        expect(Math.abs(zAt(50) - 51) < 0.01).toBe(true);
        expect(Math.abs(zAt(100) - 52) < 0.01).toBe(true);
        expect(Math.abs(zAt(125) - 52.25) < 0.01).toBe(true);
        // konec paraboly: z(150) = 52 + 0.02·50 + ((−0.02−0.02)/(2·50))·50² = 52 + 1 − 1 = 52.0
        expect(Math.abs(zAt(150) - 52.0) < 0.01).toBe(true);
    });
    // Business CIRCULARARC: poloměr se počítá ZE SKLONŮ (atribut je dle praxe
    // nespolehlivý — Brice checklist 3.9). Sag: g −1 % → +1 % na 40 m ⇒ R≈2000;
    // z(0)=10, minimum z(20) = 10 + R·cos(atan(0.01)) − R ≈ 9.90005, z(40)≈10.
    it('business niveleta: CIRCULARARC s poloměrem ze sklonů', async () => {
        await mods();
        const fixture = `
#1=IFCCARTESIANPOINT((0.,0.));
#27=IFCALIGNMENTHORIZONTALSEGMENT($,$,#1,0.,0.,0.,40.,$,.LINE.);
#28=IFCALIGNMENTSEGMENT('3YvcpaVtcGClbe0DaJxd62',$,'S1',$,$,$,$,#27);
#98=IFCALIGNMENTHORIZONTAL('34J09cRzxXuCqXhasTu_CA',$,'H',$,$,$,$);
#99=IFCRELNESTS('13IHU_CaLQjnx8VnojY1_I',$,$,$,#98,(#28));
#100=IFCALIGNMENTVERTICALSEGMENT($,$,0.,40.,10.,-0.01,0.01,999999.,.CIRCULARARC.);
#101=IFCALIGNMENTSEGMENT('1BSoTLfMG3hJDX_j$dLXWi',$,'V1',$,$,$,$,#100);
#144=IFCALIGNMENTVERTICAL('2NEbpnlbtsp0bjwvnPDtIf',$,'V',$,$,$,$);
#145=IFCRELNESTS('3jxyruuZj67Svd9jwMEg18',$,$,$,#144,(#101));
#524=IFCALIGNMENT('0W92lwwpyrDvTaewXDE7ns',$,'O',$,$,$,$,.NOTDEFINED.);
#525=IFCRELNESTS('0hXRpY0LaBu3x6EHuUMex4',$,$,$,#524,(#98,#144));
`;
        const a = parseIfcAlignment(idx(fixture), 524);
        const s = sampleAlignment(a);
        function zAt(sta) {
            let best = null, bd = Infinity;
            for (let i = 0; i < s.stations.length; i++) {
                const d = Math.abs(s.stations[i] - sta);
                if (d < bd) { bd = d; best = s.points[i][2]; }
            }
            return best;
        }
        // vadný atribut R=999999 se musí ignorovat — poloměr ze sklonů (≈2000)
        expect(Math.abs(zAt(0) - 10) < 0.001).toBe(true);
        expect(Math.abs(zAt(20) - 9.90005) < 0.002).toBe(true);
        expect(Math.abs(zAt(40) - 10) < 0.002).toBe(true);
    });
    it('_useRawDir: IFC spirála bez bearing konverze', async () => {
        await mods();
        const spiral = {
            elements: [{
                type: 'spiral', startStation: 0, endStation: 60, length: 60,
                start: [0, 0, 0], end: [60, 3, 0], pi: null,
                radiusStart: Infinity, radiusEnd: 300, dirStart: 0,
                rotation: 'ccw', spiType: 'clothoid', _useRawDir: true,
            }],
        };
        const s = sampleAlignment(spiral);
        // dirStart=0 s _useRawDir → počáteční tečna +X: druhý bod má x>0, y≈0.
        // Bez opravy (LandXML konvence π/2−0) by šel po +Y.
        const p = s.points[1];
        expect(p[0] > 0).toBe(true);
        expect(Math.abs(p[1]) < p[0]).toBe(true);
    });

    // Second STATION referent at 100 m: `extra` holds the properties of its Pset_Stationing.
    const withEquation = extra => FIXTURE.replace('(#123)', '(#123,#143)') + `
#140=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(100.),$,$,$,#30);
#141=IFCAXIS2PLACEMENTLINEAR(#140,$,$);
#142=IFCLINEARPLACEMENT($,#141,$);
#143=IFCREFERENT('3bbbbbbbbbbbbbbbbbbbbb',$,'rovnice',$,$,#142,$,.STATION.);
#151=IFCPROPERTYSET('4bbbbbbbbbbbbbbbbbbbbb',$,'Pset_Stationing',$,(#150,#152));
#153=IFCRELDEFINESBYPROPERTIES('5bbbbbbbbbbbbbbbbbbbbb',$,$,$,(#143),#151);
${extra}`;
    const station = (id, name, value) => `#${id}=IFCPROPERTYSINGLEVALUE('${name}',$,${value},$);`;
    async function at(step, ...stations) {
        await mods();
        const { pointAtStation } = await import('../../assets/js/3d/ifc-engine/alignment/discretize.js');
        const sampled = sampleAlignment(parseIfcAlignment(idx(step), 110));
        return stations.map(s => pointAtStation(sampled, s).point[0]);
    }
    const close = (actual, expected) => {
        if (!actual.every((v, i) => Math.abs(v - expected[i]) < 0.01)) {
            throw new Error(`Expected ${expected} but got ${actual}`);
        }
    };

    it('station equation leaves a gap', async () => {
        const step = withEquation(station(150, 'Station', 'IFCLENGTHMEASURE(1000.)') + station(152, 'IncomingStation', 'IFCLENGTHMEASURE(733.6605)'));
        close(await at(step, 683.6605, 1000, 1050, 1100), [50, 100, 150, 200]);
        const { pointAtStation } = await import('../../assets/js/3d/ifc-engine/alignment/discretize.js');
        expect(pointAtStation(sampleAlignment(parseIfcAlignment(idx(step), 110)), 900)).toBe(null);
    });
    it('station equation repeats stations, the first one counts', async () => {
        const step = withEquation(station(150, 'Station', 'IFCLENGTHMEASURE(600.)') + station(152, 'HasIncreasingStation', 'IFCBOOLEAN(.T.)'));
        close(await at(step, 650, 700, 610, 633.6605), [16.3395, 66.3395, 110, 0]);
    });
    it('stations can decrease along the alignment', async () => {
        const step = withEquation(station(150, 'Station', 'IFCLENGTHMEASURE(500.)') + station(152, 'HasIncreasingStation', 'IFCBOOLEAN(.F.)'));
        close(await at(step, 450, 400), [150, 200]);
    });
    it('referents that agree with the length change nothing', async () => {
        await mods();
        const step = withEquation(station(150, 'Station', 'IFCLENGTHMEASURE(733.6605)') + station(152, 'IncomingStation', 'IFCLENGTHMEASURE(733.6605)'));
        expect(sampleAlignment(parseIfcAlignment(idx(step), 110)).points.length).toBe(sampleAlignment(parseIfcAlignment(idx(FIXTURE), 110)).points.length);
    });
    it('stations and business segments are converted to metres', async () => {
        await mods();
        const index = idx(FIXTURE);
        index._lengthScale = 0.001;
        expect(Math.abs(parseIfcAlignment(index, 110).staStart - 0.6336605) < 1e-9).toBe(true);
        const business = idx(`
#1=IFCALIGNMENT('a',$,'Osa',$,$,$,$,$);
#2=IFCALIGNMENTHORIZONTAL('b',$,$,$,$,$,$);
#3=IFCALIGNMENTSEGMENT('c',$,$,$,$,$,$,#4);
#4=IFCALIGNMENTHORIZONTALSEGMENT($,$,#5,0.,0.,0.,200000.,$,.LINE.);
#5=IFCCARTESIANPOINT((1000.,0.));
#6=IFCRELNESTS('d',$,$,$,#1,(#2));
#7=IFCRELNESTS('e',$,$,$,#2,(#3));`);
        business._lengthScale = 0.001;
        const parsed = parseIfcAlignment(business, 1);
        const { points, stations } = sampleAlignment(parsed);
        close([parsed.length, points[0][0], points[points.length - 1][0], stations[stations.length - 1]], [200, 1, 201, 200]);
    });
});
