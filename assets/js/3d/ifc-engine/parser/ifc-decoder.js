// IFC string encoding decoder.
// Supports \S\, \X\HH, \X2\...\X0\, \X4\...\X0\ formats per ISO 10303-21.
// Adapted from BIM_checker/assets/js/common/ifc-parser-core.js (decodeIFCString).

export function decodeIFCString(str) {
    if (!str || !str.includes('\\')) return str;
    const units = (hex, size, toText) => {
        let out = '';
        for (let i = 0; i < hex.length; i += size) out += toText(parseInt(hex.slice(i, i + size), 16));
        return out;
    };
    // Single pass: `\\` is one backslash, so what follows it must not be read as a directive.
    return str.replace(/\\\\|\\S\\([\s\S])|\\[Xx]\\([0-9A-Fa-f]{2})|\\[Xx]2\\([0-9A-Fa-f]+)\\[Xx]0\\|\\[Xx]4\\([0-9A-Fa-f]+)\\[Xx]0\\/g,
        (match, shifted, byte, utf16, utf32) => {
            if (shifted !== undefined) return String.fromCharCode(shifted.charCodeAt(0) + 128);
            if (byte !== undefined) return String.fromCharCode(parseInt(byte, 16));
            if (utf16 !== undefined) return units(utf16, 4, code => String.fromCharCode(code));
            if (utf32 !== undefined) return units(utf32, 8, code => code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD');
            return '\\';
        });
}
