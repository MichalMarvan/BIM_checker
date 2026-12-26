/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
// IDS 1.0 semantics as written in the buildingSMART user manual:
// units.md, property-facet.md (value tables), restrictions.md, entity-facet.md.

describe('IDS semantics', () => {
    const UNITS = `#1=IFCPROJECT('p',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4,#5,#6,#7,#8,#9,#40));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#4=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);
#5=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#6=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);
#7=IFCSIUNIT(*,.POWERUNIT.,.KILO.,.WATT.);
#8=IFCDERIVEDUNIT((#20,#21),.MASSDENSITYUNIT.,$);
#9=IFCDERIVEDUNIT((#22,#23),.VOLUMETRICFLOWRATEUNIT.,$);
#20=IFCDERIVEDUNITELEMENT(#5,1);
#21=IFCDERIVEDUNITELEMENT(#30,-3);
#22=IFCDERIVEDUNITELEMENT(#31,3);
#23=IFCDERIVEDUNITELEMENT(#32,-1);
#30=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#31=IFCSIUNIT(*,.LENGTHUNIT.,.DECI.,.METRE.);
#32=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);
#33=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);
#34=IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(0.5555555555555556),#33);
#35=IFCCONVERSIONBASEDUNITWITHOFFSET(#36,.THERMODYNAMICTEMPERATUREUNIT.,'Fahrenheit',#34,-459.67);
#36=IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);
#37=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);
#40=IFCDERIVEDUNIT((#41,#42),.SOUNDPRESSUREUNIT.,$);
#41=IFCDERIVEDUNITELEMENT(#5,1);
#42=IFCDERIVEDUNITELEMENT(#30,-1);`;

    function ifc(body, schema = 'IFC4') {
        return `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${UNITS}\n${body}\nENDSEC;\nEND-ISO-10303-21;`;
    }

    function wallWith(property) {
        const entities = IFCParserCore.parseIFCContent(ifc(`#10=IFCWALL('w',$,'W',$,$,$,$,$,$);
#11=IFCPROPERTYSET('s',$,'S',$,(#12));
#12=${property};
#13=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#11);`), 't.ifc');
        return entities.find(entity => entity.entity === 'IFCWALL');
    }

    const single = value => `IFCPROPERTYSINGLEVALUE('P',$,${value},$)`;
    const simple = value => ({ type: 'simple', value: String(value) });
    const range = (...facets) => ({ type: 'restriction', base: 'xs:double', facets: facets.map(([type, value]) => ({ type, value: String(value) })) });

    function passes(property, value, dataType) {
        const facet = { type: 'property', propertySet: simple('S'), baseName: simple('P'), value, dataType };
        return ValidationEngine.checkPropertyFacet(wallWith(property), facet, true, null);
    }

    function siValue(property) {
        return wallWith(property).properties[0].values[0].value;
    }

    describe('units', () => {
        const cases = [
            ['IFCLENGTHMEASURE(1500.)', 1.5], ['IFCPOSITIVELENGTHMEASURE(1500.)', 1.5], ['IFCNONNEGATIVELENGTHMEASURE(1500.)', 1.5],
            ['IFCAREAMEASURE(10000.)', 1], ['IFCMASSMEASURE(5.)', 5], ['IFCPOWERMEASURE(2.)', 2000],
            ['IFCMASSDENSITYMEASURE(2400.)', 2400], ['IFCVOLUMETRICFLOWRATEMEASURE(500.)', 0.5],
            ['IFCTHERMODYNAMICTEMPERATUREMEASURE(20.)', 293.15],
            // no project unit declared for these: the value is already in the default unit
            ['IFCMASSPERLENGTHMEASURE(7.)', 7], ['IFCMASSFLOWRATEMEASURE(3.)', 3], ['IFCAREADENSITYMEASURE(12.)', 12],
            ['IFCSECTIONALAREAINTEGRALMEASURE(4.)', 4], ['IFCTEMPERATUREGRADIENTMEASURE(4.)', 4], ['IFCPRESSUREMEASURE(4.)', 4]
        ];
        for (const [literal, expected] of cases) {
            it(`${literal} is ${expected} in the IDS default unit`, () => {
                expect(Math.abs(siValue(single(literal)) - expected) < 1e-9 * Math.max(1, expected)).toBe(true);
            });
        }

        it('converts an explicit unit with offset (32 °F is 273.15 K)', () => {
            const value = siValue("IFCPROPERTYSINGLEVALUE('P',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(32.),#35)");
            expect(Math.abs(value - 273.15) < 1e-9).toBe(true);
        });

        it('converts grams to kilograms', () => {
            expect(siValue("IFCPROPERTYSINGLEVALUE('P',$,IFCMASSMEASURE(500.),#37)")).toBe(0.5);
        });

        it('uses the unit of the enumeration', () => {
            const entities = IFCParserCore.parseIFCContent(ifc(`#10=IFCWALL('w',$,'W',$,$,$,$,$,$);
#11=IFCPROPERTYSET('s',$,'S',$,(#12));
#12=IFCPROPERTYENUMERATEDVALUE('P',$,(IFCMASSMEASURE(500.)),#14);
#14=IFCPROPERTYENUMERATION('E',(IFCMASSMEASURE(500.)),#37);
#13=IFCRELDEFINESBYPROPERTIES('r',$,$,$,(#10),#11);`), 't.ifc');
            expect(entities.find(e => e.entity === 'IFCWALL').properties[0].values[0].value).toBe(0.5);
        });

        it('converts attribute values as well', () => {
            const door = IFCParserCore.parseIFCContent(ifc("#10=IFCDOOR('d',$,'D',$,$,$,$,$,2100.,900.,$,$,$);"), 't.ifc').find(e => e.entity === 'IFCDOOR');
            const ctx = {
                getAttributes: () => ['GlobalId', 'OwnerHistory', 'Name', 'Description', 'ObjectType', 'ObjectPlacement', 'Representation', 'Tag', 'OverallHeight', 'OverallWidth'],
                getAttributeType: (_cls, name) => name.startsWith('Overall') ? 'IFCPOSITIVELENGTHMEASURE' : 'IFCLABEL'
            };
            const facet = { type: 'attribute', name: simple('OverallHeight'), value: simple('2.1') };
            expect(ValidationEngine.checkAttributeFacet(door, facet, true, ctx)).toBe(true);
        });
    });

    describe('bounded values', () => {
        const over2upTo5 = range(['minExclusive', 2], ['maxInclusive', 5]);
        const rows = [
            [over2upTo5, 3, 4, true], [over2upTo5, null, 4, false], [over2upTo5, 3, null, false], [over2upTo5, 2, 3, false],
            [over2upTo5, 3, 5, true], [simple(3), 2, 4, true], [simple(2), 2, 4, true], [simple(2), 2, null, true],
            [simple(2), null, 2, true], [simple(5), 2, 4, false], [simple(5), null, 4, false],
            [over2upTo5, null, null, false], [simple(3), null, null, false], [undefined, 2, null, true]
        ];
        const literal = value => value === null ? '$' : `IFCREAL(${value}.)`;
        for (const [value, lower, upper, expected] of rows) {
            const label = value === over2upTo5 ? '>2 and ≤5' : value?.value ?? 'no value';
            it(`${label} against lower ${lower}, upper ${upper} is ${expected}`, () => {
                expect(passes(`IFCPROPERTYBOUNDEDVALUE('P',$,${literal(upper)},${literal(lower)},$,$)`, value, 'IFCREAL')).toBe(expected);
            });
        }
        it('with a set point needs one of the stated values (official case bounded 4/4)', () => {
            const property = "IFCPROPERTYBOUNDEDVALUE('P',$,IFCREAL(5.),IFCREAL(1.),$,IFCREAL(3.))";
            for (const [value, expected] of [[1, true], [5, true], [3, true], [2, false]]) {
                expect(passes(property, simple(value), 'IFCREAL')).toBe(expected);
            }
        });
    });

    describe('lists', () => {
        const list = "IFCPROPERTYLISTVALUE('P',$,(IFCREAL(3.),IFCREAL(9.)),$)";
        it('one matching item is enough for a single value', () => {
            expect(passes(list, simple(3), 'IFCREAL')).toBe(true);
        });
        it('every item must respect a range', () => {
            expect(passes(list, range(['maxInclusive', 5]), 'IFCREAL')).toBe(false);
            expect(passes(list, range(['maxInclusive', 9]), 'IFCREAL')).toBe(true);
        });
    });

    describe('tolerance', () => {
        it('applies to a single value', () => {
            expect(passes(single('IFCREAL(1.000001)'), simple('1.0'), 'IFCREAL')).toBe(true);
            expect(passes(single('IFCREAL(1.00001)'), simple('1.0'), 'IFCREAL')).toBe(false);
        });
        const rows = [
            ['0.99999999', 'minExclusive', false], ['1.', 'minExclusive', false], ['1.00000001', 'minExclusive', true],
            ['0.99999999', 'minInclusive', false], ['1.', 'minInclusive', true], ['1.00000001', 'maxInclusive', false],
            ['0.99999999', 'maxExclusive', true], ['1.', 'maxExclusive', false], ['1.00000001', 'maxExclusive', false]
        ];
        for (const [value, bound, expected] of rows) {
            it(`does not widen ranges: ${value} against ${bound} 1.0 is ${expected}`, () => {
                expect(passes(single(`IFCREAL(${value})`), range([bound, '1.0']), 'IFCREAL')).toBe(expected);
            });
        }
        it('does not let the unit conversion itself push a value over its bound', () => {
            for (const mm of [2300, 1100, 4100, 8200, 290]) {
                const property = single(`IFCLENGTHMEASURE(${mm}.)`);
                expect(passes(property, range(['minInclusive', mm / 1000], ['maxInclusive', mm / 1000]), 'IFCLENGTHMEASURE')).toBe(true);
                expect(passes(property, range(['minExclusive', mm / 1000]), 'IFCLENGTHMEASURE')).toBe(false);
            }
        });
    });

    describe('booleans', () => {
        for (const [text, expected] of [['true', true], ['1', true], ['false', false], ['0', false], ['TRUE', false]]) {
            it(`.T. against "${text}" is ${expected}`, () => {
                expect(passes(single('IFCBOOLEAN(.T.)'), simple(text), 'IFCBOOLEAN')).toBe(expected);
            });
        }
        it('.F. matches "0"', () => {
            expect(passes(single('IFCBOOLEAN(.F.)'), simple('0'), 'IFCBOOLEAN')).toBe(true);
        });
    });

    describe('XSD patterns', () => {
        const rows = [
            ['\\p{Lu}[a-z]+', 'Karel', true], ['[\\i-[:]][\\c-[:]]*', 'abc', true], ['[\\i-[:]][\\c-[:]]*', 'a:c', false],
            ['[a-z-[aeiou]]+', 'bcd', true], ['[a-z-[aeiou]]+', 'bad', false], ['[^a-z-[A-Z]]', '5', true], ['[^a-z-[A-Z]]', 'X', false],
            ['a$b^', 'a$b^', true], ['\\p{L}+', 'Žižkov', true], ['A|B', 'AB', false], ['[A-Z]{2}\\d{3}', 'SO127', true],
            ['\\p{Lu}\\-\\d', 'A-1', true], ['DT\\-[\\w\\-.]+', 'DT-a.b', true], ['[\\w-]+', 'a-b', true], ['\\p{IsBasicLatin}+', 'abc', true], ['\\p{IsBasicLatin}+', 'á', false],
            ['[\\D]+', 'abc', true], ['[^\\D]+', '123', true], ['.', '😀', true], ['DT[0-9]{2}', 'DT01', true], ['a\\/b', 'a/b', true]
        ];
        for (const [pattern, text, expected] of rows) {
            it(`${pattern} on "${text}" is ${expected}`, () => {
                const constraint = { type: 'restriction', base: 'xs:string', facets: [{ type: 'pattern', value: pattern }] };
                expect(ValidationEngine.matchValue(text, constraint, 'IFCLABEL')).toBe(expected);
            });
        }

        it('warns that ^ and $ are ordinary characters in an IDS pattern', async () => {
            const spec = {
                name: 's', ifcVersions: ['IFC4'], minOccurs: 0, maxOccurs: 'unbounded', requirements: [],
                applicability: [{ type: 'entity', name: { type: 'restriction', facets: [{ type: 'pattern', value: '^IFCWALL$' }] } }]
            };
            const result = await ValidationEngine.validateBatch([], spec, { ifcSchema: 'IFC4', context: {} });
            expect(result.warnings.length).toBe(1);
            expect(result.warnings[0].includes('^IFCWALL$')).toBe(true);
        });
    });

    describe('material properties', () => {
        const forms = {
            IFC4: "#12=IFCMATERIALPROPERTIES('Pset_M',$,(#13),#11);",
            IFC2X3: "#12=IFCEXTENDEDMATERIALPROPERTIES(#11,(#13),$,'Pset_M');"
        };
        for (const [schema, record] of Object.entries(forms)) {
            it(`belong to the material (${schema})`, () => {
                const entities = IFCParserCore.parseIFCContent(ifc(`#11=IFCMATERIAL('Beton');\n${record}\n#13=${single("IFCLABEL('x')")};`, schema), 't.ifc');
                const material = entities.find(entity => entity.entity === 'IFCMATERIAL');
                const facet = { type: 'property', propertySet: simple('Pset_M'), baseName: simple('P'), value: simple('x') };
                expect(ValidationEngine.checkPropertyFacet(material, facet, true, null)).toBe(true);
            });
        }

        it('all material associations of an object count', () => {
            const wall = IFCParserCore.parseIFCContent(ifc(`#10=IFCWALL('w',$,'W',$,$,$,$,$,$);
#11=IFCMATERIAL('A');\n#12=IFCMATERIAL('B');
#13=IFCRELASSOCIATESMATERIAL('r1',$,$,$,(#10),#11);
#14=IFCRELASSOCIATESMATERIAL('r2',$,$,$,(#10),#12);`), 't.ifc').find(entity => entity.entity === 'IFCWALL');
            expect(wall.materials).toEqual(['A', 'B']);
        });
    });

    describe('predefined type', () => {
        // Attribute positions of the few classes used below.
        const ctx = {
            ifcVersion: 'IFC2X3',
            getPredefinedTypeIndex: cls => ({ IFCAIRTERMINALTYPE: 9, IFCWALLTYPE: 9, IFCWALL: 8 })[cls] ?? null,
            getAttributeIndex: (cls, name) => (name === 'ElementType' && cls.endsWith('TYPE')) ? 8 : (name === 'ObjectType' && !cls.endsWith('TYPE') ? 4 : null)
        };
        function matches(records, entityType, idsEntity, predefinedType) {
            const entities = IFCParserCore.parseIFCContent(ifc(records, 'IFC2X3'), 't.ifc');
            const facet = { type: 'entity', name: simple(idsEntity), predefinedType: simple(predefinedType) };
            return ValidationEngine.checkEntityFacet(entities.find(entity => entity.entity === entityType), facet, ctx);
        }
        const terminal = (elementType, value) => `#10=IFCFLOWTERMINAL('t',$,'T',$,$,$,$,$);
#11=IFCAIRTERMINALTYPE('y',$,'Y',$,$,$,$,$,${elementType},.${value}.);
#12=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#11);`;
        const wall = (own, type) => `#10=IFCWALL('t',$,'T',$,'OWN',$,$,$,.${own}.);
#11=IFCWALLTYPE('y',$,'Y',$,$,$,$,$,'CUSTOM',.${type}.);
#12=IFCRELDEFINESBYTYPE('r',$,$,$,(#10),#11);`;

        it('of an IFC2X3 occurrence comes from its type object', () => {
            expect(matches(terminal('$', 'GRILLE'), 'IFCFLOWTERMINAL', 'IFCAIRTERMINAL', 'GRILLE')).toBe(true);
            expect(matches(terminal('$', 'GRILLE'), 'IFCFLOWTERMINAL', 'IFCAIRTERMINAL', 'DIFFUSER')).toBe(false);
            expect(matches(terminal("'CUSTOM-VENT'", 'USERDEFINED'), 'IFCFLOWTERMINAL', 'IFCAIRTERMINAL', 'CUSTOM-VENT')).toBe(true);
        });
        it('of the type object has priority over the occurrence', () => {
            expect(matches(wall('SHEAR', 'PARTITIONING'), 'IFCWALL', 'IFCWALL', 'PARTITIONING')).toBe(true);
            expect(matches(wall('SHEAR', 'PARTITIONING'), 'IFCWALL', 'IFCWALL', 'SHEAR')).toBe(false);
            expect(matches(wall('SHEAR', 'USERDEFINED'), 'IFCWALL', 'IFCWALL', 'CUSTOM')).toBe(true);
        });
        it('falls back to the occurrence when the type does not define it', () => {
            expect(matches(wall('SHEAR', 'NOTDEFINED'), 'IFCWALL', 'IFCWALL', 'SHEAR')).toBe(true);
            expect(matches(wall('USERDEFINED', 'NOTDEFINED'), 'IFCWALL', 'IFCWALL', 'OWN')).toBe(true);
        });
    });
});
