// @vitest-environment jsdom
// A table reads above every drawing on its slice, as Pine draws tables over all of a chart's
// drawings. Indicators paint into a shared slice one after another, so an indicator painted
// later used to draw its overlay labels and boxes over an earlier indicator's table: a dashboard
// in a pane corner went unreadable under another study's zones and labels.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IndicatorDrawingSlices } from '../src/renderers/native/drawings/IndicatorDrawingSlices';
import { CoordinateSystem } from '../src/renderers/native/core/CoordinateSystem';
import { SceneGraph } from '../src/renderers/native/core/SceneGraph';
import type { IndicatorModel } from '../src/core/model/indicator';
import type { DrawingLabel, DrawingTable } from '../src/core/model/drawings';
import { DARK_THEME } from '../src/core/theme';

const T0 = 1_700_000_000_000;
const MIN = 60_000;
let painted: string[] = [];

beforeEach(() => {
    painted = [];
    // a 2D context that records every text it fills, in paint order, and takes every other call as a no-op
    const known: Record<string, unknown> = {
        fillText: (text: string) => { painted.push(text); },
        measureText: () => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    };
    const ctx = new Proxy(known, { get: (t, k: string) => (k in t ? t[k] : () => undefined), set: () => true });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
});

afterEach(() => vi.restoreAllMocks());

const label = (id: string, i: number): DrawingLabel => ({
    id, paneId: '', xloc: 'bar_time', x: T0 + i * MIN, y: 195, yloc: 'price', text: id, style: 'label_down', size: 'normal', textAlign: 'center', fontFamily: 'default', overlay: true,
});

const table = (id: string, text: string): DrawingTable => ({
    id, paneId: '', position: 'top_center', columns: 1, rows: 1, bgColor: '#000000', frameColor: '#000000', frameWidth: 1, borderColor: '#000000', borderWidth: 1, overlay: true, merges: [],
    cells: [[{ text, textColor: '#ffffff', bgColor: '#000000', hAlign: 'center', vAlign: 'center', textSize: 'small', fontFamily: 'monospace', tooltip: '', bold: false, italic: false }]],
});

function model(id: string, over: Partial<IndicatorModel>): IndicatorModel {
    return { id, title: id, overlay: true, paneHint: 'price', paneId: 'price', series: [], fills: [], backgrounds: [], priceLines: [], ...over } as unknown as IndicatorModel;
}

function paint(models: IndicatorModel[], mergeChips = false): string[] {
    const scene = new SceneGraph();
    const price = scene.ensurePane('price', 'price', 0, 3);
    price.bounds = { top: 0, height: 400 };
    price.scale = { min: 100, max: 200 };
    const times = Array.from({ length: 200 }, (_, i) => T0 + i * MIN);
    scene.bars = times.map((time) => ({ time, open: 150, high: 160, low: 140, close: 155, volume: 1 }));
    scene.mergeChips = mergeChips;
    for (const m of models) {
        scene.indicators.set(m.id, m);
        scene.assignIndicatorZ(m.id);
    }
    const coords = new CoordinateSystem();
    coords.setSize(735, 400, 1);
    coords.setBars(times);
    coords.setViewport({ barSpacing: 8, rightOffset: 5 });
    const ref = document.createElement('canvas');
    ref.width = 800;
    ref.height = 400;
    new IndicatorDrawingSlices().prepare(scene, coords, DARK_THEME, ref, () => 0);
    return painted;
}

describe('IndicatorDrawingSlices — tables paint over every drawing on their slice', () => {
    it('a later indicator labels paint under an earlier indicator table', () => {
        const out = paint([model('dash', { tables: [table('t', 'DASH')] }), model('zones', { labels: [label('ZONE', 190)] })]);
        expect(out).toContain('ZONE');
        expect(out.indexOf('DASH')).toBeGreaterThan(out.indexOf('ZONE'));
    });

    it('merged chips paint under the table too', () => {
        const out = paint([model('dash', { tables: [table('t', 'DASH')] }), model('zones', { labels: [label('ZONE', 190)] })], true);
        expect(out.indexOf('DASH')).toBeGreaterThan(out.indexOf('ZONE'));
    });

    it('tables keep their own order among themselves', () => {
        const out = paint([model('a', { tables: [table('ta', 'FIRST')] }), model('b', { tables: [table('tb', 'SECOND')] })]);
        expect(out.indexOf('SECOND')).toBeGreaterThan(out.indexOf('FIRST'));
    });
});
