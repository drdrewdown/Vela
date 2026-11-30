// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { ChromeRenderer } from '../src/renderers/native/chrome/ChromeRenderer';
import { SceneGraph } from '../src/renderers/native/core/SceneGraph';
import { CoordinateSystem } from '../src/renderers/native/core/CoordinateSystem';
import { DARK_THEME } from '../src/core/theme';
import type { IndicatorModel } from '../src/core/model/indicator';
import type { LineLikeSeries } from '../src/core/model/series';

// ── a plot may say what its price-scale name label reads ──

const W = 800;
const H = 400;
const DATA_W = 736;
const BARS = 20;
const T0 = Date.UTC(2026, 0, 5);
const DAY = 86_400_000;

function plot(title: string, value: number, scaleLabel?: string): LineLikeSeries {
    const points = Array.from({ length: BARS }, (_, i) => ({ time: T0 + i * DAY, value }));
    return { id: title, title, kind: 'line', paneId: 'price', points, style: { color: '#f0a030', width: 1, lineStyle: 'solid' }, ...(scaleLabel !== undefined ? { scaleLabel } : {}) };
}

/** Every text the chrome prints for an indicator `MAs` carrying `series`, name labels on. */
function printed(series: LineLikeSeries[]): string[] {
    const texts: string[] = [];
    const ctx = {
        fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textBaseline: '', textAlign: '', globalAlpha: 1,
        setTransform() {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
        strokeRect() {}, setLineDash() {}, fill() {}, rect() {}, clip() {}, arc() {}, closePath() {}, drawImage() {}, fillRect() {},
        measureText: (t: string) => ({ width: t.length * 7 }),
        fillText(text: string) {
            texts.push(text);
        },
    };
    const s = new SceneGraph();
    const price = s.ensurePane('price', 'price', 0, 3);
    price.bounds = { top: 0, height: 300 };
    price.scale = { min: 90, max: 110 };
    s.bars = Array.from({ length: BARS }, (_, i) => ({ time: T0 + i * DAY, open: 100, high: 101, low: 99, close: 100, volume: 1 }));
    s.showCountdown = false;
    s.showRangeChips = false;
    s.showPriceLabel = false;
    s.showIndicatorNameLabels = true;
    s.indicators.set('mas', { id: 'mas', title: 'Moving averages', shorttitle: 'MAs', overlay: true, paneHint: 'price', paneId: 'price', series, fills: [], backgrounds: [], priceLines: [], inputs: [], inputValues: {} } as IndicatorModel);
    const coords = new CoordinateSystem();
    coords.setSize(DATA_W, H, 1);
    coords.setBars(s.bars.map((b) => b.time));
    const chrome = new ChromeRenderer();
    chrome.mount({ width: W, height: H, getContext: () => ctx } as unknown as HTMLCanvasElement);
    chrome.render(s, coords, DARK_THEME);
    return texts;
}

describe('a plot’s own price-scale label', () => {
    it('is read as given, without the indicator’s name before it', () => {
        const texts = printed([plot('EMA 9', 104, 'EMA 9'), plot('EMA 21', 96, 'EMA 21')]);
        expect(texts).toContain('EMA 9');
        expect(texts).toContain('EMA 21');
        expect(texts.some((t) => t.startsWith('MAs'))).toBe(false);
    });

    it('leaves a plot without one named by its indicator and its title', () => {
        const texts = printed([plot('EMA 9', 104, 'Fast'), plot('EMA 21', 96)]);
        expect(texts).toContain('Fast');
        expect(texts).toContain('MAs EMA 21');
    });

    it('names a lone plot too', () => {
        expect(printed([plot('EMA 9', 104, 'Fast')])).toContain('Fast');
    });
});
