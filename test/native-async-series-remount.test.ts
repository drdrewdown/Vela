// A native indicator that emits empty while waiting on an async read mounts with `series: []` and
// clears `pendingStructural`. When the read lands and the study emits its real series, `applyModel`
// must treat the changed series shape as structural and remount — otherwise `modelToValuePatch` /
// `applyPatch` silently drops every series id that was absent on the loading mount. The same holds for
// any series field a value patch does not carry (its pane overlay, draw order, display title, and
// whether it states its surfaces at all).
import { describe, it, expect } from 'vitest';
import { Vela } from '../src/index';
import { applyPatch } from '../src/renderers/native/NativeRenderer';
import { registerNativeIndicator, unregisterNativeIndicator } from '../src/core/native-indicators/NativeIndicator';
import type { NativeIndicator, NativeIndicatorContext, NativeIndicatorDescriptor } from '../src/core/native-indicators/NativeIndicator';
import type {
    IChartRenderer,
    RendererCapabilities,
    IndicatorRenderHandle,
    CrosshairEvent,
    ClickEvent,
    InputChangeEvent,
    VisibleRange,
} from '../src/core/ports/IChartRenderer';
import type { MarketDataFeed } from '../src/core/ports/MarketDataFeed';
import type { OHLCV } from '../src/core/model/ohlcv';
import type { IndicatorModel } from '../src/core/model/indicator';
import type { LineLikeSeries } from '../src/core/model/series';
import type { Pane } from '../src/core/model/scene';
import type { ScenePatch } from '../src/core/model/patch';
import type { InputValue } from '../src/core/model/inputs';
import type { Unsubscribe } from '../src/core/util/types';

const flush = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
};

const T0 = Date.UTC(2026, 11, 8, 14, 30);
const bars = (): OHLCV[] => [
    { time: T0, open: 100, high: 102, low: 99, close: 101, volume: 10 },
    { time: T0 + 60_000, open: 101, high: 103, low: 100, close: 102, volume: 10 },
    { time: T0 + 120_000, open: 102, high: 104, low: 101, close: 103, volume: 10 },
];

class StaticFeed implements MarketDataFeed {
    constructor(private readonly data: OHLCV[]) {}
    load(): Promise<OHLCV[]> {
        return Promise.resolve(this.data.map((b) => ({ ...b })));
    }
    subscribe(): Unsubscribe {
        return () => {};
    }
}

class TrackingRenderer implements IChartRenderer {
    readonly capabilities: RendererCapabilities = {
        panes: true, paneManagement: false, fills: 'primitive', bgcolor: 'primitive', hline: 'native',
        markers: true, barcolor: 'approximated', perPointColor: true, drawings: true, userDrawings: false, tables: true, inputsUI: true,
    };
    readonly name = 'tracking';
    readonly features: readonly string[] = [];
    readonly mounted = new Map<string, IndicatorModel>();
    mountCount = 0;
    updateCount = 0;
    applyFeature(): void {}
    readFeature(): unknown { return undefined; }
    mount(): void {}
    setTheme(): void {}
    resize(): void {}
    destroy(): void {}
    setBars(): void {}
    updateBar(): void {}
    ensurePane(_p: Pane): void {}
    removePane(): void {}
    mountIndicator(model: IndicatorModel): IndicatorRenderHandle {
        this.mountCount += 1;
        // Clone top-level arrays the way NativeRenderer stores its mounted model
        this.mounted.set(model.id, { ...model, series: model.series.map((s) => ({ ...s })), fills: [...model.fills] });
        return { id: model.id };
    }
    updateIndicator(handle: IndicatorRenderHandle, patch: ScenePatch): void {
        this.updateCount += 1;
        const model = this.mounted.get(handle.id);
        if (model) applyPatch(model, patch);
    }
    removeIndicator(handle: IndicatorRenderHandle): void {
        this.mounted.delete(handle.id);
    }
    setIndicatorInputs(_h: IndicatorRenderHandle, _v: Record<string, InputValue>): void {}
    setIndicatorVisible(): void {}
    onInputChange(_cb: (e: InputChangeEvent) => void): Unsubscribe { return () => {}; }
    onRemoveIndicator(_cb: (id: string) => void): Unsubscribe { return () => {}; }
    onCrosshairMove(_cb: (e: CrosshairEvent) => void): Unsubscribe { return () => {}; }
    onClick(_cb: (e: ClickEvent) => void): Unsubscribe { return () => {}; }
    getVisibleRange(): VisibleRange | null { return null; }
    setVisibleRange(): void {}
    onViewportChange(_cb: (r: VisibleRange) => void): Unsubscribe { return () => {}; }
}

