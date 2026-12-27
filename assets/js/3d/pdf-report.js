// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// PDF report made of headings, texts and pictures. jsPDF's own fonts lack Czech letters, so a font is embedded.

const FONT_FILE = new URL('../../fonts/dejavu-sans-subset.ttf', import.meta.url);
const FONT = 'DejaVu';
const PAGE = { width: 210, height: 297, margin: 18 };
const WIDTH = PAGE.width - 2 * PAGE.margin;
const MAX_PICTURE_HEIGHT = 110;
const MM_PER_POINT = 0.3528;
const LINE = 1.35;

async function fontData() {
    const bytes = new Uint8Array(await (await fetch(FONT_FILE)).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) {
        text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(text);
}

/**
 * @param {string} title
 * @param {Array<{heading: string, blocks: Array<{text?: string, note?: string, image?: string}>}>} sections -
 *   text is normal, note is small and grey, image is a data URL
 * @returns {Promise<object>} jsPDF document
 */
export async function buildReport(title, sections) {
    const { jsPDF } = await import('../vendor/optional/jspdf.js');
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    doc.addFileToVFS('font.ttf', await fontData());
    doc.addFont('font.ttf', FONT, 'normal');
    doc.setFont(FONT);
    doc.setProperties({ title });

    let y = PAGE.margin;
    const room = height => {
        if (y + height > PAGE.height - PAGE.margin) {
            doc.addPage();
            y = PAGE.margin;
        }
    };
    const write = (text, size, color, after) => {
        doc.setFontSize(size);
        doc.setTextColor(color);
        const height = size * MM_PER_POINT * LINE;
        for (const line of doc.splitTextToSize(String(text), WIDTH)) {
            room(height);
            doc.text(line, PAGE.margin, y + size * MM_PER_POINT);
            y += height;
        }
        y += after;
    };
    const draw = image => {
        const { width, height } = doc.getImageProperties(image);
        const scale = Math.min(WIDTH / width, MAX_PICTURE_HEIGHT / height);
        room(height * scale);
        doc.addImage(image, PAGE.margin, y, width * scale, height * scale, undefined, 'FAST');
        y += height * scale + 4;
    };

    write(title, 20, '#111827', 1);
    write(new Date().toLocaleString(document.documentElement.lang || undefined), 9, '#6b7280', 6);
    for (const { heading, blocks } of sections) {
        room(24);
        y += 3;
        write(heading, 14, '#4338ca', 2);
        for (const { text, note, image } of blocks) {
            if (text) {
                write(text, 10, '#111827', 0.5);
            }
            if (note) {
                write(note, 8.5, '#6b7280', 2);
            }
            if (image) {
                draw(image);
            }
        }
    }
    const pages = doc.getNumberOfPages();
    for (let page = 1; page <= pages; page++) {
        doc.setPage(page);
        doc.setFontSize(8);
        doc.setTextColor('#6b7280');
        doc.text(`${page} / ${pages}`, PAGE.width - PAGE.margin, PAGE.height - 10, { align: 'right' });
    }
    return doc;
}
