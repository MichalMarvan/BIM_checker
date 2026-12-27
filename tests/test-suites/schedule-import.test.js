// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan

describe('3D viewer: schedules of Primavera and MS Project', () => {
    const DIR = '../../assets/js/3d/ifc-engine/schedule/';
    const xer = tasks => ['ERMHDR\t20.12\t2026-01-05\tProject', '%T\tPROJECT', '%F\tproj_id\tproj_short_name', '%R\t1\tMOST',
        '%T\tTASK', '%F\ttask_id\ttask_name\tearly_start_date\tearly_end_date\ttarget_start_date\ttarget_end_date',
        ...tasks.map(task => `%R\t${task.join('\t')}`), '%E'].join('\r\n');
    const project = tasks => `<?xml version="1.0" encoding="UTF-8"?><Project xmlns="http://schemas.microsoft.com/project"><Name>Most</Name><Tasks>${tasks
        .map(([uid, name, start, end]) => `<Task><UID>${uid}</UID><Name>${name}</Name><Start>${start}T08:00:00</Start><Finish>${end}T17:00:00</Finish></Task>`).join('')}</Tasks></Project>`;

    it('reads tasks of both formats', async () => {
        const { parseP6Xer } = await import(`${DIR}p6-xer-parser.js`);
        const { parseMsProjectXml } = await import(`${DIR}msproject-xml-parser.js`);
        const primavera = parseP6Xer(xer([['7', 'Piles', '', '', '2026-03-01 08:00', '2026-03-05 16:00']]));
        expect(primavera.name).toBe('MOST');
        expect([primavera.tasks[0].start, primavera.tasks[0].end]).toEqual(['2026-03-01', '2026-03-05']);
        const microsoft = parseMsProjectXml(project([['0', 'Summary', '2026-03-01', '2026-03-09'], ['1', 'Piles', '2026-03-01', '2026-03-05']]));
        expect(microsoft.tasks.map(task => task.name)).toEqual(['Piles']);
    });

    it('leaves out tasks that end before they start', async () => {
        const { parseP6Xer } = await import(`${DIR}p6-xer-parser.js`);
        const { parseMsProjectXml } = await import(`${DIR}msproject-xml-parser.js`);
        const primavera = parseP6Xer(xer([['1', 'Good', '', '', '2026-03-01 08:00', '2026-03-05 16:00'], ['2', 'Bad', '', '', '2026-04-05 08:00', '2026-02-01 16:00']]));
        expect(primavera.tasks.map(task => task.name)).toEqual(['Good']);
        expect(primavera.projectStart).toBe('2026-03-01');
        expect(parseMsProjectXml(project([['1', 'Good', '2026-03-01', '2026-03-05'], ['2', 'Bad', '2026-04-05', '2026-02-01']])).tasks.map(task => task.name)).toEqual(['Good']);
    });

    it('reads names in the encoding of Windows, UTF-8 and UTF-16', async () => {
        const { decodeScheduleText } = await import(`${DIR}decode-text.js`);
        const windows = new Uint8Array([0x8e, 0x65, 0x6c, 0x65, 0x7a, 0x6f, 0x20, 0xf8, 0xed, 0x6d, 0x73, 0x79]);
        expect(decodeScheduleText(windows.buffer)).toBe('Železo římsy');
        expect(decodeScheduleText(new TextEncoder().encode('Železo římsy').buffer)).toBe('Železo římsy');
        expect(decodeScheduleText(new Uint8Array([0xff, 0xfe, 0x7d, 0x01, 0x65, 0x00]).buffer)).toBe('Že');
        const declared = new Uint8Array([...new TextEncoder().encode('<?xml version="1.0" encoding="windows-1252"?><a>'), 0xe9]);
        expect(decodeScheduleText(declared.buffer).endsWith('é')).toBe(true);
    });
});
