/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// IFC export: the written file must stay valid STEP (ISO 10303-21) and valid IFC,
// contain exactly what the user edited and leave every other element alone.

describe('IFC export', () => {
    const OWNER = '#5=IFCOWNERHISTORY(#6,#7,$,.ADDED.,$,$,$,0);';

    function ifc(body, schema = 'IFC4') {
        return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ENDSEC;'),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',('U'),('O'),'T','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${OWNER}
#10=IFCWALL('guid-A',#5,'W1',$,$,$,$,$,$);
#11=IFCWALL('guid-B',#5,'W2',$,$,$,$,$,$);
${body}
ENDSEC;
END-ISO-10303-21;
`;
    }

    const PSET = `#100=IFCPROPERTYSET('pset-guid',#5,'Pset_X',$,(#200));`;
    const REL_A = `#300=IFCRELDEFINESBYPROPERTIES('rel-guid',#5,$,$,(#10),#100);`;
    const REL_AB = `#300=IFCRELDEFINESBYPROPERTIES('rel-guid',#5,$,$,(#10,#11),#100);`;

    const write = (content, modifications) => window.IfcExport.applyChanges(content,
        Object.entries(modifications).map(([guid, changes]) => ({ guid, changes })));
    const run = (content, modifications) => write(content, modifications).content;

    function singleValue(value) {
        return ifc(`${PSET}\n#200=IFCPROPERTYSINGLEVALUE('P',$,${value},$);\n${REL_A}`);
    }

    /** Record text of the property `P` after editing it on wall A. */
    function edited(value, newValue) {
        const out = run(singleValue(value), { 'guid-A': { Pset_X: { P: newValue } } });
        return out.split('\n').find(l => l.startsWith('#200='));
    }

    /** What the table shows for every wall after the exported file is opened again. */
    function readBack(content) {
        const map = window.ViewerParser.collectIfcEntities(content);
        const result = {};
        for (const rel of map.values()) {
            if (rel.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
            const parsedRel = window.parseRelDefines(rel.params);
            const pset = map.get(parsedRel.relatingPropertyDefinition);
            if (!pset || pset.type !== 'IFCPROPERTYSET') continue;
            const parsedPset = window.parsePropertySet(pset.params, map);
            for (const id of parsedRel.relatedObjects) {
                const guid = window.extractGUID(map.get(id).params);
                result[guid] = result[guid] || {};
                result[guid][parsedPset.name] = parsedPset.properties;
            }
        }
        return result;
    }

    describe('strings', () => {
        const samples = {
            'an apostrophe': "5'-0 wall",
            'a backslash': 'C:\\X\\41\\S\\a',
            'Czech letters': 'Žáruvzdorná příčka',
            'an astral character': 'patro 😀',
            'regex replacement patterns': "$& $1 $' $$",
            'a line break': 'a\nb'
        };
        for (const [label, text] of Object.entries(samples)) {
            it(`writes ${label} so that it reads back unchanged`, () => {
                const out = run(singleValue("IFCLABEL('old')"), { 'guid-A': { Pset_X: { P: text } } });
                expect(readBack(out)['guid-A'].Pset_X.P).toBe(text);
            });
        }

        it('keeps the file pure ASCII and escapes per ISO 10303-21', () => {
            expect(edited("IFCLABEL('old')", "Ž'\\")).toBe("#200=IFCPROPERTYSINGLEVALUE('P',$,IFCLABEL('\\X2\\017D\\X0\\''\\\\'),$);");
        });

        it('finds a pset whose name contains an apostrophe', () => {
            const src = ifc(`#100=IFCPROPERTYSET('pset-guid',#5,'O''Brien',$,(#200));
#200=IFCPROPERTYSINGLEVALUE('P',$,IFCLABEL('old'),$);\n${REL_A}`);
            const out = run(src, { 'guid-A': { "O'Brien": { P: 'new' } } });
            expect((out.match(/IFCPROPERTYSET\(/g) || []).length).toBe(1);
            expect(readBack(out)['guid-A']["O'Brien"].P).toBe('new');
        });
    });

    describe('typed values', () => {
        const cases = [
            ['IFCREAL(1.5)', '7', 'IFCREAL(7.)'],
            ['IFCREAL(1.5)', '3,25', 'IFCREAL(3.25)'],
            ['IFCREAL(1.5)', '1e-5', 'IFCREAL(1.E-5)'],
            ['IFCINTEGER(3)', '7', 'IFCINTEGER(7)'],
            ['IFCINTEGER(3)', '7.5', 'IFCREAL(7.5)'],
            ['IFCPOSITIVELENGTHMEASURE(1.5)', '7', 'IFCPOSITIVELENGTHMEASURE(7.)'],
            ['IFCPOSITIVELENGTHMEASURE(1.5)', '-7', 'IFCLENGTHMEASURE(-7.)'],
            ['IFCTHERMALTRANSMITTANCEMEASURE(1.5)', '0.25', 'IFCTHERMALTRANSMITTANCEMEASURE(0.25)'],
            ['IFCPLANEANGLEMEASURE(1.5)', '7', 'IFCPLANEANGLEMEASURE(7.)'],
            ['IFCREAL(1.5)', 'neznámo', "IFCLABEL('nezn\\X2\\00E1\\X0\\mo')"],
            ["IFCDATE('2024-01-01')", '2025-02-03', "IFCDATE('2025-02-03')"],
            ["IFCLABEL('it''s')", 'x', "IFCLABEL('x')"],
            ["IFCLABEL('x')", '5', "IFCLABEL('5')"],
            ['IFCBOOLEAN(.T.)', 'false', 'IFCBOOLEAN(.F.)'],
            ['IFCLOGICAL(.U.)', 'TRUE', 'IFCLOGICAL(.T.)'],
            ['IFCLOGICAL(.T.)', 'unknown', 'IFCLOGICAL(.U.)'],
            ['$', 'abc', "IFCLABEL('abc')"],
            ['IFCREAL(1.5)', '', '$']
        ];
        for (const [from, value, to] of cases) {
            it(`${from} edited to "${value}" becomes ${to}`, () => {
                expect(edited(from, value)).toBe(`#200=IFCPROPERTYSINGLEVALUE('P',$,${to},$);`);
            });
        }

        const created = [
            ['1.NP', "IFCLABEL('1.NP')"], ['2024-05-01', "IFCLABEL('2024-05-01')"], ['12 mm', "IFCLABEL('12 mm')"],
            ['007', "IFCLABEL('007')"], ['5', 'IFCREAL(5.)'], ['-2.50', 'IFCREAL(-2.50)'],
            ['8591234567890123456', 'IFCREAL(8591234567890123456.)'], ['true', 'IFCBOOLEAN(.T.)'], ['FALSE', 'IFCBOOLEAN(.F.)']
        ];
        for (const [value, to] of created) {
            it(`a new property with "${value}" is written as ${to}`, () => {
                const out = run(ifc(''), { 'guid-A': { CZ_Test: { N: value } } });
                expect(out.includes(`=IFCPROPERTYSINGLEVALUE('N',$,${to},$);`)).toBe(true);
            });
        }

        it('does not touch a property that was only clicked into', () => {
            const src = ifc(`${PSET}\n#200=IFCPROPERTYBOUNDEDVALUE('P',$,IFCREAL(2.),IFCREAL(1.),$,$);\n${REL_A}`);
            expect(run(src, { 'guid-A': { Pset_X: { P: 'min 1., max 2.' } } })).toBe(src);
        });

        it('does not create an empty property from an empty cell', () => {
            const src = ifc('');
            expect(run(src, { 'guid-A': { Pset_X: { P: '' } } })).toBe(src);
        });

        it('edits an enumerated property in place instead of adding a duplicate', () => {
            const src = ifc(`${PSET}
#200=IFCPROPERTYENUMERATEDVALUE('P',$,(IFCLABEL('NEW')),#201);
#201=IFCPROPERTYENUMERATION('E',(IFCLABEL('NEW'),IFCLABEL('EXISTING')),$);\n${REL_A}`);
            const known = run(src, { 'guid-A': { Pset_X: { P: 'EXISTING' } } });
            expect(known.includes("#200=IFCPROPERTYENUMERATEDVALUE('P',$,(IFCLABEL('EXISTING')),#201);")).toBe(true);
            const other = run(src, { 'guid-A': { Pset_X: { P: 'jiny' } } });
            expect(other.includes("#200=IFCPROPERTYSINGLEVALUE('P',$,IFCLABEL('jiny'),$);")).toBe(true);
            expect((other.match(/\('P',/g) || []).length).toBe(1);
        });
    });

    describe('quantities', () => {
        const QTO = `#100=IFCELEMENTQUANTITY('qto-guid',#5,'Qto_WallBaseQuantities',$,$,(#200));
#200=IFCQUANTITYLENGTH('Length',$,$,5.0,$);\n${REL_A}`;

        it('updates an existing quantity', () => {
            const out = run(ifc(QTO), { 'guid-A': { Qto_WallBaseQuantities: { Length: '1234' } } });
            expect(out.includes("#200=IFCQUANTITYLENGTH('Length',$,$,1234.,$);")).toBe(true);
        });

        it('adds quantities of the kind the name says, with the IFC4 Formula attribute', () => {
            const out = run(ifc(QTO), { 'guid-A': { Qto_WallBaseQuantities: { NetSideArea: '12', NetVolume: '3', GrossWeight: '4', Width: '5' } } });
            for (const rec of ["IFCQUANTITYAREA('NetSideArea',$,$,12.,$);", "IFCQUANTITYVOLUME('NetVolume',$,$,3.,$);",
                "IFCQUANTITYWEIGHT('GrossWeight',$,$,4.,$);", "IFCQUANTITYLENGTH('Width',$,$,5.,$);"]) {
                expect(out.includes(rec)).toBe(true);
            }
        });

        it('omits Formula in IFC2X3, where it does not exist', () => {
            const out = run(ifc(QTO.replace('5.0,$', '5.0'), 'IFC2X3'), { 'guid-A': { Qto_WallBaseQuantities: { Width: '5' } } });
            expect(out.includes("IFCQUANTITYLENGTH('Width',$,$,5.);")).toBe(true);
        });

        it('creates a new Qto_ set as a quantity set', () => {
            const out = run(ifc(''), { 'guid-A': { Qto_WallBaseQuantities: { Width: '5' } } });
            expect(/=IFCELEMENTQUANTITY\('[^']+',#5,'Qto_WallBaseQuantities',\$,\$,\(#\d+\)\);/.test(out)).toBe(true);
        });

        it('refuses text in a quantity and says so', () => {
            const src = ifc(QTO);
            const result = window.IfcExport.applyChanges(src, [{ guid: 'guid-A', changes: { Qto_WallBaseQuantities: { Length: 'abc' } } }]);
            expect(result.content).toBe(src);
            expect(result.skipped.length).toBe(1);
            expect(result.skipped[0].property).toBe('Length');
        });
    });

    describe('identity of new entities', () => {
        it('never reuses an entity id when properties and psets are added together', () => {
            const out = run(singleValue("IFCLABEL('old')"), { 'guid-A': { Pset_X: { Q: 'a', R: 'b' }, CZ_Test: { S: 'c' } }, 'guid-B': { CZ_Test: { S: 'd' } } });
            const ids = [...out.matchAll(/^#(\d+)=/gm)].map(m => m[1]);
            expect(new Set(ids).size).toBe(ids.length);
        });

        it("uses the element's own owner history", () => {
            const out = run(ifc(''), { 'guid-A': { CZ_Test: { S: 'c' } } });
            expect(/=IFCPROPERTYSET\('[^']+',#5,'CZ_Test',/.test(out)).toBe(true);
            expect(/=IFCRELDEFINESBYPROPERTIES\('[^']+',#5,\$,\$,\(#10\),/.test(out)).toBe(true);
        });

        it('writes GlobalIds in the valid range (22 characters, first one 0-3)', () => {
            for (let i = 0; i < 500; i++) {
                expect(/^[0-3][0-9A-Za-z_$]{21}$/.test(window.IfcExport.generateGuid())).toBe(true);
            }
        });
    });

    describe('renames', () => {
        const src = () => singleValue("IFCLABEL('old')");
        it('renames a pset', () => {
            const back = readBack(run(src(), { 'guid-A': { renamedPsets: { Pset_X: 'CZ_New' } } }));
            expect(back['guid-A']).toEqual({ CZ_New: { P: 'old' } });
        });
        it('renames a property and keeps an edit made under the old name', () => {
            const back = readBack(run(src(), { 'guid-A': { Pset_X: { P: 'new' }, renamedProperties: { Pset_X: { P: 'Q' } }, renamedPsets: { Pset_X: 'CZ_New' } } }));
            expect(back['guid-A']).toEqual({ CZ_New: { Q: 'new' } });
        });
        it('applies renames to a pset created in the same session', () => {
            const back = readBack(run(ifc(''), { 'guid-A': { CZ_Test: { S: 'c' }, renamedPsets: { CZ_Test: 'CZ_2' }, renamedProperties: { CZ_Test: { S: 'T' } } } }));
            expect(back['guid-A']).toEqual({ CZ_2: { T: 'c' } });
        });
        it('does not create two properties of the same name', () => {
            const two = ifc(`#100=IFCPROPERTYSET('pset-guid',#5,'Pset_X',$,(#200,#201));
#200=IFCPROPERTYSINGLEVALUE('P',$,IFCLABEL('p'),$);\n#201=IFCPROPERTYSINGLEVALUE('Q',$,IFCLABEL('q'),$);\n${REL_A}`);
            const result = window.IfcExport.applyChanges(two, [{ guid: 'guid-A', changes: { renamedProperties: { Pset_X: { P: 'Q' } } } }]);
            expect(result.content).toBe(two);
            expect(result.skipped.length).toBe(1);
        });
    });

    describe('sharing', () => {
        const shared = () => ifc(`${PSET}\n#200=IFCPROPERTYSINGLEVALUE('P',$,IFCLABEL('old'),$);\n${REL_AB}`);

        it('changes only the edited element when the pset is shared', () => {
            const back = readBack(run(shared(), { 'guid-A': { Pset_X: { P: 'new' } } }));
            expect(back['guid-A'].Pset_X.P).toBe('new');
            expect(back['guid-B'].Pset_X.P).toBe('old');
        });

        it('edits in place when every element sharing the pset got the same change', () => {
            const same = { Pset_X: { P: 'new' } };
            const out = run(shared(), { 'guid-A': same, 'guid-B': same });
            expect((out.match(/IFCPROPERTYSET\(/g) || []).length).toBe(1);
            expect(readBack(out)['guid-B'].Pset_X.P).toBe('new');
        });

        it('leaves no relationship without related objects', () => {
            const out = run(shared(), { 'guid-A': { Pset_X: { P: '1a' } }, 'guid-B': { Pset_X: { P: '1b' } } });
            expect(readBack(out)['guid-A'].Pset_X.P).toBe('1a');
            expect(readBack(out)['guid-B'].Pset_X.P).toBe('1b');
            expect(out.includes('$,$,(),')).toBe(false);
        });

        it('changes only the edited element when two psets share the property itself', () => {
            const src = ifc(`${PSET}\n#101=IFCPROPERTYSET('pset-guid2',#5,'Pset_X',$,(#200));
#200=IFCPROPERTYSINGLEVALUE('P',$,IFCLABEL('old'),$);\n${REL_A}\n#301=IFCRELDEFINESBYPROPERTIES('rel2',#5,$,$,(#11),#101);`);
            const back = readBack(run(src, { 'guid-A': { Pset_X: { P: 'new' } } }));
            expect(back['guid-A'].Pset_X.P).toBe('new');
            expect(back['guid-B'].Pset_X.P).toBe('old');
        });

        it('does not leak an occurrence edit into the type that uses the same pset', () => {
            const src = ifc(`${PSET}\n#200=IFCPROPERTYSINGLEVALUE('P',$,IFCLABEL('old'),$);\n${REL_A}
#20=IFCWALLTYPE('type-guid',#5,'T',$,$,(#100),$,$,$,.STANDARD.);`);
            const out = run(src, { 'guid-A': { Pset_X: { P: 'new' } } });
            expect(out.includes("#200=IFCPROPERTYSINGLEVALUE('P',$,IFCLABEL('old'),$);")).toBe(true);
            expect(readBack(out)['guid-A'].Pset_X.P).toBe('new');
        });
    });

    describe('deleting', () => {
        const VALUES = `#200=IFCPROPERTYSINGLEVALUE('P',$,IFCLABEL('old'),$);\n#201=IFCPROPERTYSINGLEVALUE('Q',$,IFCLABEL('q'),$);`;
        const TWO = PSET.replace('(#200)', '(#200,#201)');
        const without = (out, ...ids) => ids.every(id => !new RegExp(`#${id}(?!\\d)`).test(out));

        it('takes a property out of the set and out of the file', () => {
            const out = run(ifc(`${TWO}\n${VALUES}\n${REL_A}`), { 'guid-A': { Pset_X: { P: null } } });
            expect(JSON.stringify(readBack(out)['guid-A'])).toBe('{"Pset_X":{"Q":"q"}}');
            expect(without(out, 200)).toBe(true);
            expect(out).toBe(ifc(`${PSET.replace('#200', '#201')}\n${VALUES.split('\n')[1]}\n${REL_A}`));
        });

        it('takes an emptied set away with its relation, and only that', () => {
            const out = run(ifc(`${TWO}\n${VALUES}\n${REL_A}`), { 'guid-A': { Pset_X: { P: null, Q: null } } });
            expect(out).toBe(ifc('').replace('\n\nENDSEC', '\nENDSEC'));
        });

        it('leaves a shared set to the others', () => {
            const src = ifc(`${TWO}\n${VALUES}\n${REL_AB}`);
            const all = run(src, { 'guid-A': { Pset_X: { P: null, Q: null } } });
            expect(all).toBe(ifc(`${TWO}\n${VALUES}\n${REL_AB.replace('(#10,#11)', '(#11)')}`));
            const one = readBack(run(src, { 'guid-A': { Pset_X: { P: null } } }));
            expect(JSON.stringify([one['guid-A'].Pset_X, one['guid-B'].Pset_X])).toBe('[{"Q":"q"},{"P":"old","Q":"q"}]');
        });

        it('takes a set away from a type', () => {
            const type = `#20=IFCWALLTYPE('type-guid',#5,'T',$,$,(#100),$,$,$,.STANDARD.);`;
            const out = run(ifc(`${PSET}\n${VALUES.split('\n')[0]}\n${type}`), { 'type-guid': { Pset_X: { P: null } } });
            expect(out).toBe(ifc(type.replace('(#100)', '$')));
        });

        it('keeps the other sets of one relation', () => {
            const src = ifc(`${PSET}\n#101=IFCPROPERTYSET('pset2',#5,'Pset_Y',$,(#201));\n${VALUES}
#300=IFCRELDEFINESBYPROPERTIES('rel-guid',#5,$,$,(#10,#11),IFCPROPERTYSETDEFINITIONSET((#100,#101)));`);
            const out = run(src, { 'guid-A': { Pset_X: { P: null } } });
            const relations = out.split('\n').filter(line => line.includes('IFCRELDEFINESBYPROPERTIES')).map(line => line.replace(/'[^']*'/, ''));
            expect(JSON.stringify(relations)).toBe(JSON.stringify([
                '#300=IFCRELDEFINESBYPROPERTIES(,#5,$,$,(#11),IFCPROPERTYSETDEFINITIONSET((#100,#101)));',
                '#301=IFCRELDEFINESBYPROPERTIES(,#5,$,$,(#10),IFCPROPERTYSETDEFINITIONSET((#101)));'
            ]));
            const both = run(src, { 'guid-A': { Pset_X: { P: null } }, 'guid-B': { Pset_X: { P: null } } });
            expect(both.includes('IFCPROPERTYSETDEFINITIONSET((#101))')).toBe(true);
            expect(without(both, 100, 200)).toBe(true);
        });

        it('keeps records that something else points to', () => {
            const src = ifc(`${PSET}\n${VALUES.split('\n')[0]}\n${REL_A}\n#400=IFCEXTERNALREFERENCERELATIONSHIP($,$,#401,(#200));\n#401=IFCCLASSIFICATIONREFERENCE($,'x',$,$,$,$);`);
            const out = run(src, { 'guid-A': { Pset_X: { P: null } } });
            expect(out.includes('#200=')).toBe(true);
            expect(without(out, 100, 300)).toBe(true);
            const classified = run(src.replace(/#400.*\n/, "#400=IFCRELASSOCIATESCLASSIFICATION('x',#5,$,$,(#100),#401);\n"), { 'guid-A': { Pset_X: { P: null } } });
            expect(classified.includes('#100=') && classified.includes('#200=')).toBe(true);
            expect(without(classified, 300)).toBe(true);
        });

        it('gives the name of a deleted property to another one', () => {
            const out = run(ifc(`${TWO}\n${VALUES}\n${REL_A}`), { 'guid-A': { Pset_X: { P: null }, renamedProperties: { Pset_X: { Q: 'P' } } } });
            expect(JSON.stringify(readBack(out)['guid-A'])).toBe('{"Pset_X":{"P":"q"}}');
        });

        it('says when there was nothing to delete', () => {
            expect(write(ifc(''), { 'guid-A': { Pset_X: { P: null } } }).skipped[0].reason).toBe('not-found');
        });
    });

    describe('type of the value', () => {
        it('an added property has the type the same one has elsewhere', () => {
            const src = value => ifc(`${PSET}\n#200=IFCPROPERTYSINGLEVALUE('P',$,${value},$);\n${REL_A}`);
            const added = (value, text) => run(src(value), { 'guid-B': { Pset_X: { P: text } } }).split('\n').find(line => /^#30\d=IFCPROPERTYS/.test(line));
            expect(added("IFCIDENTIFIER('5')", '7')).toBe("#301=IFCPROPERTYSINGLEVALUE('P',$,IFCIDENTIFIER('7'),$);");
            expect(added('IFCVOLUMEMEASURE(1.5)', '2,5')).toBe("#301=IFCPROPERTYSINGLEVALUE('P',$,IFCVOLUMEMEASURE(2.5),$);");
        });

        it('reports a value that changes the type', () => {
            const { retyped } = write(singleValue('IFCREAL(1.5)'), { 'guid-A': { Pset_X: { P: 'asi 2' } } });
            expect(JSON.stringify(retyped)).toBe(JSON.stringify([{ guid: 'guid-A', pset: 'Pset_X', property: 'P', from: 'IFCREAL', to: 'IFCLABEL' }]));
            expect(write(singleValue('IFCREAL(1.5)'), { 'guid-A': { Pset_X: { P: '2' } } }).retyped.length).toBe(0);
        });

        it('tells beforehand which values do not fit', () => {
            const { misfit } = window.IfcExport;
            const results = [['number', '1,5'], ['number', 'x'], ['integer', '2'], ['integer', '2.5'], ['logical', 'ano'], ['logical', 'TRUE'],
                [['A', 'B'], 'A, B'], [['A', 'B'], 'C'], ['complex', 'x'], ['special', 'x'], [undefined, 'x'], ['number', '']].map(args => misfit(...args));
            expect(JSON.stringify(results)).toBe('[null,"retype",null,"retype","retype",null,null,"retype","refused","retype",null,null]');
        });
    });

    describe('record layout', () => {
        it('reads records spread over several lines, several per line and with comments', () => {
            const src = ifc(`#100=IFCPROPERTYSET('pset-guid',#5,
  'Pset_X',$,
  (#200)); #200 = IFCPROPERTYSINGLEVALUE( 'P' , $ , /* old; */ IFCLABEL('a;b') , $ ); ${REL_A}`);
            const out = run(src, { 'guid-A': { Pset_X: { P: 'new' } } });
            expect((out.match(/\bIFCPROPERTYSET\(/g) || []).length).toBe(1);
            expect((out.match(/'P'/g) || []).length).toBe(1);
            expect(readBack(out)['guid-A'].Pset_X.P).toBe('new');
        });

        it('keeps CRLF line endings and everything it did not change', () => {
            const src = singleValue("IFCLABEL('old')").replace(/\n/g, '\r\n');
            const out = run(src, { 'guid-A': { Pset_X: { P: 'new', Q: 'x' } } });
            expect(/[^\r]\n/.test(out)).toBe(false);
            expect(out.startsWith(src.slice(0, src.indexOf('#100=')))).toBe(true);
        });
    });
});
