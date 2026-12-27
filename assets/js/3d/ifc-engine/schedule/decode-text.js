// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan
// Text of an exported schedule. Primavera and Excel write it in the encoding of Windows, not in UTF-8.

const FALLBACK = 'windows-1250';

/** @param {ArrayBuffer} buffer @returns {string} */
export function decodeScheduleText(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
        return new TextDecoder('utf-16le').decode(bytes);
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
        return new TextDecoder('utf-16be').decode(bytes);
    }
    const start = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
    const declared = /^\s*<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(start)?.[1];
    for (const encoding of [declared, 'utf-8']) {
        try {
            return new TextDecoder(encoding, { fatal: true }).decode(bytes);
        } catch {
            // Neither the declared encoding nor UTF-8: the text comes from Windows.
        }
    }
    return new TextDecoder(FALLBACK).decode(bytes);
}