describe('native indicator async series remount', () => {
    it('remounts when series arrive after an empty loading emit, and value-patches steady ticks', async () => {
        let activeCtx: NativeIndicatorContext | null = null;
        const type = 'test_async_series';
        const descriptor: NativeIndicatorDescriptor = {
            type,
            title: 'Async Series',
            shortTitle: 'Async',
            paneHint: 'price',
            overlay: true,
            inputsSchema: () => [],
            defaultInputs: () => ({}),
            create: (): NativeIndicator => ({
                start(ctx) {
                    activeCtx = ctx;
                    // Cold start while its data is still loading: empty emit
                    ctx.emit({});
                    ctx.setStatus?.('loading');
                },
                onBars() {},
                onViewport() {},
                setInputs() {},
                suspend() {},
                resume() {},
                stop() {
                    activeCtx = null;
                },
            }),
        };

        registerNativeIndicator(descriptor);
        try {
            const renderer = new TrackingRenderer();
            const chart = new Vela({} as unknown as HTMLElement, { live: true, volume: false }, {
                renderer,
                engines: [],
                dataFeed: new StaticFeed(bars()),
            });
            await chart.ready();
            await flush();

            const handle = await chart.addNativeIndicator(type);
            await flush();
            expect(activeCtx).not.toBeNull();
            expect(renderer.mounted.get(handle.id)?.series).toEqual([]);
            const mountsAfterLoading = renderer.mountCount;

            // The async read lands: the indicator emits its real line series
            const b = activeCtx!.bars();
            activeCtx!.emit({
                series: [
                    {
                        id: 'avg',
                        title: 'Average',
                        scaleLabel: 'Average',
                        paneId: '',
                        kind: 'line',
                        points: b.map((bar) => ({ time: bar.time, value: bar.close })),
                        style: { color: '#22c55e', width: 1, lineStyle: 'solid' },
                    },
                ],
                fills: [],
                priceLines: [],
            });

            const afterLand = renderer.mounted.get(handle.id);
            expect(afterLand?.series.map((s) => s.id)).toEqual(['avg']);
            expect(renderer.mountCount).toBe(mountsAfterLoading + 1);

            // Subsequent live tick with identical series shape (even if active style.color flips)
            // must take the fast value-patch path, NOT remount
            const mountsBeforeTick = renderer.mountCount;
            const updatesBeforeTick = renderer.updateCount;
            activeCtx!.emit({
                series: [
                    {
                        id: 'avg',
                        title: 'Average',
                        scaleLabel: 'Average',
                        paneId: '',
                        kind: 'line',
                        points: b.map((bar) => ({ time: bar.time, value: bar.close + 1 })),
                        style: { color: '#ef4444', width: 1, lineStyle: 'solid' },
                    },
                ],
                fills: [],
                priceLines: [],
            });
            expect(renderer.mountCount).toBe(mountsBeforeTick);
            expect(renderer.updateCount).toBe(updatesBeforeTick + 1);

            // Each field a value patch does not carry remounts, and reaches the mounted model
            const line = (extra: Partial<LineLikeSeries>): LineLikeSeries => ({
                id: 'avg',
                title: 'Average',
                scaleLabel: 'Average',
                paneId: '',
                kind: 'line',
                points: b.map((bar) => ({ time: bar.time, value: bar.close })),
                style: { color: '#22c55e', width: 1, lineStyle: 'solid' },
                ...extra,
            });
            const steps: Array<[string, Partial<LineLikeSeries>]> = [
                ['overlay', { overlay: true }],
                ['zOrder', { overlay: true, zOrder: 3 }],
                ['displayTitle', { overlay: true, zOrder: 3, displayTitle: { id: 'avg.title', defaultMessage: 'Mean' } }],
                ['displayTitle values', { overlay: true, zOrder: 3, displayTitle: { id: 'avg.title', defaultMessage: 'Mean {n}', values: { n: 9 } } }],
                ['display stated', { overlay: true, zOrder: 3, displayTitle: { id: 'avg.title', defaultMessage: 'Mean {n}', values: { n: 9 } }, display: {} }],
            ];
            for (const [label, extra] of steps) {
                const mounts = renderer.mountCount;
                activeCtx!.emit({ series: [line(extra)], fills: [], priceLines: [] });
                expect(renderer.mountCount, label).toBe(mounts + 1);
                const mounted = renderer.mounted.get(handle.id)!.series[0] as LineLikeSeries;
                for (const [key, value] of Object.entries(extra)) expect(mounted[key as keyof LineLikeSeries], `${label}: ${key}`).toEqual(value);
            }
            // and an identical emit after them still value-patches
            const mountsBeforeSame = renderer.mountCount;
            activeCtx!.emit({ series: [line(steps[steps.length - 1]![1])], fills: [], priceLines: [] });
            expect(renderer.mountCount).toBe(mountsBeforeSame);

            chart.destroy();
        } finally {
            unregisterNativeIndicator(type);
        }
    });
});
