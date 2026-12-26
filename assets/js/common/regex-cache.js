/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */
/* ===========================================
   BIM CHECKER - REGEX CACHE
   Caches compiled RegExp objects for reuse
   =========================================== */

const RegexCache = (function() {
    const cache = new Map();

    /**
     * Get or create a compiled regex for the given pattern
     * @param {string} pattern - The regex pattern
     * @param {string} [flags=''] - Optional regex flags
     * @returns {RegExp} Compiled regex
     */
    function get(pattern, flags = '') {
        const key = `${pattern}|||${flags}`;

        if (!cache.has(key)) {
            cache.set(key, new RegExp(pattern, flags));
        }

        return cache.get(key);
    }

    // XSD multi-character escapes as the content of a JS character class (flag u).
    const NAME_START = ':_\\p{L}\\p{Nl}';
    const CLASS_ESCAPES = {
        d: '\\p{Nd}',
        s: ' \\t\\n\\r',
        w: '\\p{L}\\p{M}\\p{N}\\p{S}',
        i: NAME_START,
        c: `${NAME_START}\\-.\\p{Nd}\\p{M}\\u00B7`
    };
    const UNICODE_BLOCKS = {
        BasicLatin: '\\u0000-\\u007F',
        'Latin-1Supplement': '\\u0080-\\u00FF',
        'LatinExtended-A': '\\u0100-\\u017F',
        'LatinExtended-B': '\\u0180-\\u024F',
        GreekandCoptic: '\\u0370-\\u03FF',
        Greek: '\\u0370-\\u03FF',
        Cyrillic: '\\u0400-\\u04FF',
        LatinExtendedAdditional: '\\u1E00-\\u1EFF',
        GeneralPunctuation: '\\u2000-\\u206F',
        CurrencySymbols: '\\u20A0-\\u20CF',
        LetterlikeSymbols: '\\u2100-\\u214F',
        NumberForms: '\\u2150-\\u218F',
        Arrows: '\\u2190-\\u21FF',
        MathematicalOperators: '\\u2200-\\u22FF'
    };

    const quoteChar = char => /[\\^$.*+?()[\]{}|/-]/.test(char) ? `\\${char}` : char;

    /**
     * Translates an XML Schema regular expression to a JS one (flag u). XSD has character
     * class subtraction, \i \c and Unicode blocks, and treats ^ and $ as ordinary characters.
     */
    function translateXsd(pattern) {
        const chars = Array.from(pattern);
        let at = 0;

        // One escape sequence → { char } or { set, negated }.
        function readEscape(insideClass) {
            const char = chars[++at];
            at++;
            if (char === undefined) {
                throw new SyntaxError('Trailing backslash');
            }
            if (char === 'p' || char === 'P') {
                const end = chars.indexOf('}', at);
                if (chars[at] !== '{' || end === -1) {
                    throw new SyntaxError('Invalid property escape');
                }
                const name = chars.slice(at + 1, end).join('');
                at = end + 1;
                const block = name.startsWith('Is') ? UNICODE_BLOCKS[name.slice(2)] : `\\p{${name}}`;
                if (!block) {
                    throw new SyntaxError(`Unknown block ${name}`);
                }
                return { set: block, negated: char === 'P' };
            }
            const set = CLASS_ESCAPES[char.toLowerCase()];
            if (set) {
                return { set, negated: char !== char.toLowerCase() };
            }
            if ('nrt'.includes(char)) {
                return { char: `\\${char}` };
            }
            if (/[A-Za-z0-9]/.test(char)) {
                throw new SyntaxError(`Unknown escape \\${char}`);
            }
            return { char: insideClass ? quoteChar(char) : quoteChar(char).replace('\\-', '-') };
        }

        function readClass() {
            at++;
            const negated = chars[at] === '^';
            if (negated) {
                at++;
            }
            let content = '';
            let excluded = null;
            const complements = [];
            const first = at;
            for (;;) {
                const char = chars[at];
                if (char === undefined) {
                    throw new SyntaxError('Unterminated character class');
                }
                if (char === ']' && at > first) {
                    at++;
                    break;
                }
                if (char === '-' && chars[at + 1] === '[') {
                    at++;
                    excluded = readClass();
                    if (chars[at] !== ']') {
                        throw new SyntaxError('Invalid class subtraction');
                    }
                    at++;
                    break;
                }
                let item;
                if (char === '\\') {
                    item = readEscape(true);
                } else {
                    at++;
                    item = { char: quoteChar(char) };
                }
                if (item.set) {
                    if (item.negated) {
                        complements.push(`[^${item.set}]`);
                    } else {
                        content += item.set;
                    }
                    continue;
                }
                content += item.char;
                if (chars[at] === '-' && chars[at + 1] !== ']' && chars[at + 1] !== '[' && chars[at + 1] !== undefined) {
                    at++;
                    const end = chars[at] === '\\' ? readEscape(true) : { char: quoteChar(chars[at++]) };
                    if (end.set) {
                        throw new SyntaxError('Invalid range');
                    }
                    content += `-${end.char}`;
                }
            }
            const options = [...(content ? [`[${content}]`] : []), ...complements].join('|');
            const included = negated ? `(?!${options})[\\s\\S]` : `(?:${options})`;
            return `(?:${excluded ? `(?!${excluded})` : ''}${included})`;
        }

        let out = '';
        while (at < chars.length) {
            const char = chars[at];
            if (char === '\\') {
                const item = readEscape(false);
                out += item.set ? `[${item.negated ? '^' : ''}${item.set}]` : item.char;
            } else if (char === '[') {
                out += readClass();
            } else {
                out += char === '.' ? '[^\\n\\r]' : (char === '^' || char === '$' ? `\\${char}` : char);
                at++;
            }
        }
        return out;
    }

    /**
     * Compiled XSD pattern matching a whole value, or null when it is not valid.
     * A pattern outside the XSD dialect (e.g. with \b) is tried as a JS expression.
     */
    function fromXsd(pattern) {
        const key = `xsd|||${pattern}`;
        if (!cache.has(key)) {
            let regex = null;
            for (const build of [() => new RegExp(`^(?:${translateXsd(pattern)})$`, 'u'), () => new RegExp(`^(?:${pattern})$`)]) {
                try {
                    regex = build();
                    break;
                } catch {
                    continue;
                }
            }
            cache.set(key, regex);
        }
        return cache.get(key);
    }

    /**
     * Clear the cache
     */
    function clear() {
        cache.clear();
    }

    /**
     * Get current cache size
     * @returns {number}
     */
    function size() {
        return cache.size;
    }

    return {
        get,
        fromXsd,
        clear,
        size
    };
})();

// Export for browser
if (typeof window !== 'undefined') {
    window.RegexCache = RegexCache;
}
