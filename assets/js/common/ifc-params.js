/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */
/**
 * IfcParams — utilities for parsing IFC entity parameter strings.
 * Handles quoted strings with '' escape, nested parentheses.
 */
window.IfcParams = (function() {
    'use strict';

    function splitIfcParams(s) {
        if (!s || !s.length) return [];
        const out = [];
        let buf = '';
        let depth = 0;
        let inString = false;
        for (let i = 0; i < s.length; i++) {
            const ch = s[i];
            if (inString) {
                buf += ch;
                if (ch === "'") {
                    if (s[i + 1] === "'") { buf += s[++i]; continue; } // escaped quote
                    inString = false;
                }
                continue;
            }
            if (ch === "'") { inString = true; buf += ch; continue; }
            if (ch === '(') { depth++; buf += ch; continue; }
            if (ch === ')') { depth--; buf += ch; continue; }
            if (ch === ',' && depth === 0) { out.push(buf); buf = ''; continue; }
            buf += ch;
        }
        if (buf.length) out.push(buf);
        return out;
    }

    function unwrapEnumValue(s) {
        if (!s) return null;
        const trimmed = s.trim();
        if (!trimmed || trimmed === '$') return null;
        const m = trimmed.match(/^\.(.+)\.$/);
        return m ? m[1] : null;
    }

    function unwrapString(s) {
        if (!s) return null;
        const trimmed = s.trim();
        if (!trimmed || trimmed === '$') return null;
        const m = trimmed.match(/^'(.*)'$/s);
        if (!m) return null;
        return decodeIFCString(m[1].replace(/''/g, "'"));
    }

    function decodeIFCString(value) {
        if (!value || !value.includes('\\')) return value;
        const units = (hex, size, toText) => {
            let out = '';
            for (let i = 0; i < hex.length; i += size) out += toText(parseInt(hex.slice(i, i + size), 16));
            return out;
        };
        // Single pass: `\\` is one backslash, so what follows it must not be read as a directive.
        return value.replace(/\\\\|\\S\\([\s\S])|\\[Xx]\\([0-9A-Fa-f]{2})|\\[Xx]2\\([0-9A-Fa-f]+)\\[Xx]0\\|\\[Xx]4\\([0-9A-Fa-f]+)\\[Xx]0\\/g,
            (match, shifted, byte, utf16, utf32) => {
                if (shifted !== undefined) return String.fromCharCode(shifted.charCodeAt(0) + 128);
                if (byte !== undefined) return String.fromCharCode(parseInt(byte, 16));
                if (utf16 !== undefined) return units(utf16, 4, code => String.fromCharCode(code));
                if (utf32 !== undefined) return units(utf32, 8, code => code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD');
                return '\\';
            });
    }

    return { splitIfcParams, unwrapEnumValue, unwrapString, decodeIFCString };
})();
