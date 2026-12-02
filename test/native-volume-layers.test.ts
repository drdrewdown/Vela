import { describe, it, expect } from 'vitest';
import type { OHLCV } from '../src/core/model/ohlcv';
import type { VelaTheme } from '../src/core/options';
import { CoordinateSystem } from '../src/renderers/native/core/CoordinateSystem';
import { VolumeRenderer } from '../src/renderers/native/volume/VolumeRenderer';
import { VpvrRenderer } from '../src/renderers/native/vpvr/VpvrRenderer';
import { VOLUME_FILL_ALPHA } from '../src/renderers/native/volume/paintVolume';
import { volumeLayerData, volumeMa, volumeMaAt } from '../src/core/native-indicators/volume/VolumeIndicator';

/**
 * The bespoke volume layers (bottom-anchored volume columns + the visible-range volume
 * profile) paint on their own canvases with their OWN scales — these tests drive each
 * layer with a recording 2d context and assert the geometry/colors, in particular that
 * neither ever consults the pane's PRICE scale for its volume axis.
 */

const THEME: VelaTheme = {
    background: '#000000',
    textColor: '#cccccc',
    gridColor: '#222222',
    borderColor: '#333333',
    upColor: '#00AA00',
    downColor: '#AA0000',
    fontFamily: 'sans-serif',
};

interface Rect { op: 'fill' | 'stroke'; style: string; x: number; y: number; w: number; h: number; alpha: number }

/** A minimal recording CanvasRenderingContext2D: rect ops with their style/alpha/coords. */
function recordingCtx(): { ctx: CanvasRenderingContext2D; rects: Rect[] } {
    const rects: Rect[] = [];
    const state = { fillStyle: '', strokeStyle: '', alpha: 1 };
    const noop = (): void => undefined;
    const ctx = {
        set fillStyle(v: string) { state.fillStyle = v; },
        get fillStyle() { return state.fillStyle; },
        set strokeStyle(v: string) { state.strokeStyle = v; },
        get strokeStyle() { return state.strokeStyle; },
        set globalAlpha(v: number) { state.alpha = v; },
        get globalAlpha() { return state.alpha; },
        lineWidth: 1,
        setTransform: noop, clearRect: noop, save: noop, restore: noop,
        beginPath: noop, rect: noop, clip: noop,
        fillRect: (x: number, y: number, w: number, h: number) => rects.push({ op: 'fill', style: state.fillStyle, x, y, w, h, alpha: state.alpha }),
        strokeRect: (x: number, y: number, w: number, h: number) => rects.push({ op: 'stroke', style: state.strokeStyle, x, y, w, h, alpha: state.alpha }),
    } as unknown as CanvasRenderingContext2D;
    return { ctx, rects };
}

const W = 300;
const H = 200;

function makeCoords(n: number): CoordinateSystem {
    const coords = new CoordinateSystem();
    coords.setSize(W, H, 1);
    coords.setBars(Array.from({ length: n }, (_, i) => i * 60_000));
    coords.setViewport({ barSpacing: 20, rightOffset: 2 });
    return coords;
}

function upBar(i: number, volume?: number): OHLCV {
    return { time: i * 60_000, open: 100, high: 106, low: 99, close: 105, ...(volume != null ? { volume } : {}) };
}

function downBar(i: number, volume: number): OHLCV {
    return { time: i * 60_000, open: 105, high: 106, low: 99, close: 100, volume };
}

