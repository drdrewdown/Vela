// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { paintTable } from '../src/renderers/shared/TableCanvasRenderer';
import { TableOverlay } from '../src/renderers/shared/TableOverlay';
import { DARK_THEME } from '../src/core/theme';
import type { DrawingTable, TableCell, TablePosition } from '../src/core/model/drawings';

// ── a table may set its own margin from the pane edges: a strip of tables tucks into a corner,
// a headline table stands clear of it; without it every table sits 6px in from both edges ──

/** A recording 2d-context stand-in: text is six pixels a character; `fillRect` is kept. */
function fakeCtx() {
    const fills: Array<[number, number, number, number]> = [];
    const base: Record<string, unknown> = {
        fillRect(x: number, y: number, w: number, h: number) {
            fills.push([x, y, w, h]);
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
    return { ctx: ctx as unknown as CanvasRenderingContext2D, fills };
}

function cell(text: string): TableCell {
    return { text, textColor: '#fff', hAlign: 'center', vAlign: 'center', textSize: 'small', fontFamily: 'default', bold: false, italic: false };
}

function tableOf(position: TablePosition, margin?: DrawingTable['margin']): DrawingTable {
    return {
        id: 't',
        paneId: 'price',
        position,
        columns: 1,
        rows: 1,
        bgColor: '#000',
        frameWidth: 0,
        borderWidth: 0,
        cells: [[cell('abc')]],
        merges: [],
        margin,
    };
}

/** The painted table's background rect (the painter's first fill): 30 × 18 for 'abc' at the small size. */
function paint(t: DrawingTable, plotLeft?: number): [number, number, number, number] {
    const { ctx, fills } = fakeCtx();
    paintTable(ctx, t, { paneHeight: 300, plotWidth: 700, plotLeft, theme: DARK_THEME }, []);
    return fills[0]!;
}

/** The DOM overlay's positioned wrapper for the same table. */
function domWrap(t: DrawingTable): HTMLElement {
    const host = document.createElement('div');
    const overlay = new TableOverlay(host, DARK_THEME, () => ({ top: 40, height: 300, rightAxis: 50 }));
    overlay.update([t]);
    return host.querySelector('table')!.parentElement!;
}

describe('table margin', () => {
    it('without a margin a table sits 6px in from the pane edges, as before', () => {
        expect(paint(tableOf('top_left')).slice(0, 2)).toEqual([6, 6]);
        expect(paint(tableOf('bottom_right')).slice(0, 2)).toEqual([700 - 6 - 30, 300 - 6 - 18]);
        const wrap = domWrap(tableOf('top_left'));
        expect([wrap.style.top, wrap.style.left]).toEqual(['46px', '6px']);
    });

    it('a zero margin puts the table flush against the edges', () => {
        expect(paint(tableOf('top_left', { x: 0, y: 0 })).slice(0, 2)).toEqual([0, 0]);
        expect(paint(tableOf('bottom_right', { x: 0, y: 0 })).slice(0, 2)).toEqual([700 - 30, 300 - 18]);
    });

    // A 30 × 18 table in a 700 × 300 plot area with a { x: 20, y: 12 } margin, at every position.
    const ON_CANVAS: Array<[TablePosition, number, number]> = [
        ['top_left', 20, 12],
        ['top_center', 350 - 15, 12],
        ['top_right', 700 - 20 - 30, 12],
        ['middle_left', 20, 150 - 9],
        ['middle_center', 350 - 15, 150 - 9],
        ['middle_right', 700 - 20 - 30, 150 - 9],
        ['bottom_left', 20, 300 - 12 - 18],
        ['bottom_center', 350 - 15, 300 - 12 - 18],
        ['bottom_right', 700 - 20 - 30, 300 - 12 - 18],
    ];

    it.each(ON_CANVAS)('the margin insets a %s table on the canvas; a centred axis ignores it', (position, x, y) => {
        expect(paint(tableOf(position, { x: 20, y: 12 })).slice(0, 2)).toEqual([x, y]);
    });

    it.each(ON_CANVAS)('past a 60px left price scale a %s table moves right with the plot area', (position, x, y) => {
        expect(paint(tableOf(position, { x: 20, y: 12 }), 60).slice(0, 2)).toEqual([60 + x, y]);
    });

    it('a negative or non-finite side reads as no margin', () => {
        expect(paint(tableOf('top_left', { x: -4, y: 3 })).slice(0, 2)).toEqual([0, 3]);
        expect(paint(tableOf('top_left', { x: 3, y: NaN })).slice(0, 2)).toEqual([3, 0]);
        const wrap = domWrap(tableOf('top_left', { x: Infinity, y: -2 }));
        expect([wrap.style.top, wrap.style.left]).toEqual(['40px', '0px']);
    });

    // The same table in the DOM overlay: pane top 40, height 300, a 50px right axis. jsdom lays nothing
    // out, so the container reads 0px tall and a bottom table's inset is its margin alone.
    const TOP = '52px';
    const MIDDLE = '190px';
    const LEFT = '20px';
    const RIGHT = '70px';
    const CENTER = 'calc(50% - 25px)';
    const IN_DOM: Array<[TablePosition, Partial<Record<'top' | 'bottom' | 'left' | 'right', string>>]> = [
        ['top_left', { top: TOP, left: LEFT }],
        ['top_center', { top: TOP, left: CENTER }],
        ['top_right', { top: TOP, right: RIGHT }],
        ['middle_left', { top: MIDDLE, left: LEFT }],
        ['middle_center', { top: MIDDLE, left: CENTER }],
        ['middle_right', { top: MIDDLE, right: RIGHT }],
        ['bottom_left', { bottom: '12px', left: LEFT }],
        ['bottom_center', { bottom: '12px', left: CENTER }],
        ['bottom_right', { bottom: '12px', right: RIGHT }],
    ];

    it.each(IN_DOM)('the DOM overlay insets a %s table the same', (position, edges) => {
        const wrap = domWrap(tableOf(position, { x: 20, y: 12 }));
        const { top, bottom, left, right } = wrap.style;
        expect({ top, bottom, left, right }).toEqual({ top: '', bottom: '', left: '', right: '', ...edges });
    });
});
