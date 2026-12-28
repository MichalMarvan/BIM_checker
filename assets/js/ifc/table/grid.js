/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2026 Michal Marvan */
/**
 * Scrolling grid that keeps only the visible cells in the page. It knows nothing about IFC:
 * the owner gives it rows and columns and fills the cells.
 */
window.IfcTableGrid = (function() {
    'use strict';

    const ROW_HEIGHT = 32;
    const SPARE_ROWS = 8;
    const SPARE_PIXELS = 240;

    const element = (className, role) => {
        const node = document.createElement('div');
        node.className = className;
        node.setAttribute('role', role);
        return node;
    };

    return class IfcTableGrid {
        /**
         * @param {HTMLElement} box  scrolling element
         * @param {object} owner
         * @param {(column: object) => Node} owner.header
         * @param {(row: object, column: object, cell: HTMLElement) => void} owner.cell
         * @param {(row: object, rowElement: HTMLElement) => boolean} [owner.row]  true = the row is drawn whole by the owner
         * @param {(row: object, column: object, cell: HTMLElement, key: string|null) => void} [owner.open]  cell is null for a row drawn by the owner
         * @param {(row: object) => void} [owner.toggle]  space on a row
         * @param {() => void} [owner.active]  another cell became active
         */
        constructor(box, owner) {
            this.box = box;
            this.owner = owner;
            this.rows = [];
            this.columns = [];
            this.active = { row: 0, column: 0 };
            this.drawn = new Map();
            this.moving = new WeakMap();
            this.id = `grid${Math.random().toString(36).slice(2, 8)}`;
            box.classList.add('ifc-grid');
            box.setAttribute('role', 'grid');
            box.tabIndex = 0;
            this.head = element('ifc-grid__head', 'row');
            this.head.setAttribute('aria-rowindex', '1');
            const headGroup = element('ifc-grid__headgroup', 'rowgroup');
            headGroup.append(this.head);
            this.body = element('ifc-grid__body', 'rowgroup');
            box.replaceChildren(headGroup, this.body);

            let waiting = false;
            box.addEventListener('scroll', () => {
                if (!waiting) {
                    waiting = true;
                    requestAnimationFrame(() => {
                        waiting = false;
                        this.draw();
                    });
                }
            }, { passive: true });
            new ResizeObserver(() => this.draw()).observe(box);
            box.addEventListener('keydown', event => this.onKey(event));
            this.body.addEventListener('mousedown', event => {
                const cell = event.target.closest('[role="gridcell"]');
                if (cell && !event.target.closest('input, button')) {
                    this.setActive(Number(cell.parentElement.closest('[role="row"]').dataset.index), Number(cell.dataset.column), false);
                }
            });
            this.body.addEventListener('dblclick', event => {
                if (event.target.closest('[role="gridcell"]') && !event.target.closest('input, button')) {
                    this.openActive(null);
                }
            });
        }

        /** @param {Array<{id: string, width: number, pinned?: boolean}>} columns  pinned ones first */
        setData(rows, columns) {
            this.rows = rows;
            this.columns = columns;
            this.pinnedCount = columns.filter(column => column.pinned).length;
            this.left = [];
            let left = 0;
            for (const column of columns) {
                this.left.push(left);
                left += column.width;
            }
            this.width = left;
            this.pinnedWidth = this.left[this.pinnedCount] ?? left;
            this.active.row = Math.min(this.active.row, Math.max(0, rows.length - 1));
            this.active.column = Math.min(this.active.column, Math.max(0, columns.length - 1));
            this.box.setAttribute('aria-rowcount', rows.length + 1);
            this.box.setAttribute('aria-colcount', columns.length);
            this.body.style.height = `${rows.length * ROW_HEIGHT}px`;
            this.body.style.width = this.head.style.width = `${left}px`;
            this.refresh();
        }

        /** Draw everything visible again — values or marks changed. */
        refresh() {
            // removing a cell that is being edited saves it, which asks for the head again
            this.range = null;
            this.drawn.forEach(row => row.remove());
            this.drawn.clear();
            this.draw();
        }

        columnRange() {
            const from = this.box.scrollLeft + this.pinnedWidth - SPARE_PIXELS;
            const to = this.box.scrollLeft + this.box.clientWidth + SPARE_PIXELS;
            let first = this.pinnedCount;
            while (first < this.columns.length && this.left[first] + this.columns[first].width < from) {
                first++;
            }
            let last = first;
            while (last < this.columns.length && this.left[last] < to) {
                last++;
            }
            return [first, last];
        }

        draw() {
            const range = this.columnRange();
            if (!this.range) {
                this.range = range;
                this.drawHead();
            } else if (range[0] !== this.range[0] || range[1] !== this.range[1]) {
                this.range = range;
                this.shift(this.head);
                this.drawn.forEach(row => this.shift(row));
            }
            const first = Math.max(0, Math.floor(this.box.scrollTop / ROW_HEIGHT) - SPARE_ROWS);
            const last = Math.min(this.rows.length, Math.ceil((this.box.scrollTop + this.box.clientHeight) / ROW_HEIGHT) + SPARE_ROWS);
            for (const [index, row] of this.drawn) {
                if (index < first || index >= last) {
                    this.drawn.delete(index);
                    row.remove();
                }
            }
            for (let index = first; index < last; index++) {
                if (!this.drawn.has(index)) {
                    const row = this.drawRow(index);
                    this.drawn.set(index, row);
                    this.body.append(row);
                }
            }
            this.markActive();
        }

        drawHead() {
            if (!this.range) {
                return;
            }
            this.fill(this.head, (column, index) => {
                const cell = element('ifc-grid__headcell', 'columnheader');
                cell.append(this.owner.header(column, cell));
                cell.setAttribute('aria-colindex', index + 1);
                return cell;
            });
        }

        drawRow(index) {
            const data = this.rows[index];
            const row = element('ifc-grid__row', 'row');
            row.dataset.index = index;
            row.setAttribute('aria-rowindex', index + 2);
            row.style.top = `${index * ROW_HEIGHT}px`;
            row.style.width = `${this.width}px`;
            if (!this.owner.row?.(data, row)) {
                this.fill(row, (column, position) => {
                    const cell = element('ifc-grid__cell', 'gridcell');
                    cell.id = `${this.id}-${index}-${position}`;
                    cell.dataset.column = position;
                    cell.setAttribute('aria-colindex', position + 1);
                    this.owner.cell(data, column, cell);
                    return cell;
                });
            }
            return row;
        }

        /** Pinned cells share one sticky block, the others stand at their place. */
        fill(row, make) {
            const pinned = document.createElement('div');
            pinned.className = 'ifc-grid__pinned';
            pinned.setAttribute('role', 'presentation');
            pinned.style.width = `${this.pinnedWidth}px`;
            const add = (parent, index) => {
                const cell = make(this.columns[index], index);
                cell.style.left = `${this.left[index]}px`;
                cell.style.width = `${this.columns[index].width}px`;
                parent.append(cell);
                return cell;
            };
            for (let index = 0; index < this.pinnedCount; index++) {
                add(pinned, index);
            }
            row.replaceChildren(pinned);
            this.moving.set(row, { cells: new Map(), add: index => add(row, index) });
            this.shift(row);
        }

        /** Scrolled sideways: take away the cells that left and add those that came. */
        shift(row) {
            const moving = this.moving.get(row);
            if (!moving) {
                return;
            }
            const [first, last] = this.range;
            for (const [index, cell] of moving.cells) {
                if (index < first || index >= last) {
                    moving.cells.delete(index);
                    cell.remove();
                }
            }
            for (let index = first; index < last; index++) {
                if (!moving.cells.has(index)) {
                    moving.cells.set(index, moving.add(index));
                }
            }
        }

        cellAt(row, column) {
            return document.getElementById(`${this.id}-${row}-${column}`);
        }

        markActive() {
            this.body.querySelector('.is-active')?.classList.remove('is-active');
            const { row, column } = this.active;
            const target = this.cellAt(row, column) ?? this.drawn.get(row)?.firstElementChild;
            target?.classList.add('is-active');
            if (target?.id) {
                this.box.setAttribute('aria-activedescendant', target.id);
            } else {
                this.box.removeAttribute('aria-activedescendant');
            }
        }

        setActive(row, column, scroll = true) {
            this.active = {
                row: Math.max(0, Math.min(this.rows.length - 1, row)),
                column: Math.max(0, Math.min(this.columns.length - 1, column))
            };
            if (scroll) {
                const { box } = this;
                const top = this.active.row * ROW_HEIGHT;
                const visible = box.clientHeight - this.head.offsetHeight - ROW_HEIGHT;
                box.scrollTop = Math.max(top - visible, Math.min(top, box.scrollTop));
                if (this.active.column >= this.pinnedCount) {
                    const left = this.left[this.active.column];
                    const right = left + this.columns[this.active.column].width;
                    box.scrollLeft = Math.max(right - box.clientWidth, Math.min(left - this.pinnedWidth, box.scrollLeft));
                }
            }
            this.draw();
            this.owner.active?.();
        }

        openActive(key) {
            const { row, column } = this.active;
            const cell = this.cellAt(row, column);
            if (this.owner.open && this.rows[row]) {
                this.owner.open(this.rows[row], this.columns[column], cell, key);
            }
        }

        onKey(event) {
            if (event.target !== this.box || this.rows.length === 0) {
                return;
            }
            const { row, column } = this.active;
            const page = Math.max(1, Math.floor(this.box.clientHeight / ROW_HEIGHT) - 2);
            const far = event.ctrlKey || event.metaKey;
            const move = {
                ArrowUp: [far ? 0 : row - 1, column],
                ArrowDown: [far ? Infinity : row + 1, column],
                ArrowLeft: [row, far ? 0 : column - 1],
                ArrowRight: [row, far ? Infinity : column + 1],
                PageUp: [row - page, column],
                PageDown: [row + page, column],
                Home: [far ? 0 : row, 0],
                End: [far ? Infinity : row, Infinity]
            }[event.key];
            if (move) {
                this.setActive(...move);
            } else if (event.key === ' ') {
                this.owner.toggle?.(this.rows[row]);
            } else if (event.key === 'Enter' || event.key === 'F2') {
                this.openActive(null);
            } else if (event.key.length === 1 && !far && !event.altKey) {
                this.openActive(event.key);
            } else {
                return;
            }
            event.preventDefault();
        }
    };
})();