describe('VolumeRenderer (bottom-anchored volume columns)', () => {
    const BOUNDS = { top: 0, height: H };
    const DATA = { upColor: '#11AA11', downColor: '#AA1111', heightFrac: 0.2 };

    function render(bars: OHLCV[], data = DATA, visible = true, fillPane = false): Rect[] {
        const layer = new VolumeRenderer();
        const { ctx, rects } = recordingCtx();
        layer.mount({ width: W, height: H, getContext: () => ctx } as unknown as HTMLCanvasElement);
        layer.render({ bars, data, visible, coords: makeCoords(bars.length), bounds: BOUNDS, fillPane, candles: { up: '#0000FF', down: '#FF00FF' } });
        return rects;
    }

    it('anchors every column to the pane bottom, tallest = heightFrac of the pane', () => {
        const rects = render([upBar(0, 50), upBar(1, 100), upBar(2, 25)]);
        expect(rects).toHaveLength(3);
        for (const r of rects) expect(r.y + r.h).toBeCloseTo(H, 6); // bottom-anchored
        const tallest = Math.max(...rects.map((r) => r.h));
        expect(tallest).toBeCloseTo(H * DATA.heightFrac, 6); // the layer's OWN scale: visible max → heightFrac
        // Heights are proportional to volume, NOT mapped through any price scale.
        const sorted = rects.map((r) => r.h).sort((a, b) => a - b);
        expect(sorted[0]).toBeCloseTo(tallest / 4, 6);
        expect(sorted[1]).toBeCloseTo(tallest / 2, 6);
    });

    it('colors columns by bar direction and paints translucent', () => {
        const rects = render([upBar(0, 50), downBar(1, 50)]);
        expect(rects.map((r) => r.style)).toEqual(['#11AA11', '#AA1111']);
        for (const r of rects) expect(r.alpha).toBeCloseTo(VOLUME_FILL_ALPHA, 6);
    });

    it('paints in the candle colours when the data names none (the default: volume follows the candles)', () => {
        const layer = new VolumeRenderer();
        const { ctx, rects } = recordingCtx();
        layer.mount({ width: W, height: H, getContext: () => ctx } as unknown as HTMLCanvasElement);
        const bars = [upBar(0, 50), downBar(1, 50)];
        const data = { upColor: null, downColor: null, heightFrac: 0.2 };
        layer.render({ bars, data, visible: true, coords: makeCoords(2), bounds: BOUNDS, fillPane: false, candles: { up: '#0000FF', down: '#FF00FF' } });
        expect(rects.map((r) => r.style)).toEqual(['#0000FF', '#FF00FF']);
    });

    it('the indicator follows the candles by default and names its own colours only when told to', () => {
        expect(volumeLayerData({})).toMatchObject({ upColor: null, downColor: null });
        expect(volumeLayerData({ followCandles: true, upColor: '#111111', downColor: '#222222' })).toMatchObject({ upColor: null, downColor: null });
        expect(volumeLayerData({ followCandles: false, upColor: '#111111', downColor: '#222222' })).toMatchObject({ upColor: '#111111', downColor: '#222222' });
    });

    it('skips bars without volume and paints nothing when hidden or unconfigured', () => {
        expect(render([upBar(0), upBar(1, 80)])).toHaveLength(1); // volume is optional on OHLCV
        expect(render([upBar(0, 80)], DATA, false)).toHaveLength(0); // hidden via the legend eye
        expect(render([upBar(0, 80)], null as unknown as typeof DATA)).toHaveLength(0); // layer off
    });

    it('fills the pane (heightFrac ignored) when the indicator sits in its own pane', () => {
        const rects = render([upBar(0, 50), upBar(1, 100)], DATA, true, true);
        const tallest = Math.max(...rects.map((r) => r.h));
        expect(tallest).toBeCloseTo(H * 0.96, 6); // near-full pane height in a dedicated pane
    });
});

describe('VpvrRenderer (visible-range volume profile)', () => {
    const BOUNDS = { top: 0, height: H };
    const SCALE = { min: 95, max: 110 };
    const DATA = { rows: 10, widthFrac: 0.3, upColor: '#2962FF', downColor: '#F7525F', showPoc: true, valueAreaFrac: 0.7 };

    function render(bars: OHLCV[], data = DATA, visible = true): Rect[] {
        const layer = new VpvrRenderer();
        const { ctx, rects } = recordingCtx();
        layer.mount({ width: W, height: H, getContext: () => ctx } as unknown as HTMLCanvasElement);
        layer.render({ bars, data, visible, coords: makeCoords(bars.length), scale: SCALE, bounds: BOUNDS, theme: THEME });
        return rects;
    }

    it('anchors rows to the right edge with widths on the profile’s own horizontal scale', () => {
        const rects = render([upBar(0, 100), upBar(1, 100)]);
        const fills = rects.filter((r) => r.op === 'fill');
        expect(fills.length).toBeGreaterThan(0);
        const maxW = W * DATA.widthFrac;
        for (const r of fills) {
            expect(r.x + r.w).toBeLessThanOrEqual(W + 1e-6); // never past the right edge
            expect(r.w).toBeLessThanOrEqual(maxW + 1e-6); // capped at widthFrac of the pane
        }
        expect(Math.max(...fills.map((r) => r.x + r.w))).toBeCloseTo(W, 6); // rows hug the edge
    });

    it('outlines the POC row across the full profile width (and omits it when off)', () => {
        const bars = [upBar(0, 100), upBar(1, 100)];
        const strokes = render(bars).filter((r) => r.op === 'stroke');
        expect(strokes).toHaveLength(1);
        expect(strokes[0]!.style).toBe(THEME.textColor);
        expect(strokes[0]!.w).toBeCloseTo(W * DATA.widthFrac - 1, 6);
        expect(render(bars, { ...DATA, showPoc: false }).filter((r) => r.op === 'stroke')).toHaveLength(0);
    });

    it('splits each row into up (left) and down (right, against the axis) segments', () => {
        // Equal up/down volume over one flat price range → each row = two half-width segments.
        const rects = render([upBar(0, 100), downBar(1, 100)]).filter((r) => r.op === 'fill');
        const upSegs = rects.filter((r) => r.style === DATA.upColor);
        const downSegs = rects.filter((r) => r.style === DATA.downColor);
        expect(upSegs.length).toBeGreaterThan(0);
        expect(upSegs.length).toBe(downSegs.length);
        for (const d of downSegs) expect(d.x + d.w).toBeCloseTo(W, 6); // down hugs the axis
        for (const u of upSegs) {
            const mate = downSegs.find((d) => Math.abs(d.y - u.y) < 1e-6)!;
            expect(u.x + u.w).toBeCloseTo(mate.x, 6); // up sits immediately left of down
            expect(u.w).toBeCloseTo(mate.w, 6); // equal volume → equal halves
        }
    });

    it('paints nothing when hidden, unconfigured, or volumeless', () => {
        expect(render([upBar(0, 80)], DATA, false)).toHaveLength(0);
        expect(render([upBar(0, 80)], null as unknown as typeof DATA)).toHaveLength(0);
        expect(render([upBar(0)])).toHaveLength(0); // no volume anywhere → no profile
    });
});

