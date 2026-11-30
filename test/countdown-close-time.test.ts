import { describe, it, expect, vi, afterEach } from 'vitest';
import { ChromeRenderer } from '../src/renderers/native/chrome/ChromeRenderer';
import { SceneGraph } from '../src/renderers/native/core/SceneGraph';
import { CoordinateSystem } from '../src/renderers/native/core/CoordinateSystem';
import { DARK_THEME } from '../src/core/theme';
import { heikinAshiFull } from '../src/core/price-styles/heikin-ashi';
import { clockCorrection } from '../src/core/util/wall-clock';
import { seriesNow } from '../src/renderers/native/chrome/tz';
import type { OHLCV } from '../src/core/model/ohlcv';

// The countdown chip counts to the bar's close. A bar closes one interval after it opens
// unless the bar says otherwise: a market that halts mid-interval cuts the bar short, and
// a session bar is as long as its session, not a day. Such a bar carries `closeTime`, and
// the chip counts to that instead of to `time + interval`.

const HOUR = 3_600_000;
const OPEN = Date.UTC(2026, 10, 30, 15, 0, 0); // a 4-hour bar opening at 15:00 on the series' clock
/** The instant at which the series' clock (bar times are wall-clock instants in its zone) reads `wall`. */
const instantOf = (wall: number): number => wall - (seriesNow(wall) - wall);

/** A 2d-context stand-in that records every fillText. */
function recordingCanvas(width: number, height: number) {
    const texts: string[] = [];
    const state: Record<string, unknown> = { font: '', textAlign: 'start', textBaseline: 'alphabetic', fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1 };
    const ctx = new Proxy(state, {
        get(target, key: string) {
            if (key === 'fillText') return (text: string) => texts.push(text);
            if (key === 'measureText') return (text: string) => ({ width: text.length * 6 });
            if (key === 'getImageData') return () => ({ data: new Uint8ClampedArray([0, 0, 0, 255]) });
            if (key === 'canvas') return { width, height };
            if (key in target) return target[key];
            return () => undefined;
        },
        set(target, key: string, value) {
            target[key] = value;
            return true;
        },
    });
    const canvas = { width, height, getContext: () => ctx } as unknown as HTMLCanvasElement;
    vi.stubGlobal('document', { createElement: () => canvas });
    return { canvas, texts };
}

function series(last: Partial<OHLCV> = {}): OHLCV[] {
    const bars: OHLCV[] = Array.from({ length: 40 }, (_, i) => ({ time: OPEN - (39 - i) * 4 * HOUR, open: 100, high: 110, low: 95, close: 100, volume: 1 }));
    bars[bars.length - 1] = { ...bars[bars.length - 1]!, ...last };
    return bars;
}

function paintedTexts(bars: OHLCV[]): string[] {
    const scene = new SceneGraph();
    const pane = scene.ensurePane('price', 'price', 0, 3);
    pane.bounds = { top: 0, height: 400 };
    pane.scale = { min: 90, max: 120 };
    pane.scaleTarget = { min: 90, max: 120 };
    scene.bars = bars;
    const coords = new CoordinateSystem();
    coords.setSize(800, 400, 1);
    coords.setBars(bars.map((b) => b.time));
    coords.setViewport({ barSpacing: 10, rightOffset: 2 });
    const { canvas, texts } = recordingCanvas(800, 400);
    const chrome = new ChromeRenderer();
    chrome.mount(canvas);
    chrome.render(scene, coords, DARK_THEME);
    return texts;
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clockCorrection.reset();
});

describe('the countdown counts to the bar\'s own close', () => {
    it('a bar with no closeTime closes one interval after it opens', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(instantOf(OPEN + 25 * 60_000));
        expect(paintedTexts(series())).toContain('3:35:00');
    });

    it('a bar cut short by a halt counts to the halt', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(instantOf(OPEN + 25 * 60_000));
        const texts = paintedTexts(series({ closeTime: OPEN + 2 * HOUR }));
        expect(texts).toContain('1:35:00');
        expect(texts).not.toContain('3:35:00');
    });

    it('the chip leaves once the stated close has passed', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(instantOf(OPEN + 2 * HOUR + 5_000));
        const texts = paintedTexts(series({ closeTime: OPEN + 2 * HOUR }));
        expect(texts.filter((t) => /^\d+:\d\d(:\d\d)?$/.test(t))).toEqual([]);
    });

    it('a view bar keeps its raw bar\'s close', () => {
        const view = heikinAshiFull(series({ closeTime: OPEN + 2 * HOUR }));
        expect(view[view.length - 1]!.closeTime).toBe(OPEN + 2 * HOUR);
        expect('closeTime' in view[0]!).toBe(false);
    });
});
