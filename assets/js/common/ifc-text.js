/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * IFCText — IFC content of any size.
 *
 * A JavaScript string ends at about 512 MB. Smaller files stay strings; larger ones
 * are kept as a Blob (or bytes) and read in pieces that end between STEP records, so
 * every piece can be parsed on its own.
 */
(function(global) {
    'use strict';

    const MAX_TEXT_BYTES = 256 * 1024 * 1024;
    const PIECE_BYTES = 32 * 1024 * 1024;
    const HEAD_BYTES = 1024 * 1024;
    const MAX_RECORD_BYTES = 64 * 1024 * 1024;

    const isBlob = content => typeof Blob !== 'undefined' && content instanceof Blob;
    const isText = content => typeof content === 'string';
    const toBytes = content => (content instanceof ArrayBuffer
        ? new Uint8Array(content) : new Uint8Array(content.buffer, content.byteOffset, content.byteLength));

    function sizeOf(content) {
        return isText(content) ? content.length : content?.size ?? content?.byteLength ?? 0;
    }

    /** Position after the last `;` outside strings and comments, 0 when there is none. */
    function lastRecordEnd(text) {
        const stop = /['/;]/g;
        let end = 0;
        for (let match = stop.exec(text); match; match = stop.exec(text)) {
            const at = match.index;
            if (match[0] === ';') {
                end = at + 1;
            } else if (match[0] === "'" || text[at + 1] === '*') {
                const close = match[0] === "'" ? text.indexOf("'", at + 1) : text.indexOf('*/', at + 2);
                if (close === -1) {
                    return end;
                }
                stop.lastIndex = close + (match[0] === "'" ? 1 : 2);
            }
        }
        return end;
    }

    /** Joins decoded parts of a file into pieces of whole records. */
    function joiner(encoding) {
        const decoder = new TextDecoder(encoding);
        let rest = '';
        return (bytes, last) => {
            const text = rest + decoder.decode(bytes, { stream: !last });
            const end = last ? text.length : lastRecordEnd(text);
            rest = text.slice(end);
            return text.slice(0, end);
        };
    }

    /** Pieces of the text, synchronously. A Blob can be read this way only in a worker. */
    function* pieces(content, encoding = 'utf-8', pieceBytes = PIECE_BYTES) {
        if (isText(content)) {
            yield content;
            return;
        }
        const size = sizeOf(content), join = joiner(encoding);
        const read = isBlob(content)
            ? (from, to) => new global.FileReaderSync().readAsArrayBuffer(content.slice(from, to))
            : (from, to) => toBytes(content).subarray(from, to);
        for (let from = 0; from < size; from += pieceBytes) {
            yield join(read(from, from + pieceBytes), from + pieceBytes >= size);
        }
    }

    /** The same for the main thread. */
    async function* read(content, pieceBytes = PIECE_BYTES) {
        if (!isBlob(content)) {
            yield* pieces(content, 'utf-8', pieceBytes);
            return;
        }
        const join = joiner('utf-8');
        for (let from = 0; from < content.size; from += pieceBytes) {
            yield join(await content.slice(from, from + pieceBytes).arrayBuffer(), from + pieceBytes >= content.size);
        }
    }

    /** Beginning of the file with its header; the whole text when it is a string. */
    async function head(content) {
        if (isText(content)) {
            return content;
        }
        const part = content.slice(0, HEAD_BYTES);
        return new TextDecoder().decode(isBlob(part) ? await part.arrayBuffer() : part);
    }

    /** Text of a Blob or File, or the Blob itself when the text would be too long. */
    async function fromBlob(blob) {
        return blob.size > MAX_TEXT_BYTES ? blob : new TextDecoder().decode(await blob.arrayBuffer());
    }

    /**
     * Content for an IndexedDB record. Chromium never finishes writing a string or an array
     * over 127 MB and reports no error; a Blob goes to the disk on its own.
     */
    function storable(content) {
        return !isBlob(content) && sizeOf(content) > MAX_RECORD_BYTES ? new Blob([content]) : content;
    }

    /** Copy of a part of a long text that does not keep the whole text in memory. */
    function detach(text) {
        return text && text.length > 12 ? ` ${text}`.slice(1) : text;
    }

    global.IFCText = Object.freeze({ MAX_TEXT_BYTES, isText, isBlob, sizeOf, pieces, read, head, fromBlob, storable, detach });
})(typeof self !== 'undefined' ? self : window);