describe('the volume moving average', () => {
    const BOUNDS = { top: 0, height: H };

    interface Stroke { moves: Array<[number, number]>; lines: Array<[number, number]>; style: string; width: number }

    /** A recording 2d context that also captures the path a stroke draws. */
    function pathCtx(): { ctx: CanvasRenderingContext2D; strokes: Stroke[] } {
        const strokes: Stroke[] = [];
        let cur: Stroke = { moves: [], lines: [], style: '', width: 1 };
        const state = { strokeStyle: '', lineWidth: 1 };
        const noop = (): void => undefined;
        const ctx = {
            set strokeStyle(v: string) { state.strokeStyle = v; },
            get strokeStyle() { return state.strokeStyle; },
            set lineWidth(v: number) { state.lineWidth = v; },
            get lineWidth() { return state.lineWidth; },
            fillStyle: '', globalAlpha: 1,
            setTransform: noop, clearRect: noop, save: noop, restore: noop, rect: noop, clip: noop, fillRect: noop,
            beginPath: () => { cur = { moves: [], lines: [], style: '', width: 1 }; },
            moveTo: (x: number, y: number) => cur.moves.push([x, y]),
            lineTo: (x: number, y: number) => cur.lines.push([x, y]),
            stroke: () => strokes.push({ ...cur, style: state.strokeStyle, width: state.lineWidth }),
        } as unknown as CanvasRenderingContext2D;
        return { ctx, strokes };
    }

    function render(bars: OHLCV[], values: number[]): Stroke[] {
        const layer = new VolumeRenderer();
        const { ctx, strokes } = pathCtx();
        layer.mount({ width: W, height: H, getContext: () => ctx } as unknown as HTMLCanvasElement);
        const data = { upColor: null, downColor: null, heightFrac: 0.2, ma: { values, color: '#FFAA00', width: 2, label: 'SMA 2' } };
        layer.render({ bars, data, visible: true, coords: makeCoords(bars.length), bounds: BOUNDS, fillPane: false, candles: { up: '#0000FF', down: '#FF00FF' } });
        return strokes;
    }

    it('is off by default and carries its own label, colour and width when on', () => {
        expect(volumeLayerData({}).ma).toBeUndefined();                 // an unchanged chart pushes an unchanged payload
        expect(volumeLayerData({ showMa: false }, [1, 2]).ma).toBeUndefined();
        expect(volumeLayerData({ showMa: true, maType: 'EMA', maLength: 9, maColor: '#123456', maWidth: 3 }, [1, 2]).ma)
            .toEqual({ values: [1, 2], color: '#123456', width: 3, label: 'EMA 9' });
    });

    it('is drawn on the columns’ own scale: a value sits where a column of that volume would end', () => {
        const strokes = render([upBar(0, 50), upBar(1, 100), upBar(2, 25)], [Number.NaN, 75, 62.5]);
        expect(strokes).toHaveLength(1);
        const maxH = H * 0.2;
        const ys = [...strokes[0]!.moves, ...strokes[0]!.lines].map(([, y]) => y);
        expect(ys).toEqual([H - (75 / 100) * maxH, H - (62.5 / 100) * maxH]);
        expect(strokes[0]!.style).toBe('#FFAA00');
        expect(strokes[0]!.width).toBe(2);
    });

    it('breaks the line across a gap instead of dropping it to the baseline', () => {
        const strokes = render([upBar(0, 50), upBar(1, 100), upBar(2, 25), upBar(3, 40)], [60, 70, Number.NaN, 30]);
        expect(strokes[0]!.moves).toHaveLength(2);
        expect(strokes[0]!.lines).toHaveLength(1);
    });

    it('draws nothing while its values are not aligned with the bars', () => {
        expect(render([upBar(0, 50), upBar(1, 100)], [60])).toHaveLength(0);
    });

    it('the live update of one bar gives the same value as recomputing the whole series', () => {
        const vol = [5, 7, Number.NaN, 4, 6, 9, 3, 8, 2, 10];
        for (const type of ['SMA', 'EMA'] as const) {
            const whole = volumeMa(vol, type, 3);
            const live: number[] = [];
            for (let i = 0; i < vol.length; i += 1) live.push(volumeMaAt(vol, live, i, type, 3));
            expect(live.map((v) => (Number.isFinite(v) ? Number(v.toFixed(9)) : v))).toEqual(
                whole.map((v) => (Number.isFinite(v) ? Number(v.toFixed(9)) : v)),
            );
        }
    });
});
