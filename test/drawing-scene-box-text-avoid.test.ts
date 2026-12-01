import { describe, it, expect } from 'vitest';
import { DrawingSceneRenderer, EMPTY_DRAWING_SET } from '../src/renderers/shared/DrawingSceneRenderer';
import type { DrawingBox } from '../src/core/model/drawings';
import type { VelaTheme } from '../src/core/options';

// Box text that opts in with `avoidTextOverlap` keeps off the text of the boxes drawn before it that
// opted in too: it takes its own `vAlign` when that is clear, else the first clear one of the other
// vertical alignments, else it is not drawn — and a box whose text is not drawn answers no hover.

const theme = { fontFamily: 'sans-serif', textColor: '#ddd' } as VelaTheme;

function box(id: string, over: Partial<DrawingBox> = {}): DrawingBox {
    return {
        id,
        paneId: 'price',
        xloc: 'bar_index',
        left: 0,
        right: 100,
        top: 100,
        bottom: 0,
        extend: 'none',
        borderWidth: 1,
        borderStyle: 'solid',
        text: id,
        textSize: 'small',
        hAlign: 'right',
        vAlign: 'top',
        wrap: false,
        fontFamily: 'default',
        bold: false,
        italic: false,
        tooltip: `${id} story`,
        ...over,
    };
}

function render(boxes: DrawingBox[]) {
    const drawn: Array<{ text: string; y: number }> = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
        get: (_t, k: string) => {
            if (k === 'measureText') return () => ({ width: 40 });
            if (k === 'fillText') return (text: string, _x: number, y: number) => drawn.push({ text, y });
            return () => undefined;
        },
        set: () => true,
    }) as unknown as CanvasRenderingContext2D;
    const scene = new DrawingSceneRenderer({ timeToLogical: (ms) => ms, barAt: () => null, theme }, { ...EMPTY_DRAWING_SET, boxes });
    // identity x; y flips so price 100 is at pixel 0 and price 0 at pixel 100
    scene.render(ctx, 800, 400, (l) => l, (p) => 100 - p);
    return { drawn, tips: scene.labelTipRegions() };
}

describe('box text avoiding other box text', () => {
    it('a second text that would sit on the first moves to another edge of its box', () => {
        const { drawn, tips } = render([box('a', { avoidTextOverlap: true }), box('b', { avoidTextOverlap: true })]);
        expect(drawn.map((d) => d.text)).toEqual(['a', 'b']);
        const [a, b] = drawn;
        expect(a!.y).toBeLessThan(20);           // its own top edge
        expect(b!.y).toBeGreaterThan(80);        // the bottom edge, clear of it
        expect(tips.map((t) => t.text)).toEqual(['a story', 'b story']);
        expect(tips[1]!.top).toBeGreaterThan(tips[0]!.bottom);
    });

    it('a text with no clear edge is not drawn, and its box answers no hover', () => {
        const ids = ['a', 'b', 'c', 'd'];
        const { drawn, tips } = render(ids.map((id) => box(id, { avoidTextOverlap: true })));
        expect(drawn.map((d) => d.text)).toEqual(['a', 'b', 'c']);
        expect(tips.map((t) => t.text)).toEqual(['a story', 'b story', 'c story']);
    });

    it('texts that do not share pixels stay where they were asked to be', () => {
        const { drawn } = render([
            box('a', { avoidTextOverlap: true }),
            box('b', { avoidTextOverlap: true, top: 40, bottom: 0 }),
        ]);
        expect(drawn[1]!.y).toBeGreaterThan(60);
        expect(drawn[1]!.y).toBeLessThan(80);    // b's own top edge, 60 px down
    });

    it('without the option, texts are drawn where they were asked to be, one on another', () => {
        const { drawn, tips } = render([box('a'), box('b')]);
        expect(drawn.map((d) => d.text)).toEqual(['a', 'b']);
        expect(drawn[0]!.y).toBe(drawn[1]!.y);
        expect(tips).toHaveLength(2);
    });
});
