// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { ChromeRenderer } from '../src/renderers/native/chrome/ChromeRenderer';
import { SceneGraph } from '../src/renderers/native/core/SceneGraph';
import { CoordinateSystem } from '../src/renderers/native/core/CoordinateSystem';
import { DARK_THEME } from '../src/core/theme';
import type { IndicatorModel } from '../src/core/model/indicator';
import type { LineLikeSeries } from '../src/core/model/series';

// ── an indicator's value chip and its name read as one label, whichever side the scale docks ──

const W = 800;
const H = 400;
const AXIS_W = 64;
const DATA_W = W - AXIS_W;
const BARS = 20;
const T0 = Date.UTC(2026, 0, 5);
const DAY = 86_400_000;

interface Rect { x: number; y: number; w: number; h: number }

/** A recording 2d-context stand-in: every filled rect, and nothing else kept. */
function fakeCanvas() {
    const rects: Rect[] = [];
    const ctx = {
        fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textBaseline: '', textAlign: '', globalAlpha: 1,
        setTransform() {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
        strokeRect() {}, setLineDash() {}, fill() {}, rect() {}, clip() {}, arc() {}, closePath() {}, drawImage() {}, fillText() {},
        measureText: (t: string) => ({ width: t.length * 7 }),
        fillRect(x: number, y: number, w: number, h: number) {
            rects.push({ x, y, w, h });
        },
    };
    return { canvas: { width: W, height: H, getContext: () => ctx } as unknown as HTMLCanvasElement, rects };
}

/** The value chip and the name chip of one plot at 105 (y = 75), with the scale on `side`. */
function labelPair(side: 'left' | 'right'): { value: Rect; name: Rect } {
    const s = new SceneGraph();
    const price = s.ensurePane('price', 'price', 0, 3);
    price.bounds = { top: 0, height: 300 };
    price.scale = { min: 90, max: 110 };
    s.bars = Array.from({ length: BARS }, (_, i) => ({ time: T0 + i * DAY, open: 100, high: 101, low: 99, close: 100, volume: 1 }));
    s.showCountdown = false;
    s.showRangeChips = false;
    s.showPriceLabel = false;
    s.showIndicatorNameLabels = true;
    const points = Array.from({ length: BARS }, (_, i) => ({ time: T0 + i * DAY, value: 105 }));
    const line: LineLikeSeries = { id: 'ma', title: 'MA', kind: 'line', paneId: 'price', points, style: { color: '#f0a030', width: 1, lineStyle: 'solid' } };
    s.indicators.set('ma', { id: 'ma', title: 'MA', shorttitle: 'MA', overlay: true, paneHint: 'price', paneId: 'price', series: [line], fills: [], backgrounds: [], priceLines: [], inputs: [], inputValues: {} } as IndicatorModel);
    const coords = new CoordinateSystem();
    coords.setSize(DATA_W, H, 1, side === 'left' ? AXIS_W : 0);
    coords.setBars(s.bars.map((b) => b.time));
    const { canvas, rects } = fakeCanvas();
    const chrome = new ChromeRenderer();
    chrome.mount(canvas);
    chrome.render(s, coords, DARK_THEME);
    const row = rects.filter((r) => r.h === 16 && r.y === 67);
    const onScale = (r: Rect): boolean => (side === 'left' ? r.x < AXIS_W : r.x >= DATA_W);
    return { value: row.find(onScale)!, name: row.find((r) => !onScale(r))! };
}

describe('indicator labels beside a docked price scale', () => {
    it('on the right, the name ends where the value chip begins', () => {
        const { value, name } = labelPair('right');
        expect(value.x - (name.x + name.w)).toBe(3);
    });

    it('on the left, the value chip ends where the name begins', () => {
        const { value, name } = labelPair('left');
        expect(name.x - (value.x + value.w)).toBe(3);
    });
});
