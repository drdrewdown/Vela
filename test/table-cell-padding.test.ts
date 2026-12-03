// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { paintTable } from '../src/renderers/shared/TableCanvasRenderer';
import { TableOverlay } from '../src/renderers/shared/TableOverlay';
import { DARK_THEME } from '../src/core/theme';
import type { DrawingTable, TableCell } from '../src/core/model/drawings';

// ── a table may set its own cell padding: a dense dashboard tightens its cells, a roomy one
// opens them up; without it every cell keeps the default 6px either side and 2px above and below ──

/** A recording 2d-context stand-in: text is six pixels a character; `fillRect` and `fillText` are kept. */
function fakeCtx() {
    const fills: Array<[number, number, number, number]> = [];
    const texts: Array<[string, number, number]> = [];
    const base: Record<string, unknown> = {
        fillRect(x: number, y: number, w: number, h: number) {
            fills.push([x, y, w, h]);
        },
        fillText(s: string, x: number, y: number) {
            texts.push([s, x, y]);
        },
        measureText(s: string) {
            return { width: s.length * 6 };
        },
    };
    const ctx = new Proxy(base, {
        get: (t, k: string) => (k in t ? t[k] : () => {}),
        set: (t, k: string, v) => {
            if (typeof t[k] !== 'function') t[k] = v;
            return true;
        },
    });
    return { ctx: ctx as unknown as CanvasRenderingContext2D, fills, texts };
}

function cell(text: string, over: Partial<TableCell> = {}): TableCell {
    return { text, textColor: '#fff', hAlign: 'center', vAlign: 'center', textSize: 'small', fontFamily: 'default', bold: false, italic: false, ...over };
}

function tableOf(cells: TableCell[], cellPadding?: DrawingTable['cellPadding']): DrawingTable {
    return { id: 't', paneId: 'price', position: 'top_left', columns: cells.length, rows: 1, bgColor: '#000', frameWidth: 0, borderWidth: 0, cells: [cells], merges: [], cellPadding };
}

/** The painted table: its background rect (the painter's first fill) and its text draws. */
function paint(t: DrawingTable) {
    const { ctx, fills, texts } = fakeCtx();
    paintTable(ctx, t, { paneHeight: 300, plotWidth: 700, theme: DARK_THEME }, []);
    return { box: fills[0]!, texts };
}

/** The DOM overlay's cell for the same table. */
function domCell(t: DrawingTable): HTMLTableCellElement {
    const host = document.createElement('div');
    const overlay = new TableOverlay(host, DARK_THEME, () => ({ top: 0, height: 300, rightAxis: 0 }));
    overlay.update([t]);
    return host.querySelector('td')!;
}

describe('table cell padding', () => {
    // 'abc' at the small size: 18px of text, 11px × 1.2 → 14px a line.
    it('without cellPadding a cell is padded 6px across and 2px down, as before', () => {
        const [, , w, h] = paint(tableOf([cell('abc')])).box;
        expect([w, h]).toEqual([18 + 2 * 6, 14 + 2 * 2]);
        expect(domCell(tableOf([cell('abc')])).style.padding).toBe('2px 6px');
    });

    it('cellPadding sizes every cell on the canvas', () => {
        const [, , w, h] = paint(tableOf([cell('abc'), cell('abc')], { x: 10, y: 5 })).box;
        expect([w, h]).toEqual([2 * (18 + 2 * 10), 14 + 2 * 5]);
    });

    it('a zero padding packs the cells to their text', () => {
        const [, , w, h] = paint(tableOf([cell('abc')], { x: 0, y: 0 })).box;
        expect([w, h]).toEqual([18, 14]);
    });

    it('edge-aligned text sits the padding in from the cell edge', () => {
        const left = paint(tableOf([cell('abc', { hAlign: 'left' })], { x: 9, y: 4 }));
        expect(left.texts[0]![1]).toBe(left.box[0] + 9);
        const right = paint(tableOf([cell('abc', { hAlign: 'right' })], { x: 9, y: 4 }));
        expect(right.texts[0]![1]).toBe(right.box[0] + right.box[2] - 9);
        const top = paint(tableOf([cell('abc', { vAlign: 'top', height: 20 })], { x: 9, y: 4 }));
        expect(top.texts[0]![2]).toBeCloseTo(top.box[1] + 4 + 11 * 1.2 / 2);
    });

    it('a negative side reads as no padding', () => {
        const [, , w, h] = paint(tableOf([cell('abc')], { x: -4, y: 3 })).box;
        expect([w, h]).toEqual([18, 14 + 2 * 3]);
        expect(domCell(tableOf([cell('abc')], { x: -4, y: 3 })).style.padding).toBe('3px 0px');
    });

    it('an infinite side reads as no padding', () => {
        const [, , w, h] = paint(tableOf([cell('abc')], { x: Infinity, y: 3 })).box;
        expect([w, h]).toEqual([18, 14 + 2 * 3]);
        expect(domCell(tableOf([cell('abc')], { x: 3, y: -Infinity })).style.padding).toBe('0px 3px');
    });

    it('bottom-aligned text sits the padding up from the cell floor', () => {
        const bottom = paint(tableOf([cell('abc', { vAlign: 'bottom', height: 20 })], { x: 9, y: 4 }));
        expect(bottom.texts[0]![2]).toBeCloseTo(bottom.box[1] + bottom.box[3] - 4 - 11 * 1.2 / 2);
    });

    it('a multi-line cell is padded around its whole block', () => {
        const [, , w, h] = paint(tableOf([cell('ab\nabcd')], { x: 3, y: 7 })).box;
        expect([w, h]).toEqual([24 + 2 * 3, Math.ceil(2 * 11 * 1.2) + 2 * 7]);
    });

    it('a merged cell holds the padding inside its span', () => {
        const t: DrawingTable = {
            ...tableOf([]),
            columns: 2,
            rows: 2,
            cells: [[cell('abcdefghij', { hAlign: 'left' }), null], [cell('a'), cell('a')]],
            merges: [{ startCol: 0, startRow: 0, endCol: 1, endRow: 0 }],
            cellPadding: { x: 10, y: 0 },
        };
        const { box, texts } = paint(t);
        expect(box[2]).toBe(60 + 2 * 10);
        expect(texts[0]).toEqual(['abcdefghij', box[0] + 10, expect.any(Number)]);
    });

    it('the DOM overlay pads its cells the same', () => {
        expect(domCell(tableOf([cell('abc')], { x: 10, y: 5 })).style.padding).toBe('5px 10px');
        expect(domCell(tableOf([cell('abc')], { x: 0, y: 0 })).style.padding).toBe('0px');
    });
});
