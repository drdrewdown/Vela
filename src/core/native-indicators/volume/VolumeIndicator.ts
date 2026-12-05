import { msg } from '../../i18n/message';
import { localizeInput } from '../localize';
import { INDICATOR_CATEGORIES } from '../categories';
import type { InputSchema, InputValue } from '../../model/inputs';
import type { VolumeLayerData, VolumeMaData } from '../../model/volume-layers';
import type { NativeBarsChange, NativeIndicator, NativeIndicatorContext, NativeIndicatorDescriptor } from '../NativeIndicator';
import { registerNativeIndicator } from '../NativeIndicator';
import { BEARISH, BULLISH, WARNING } from '../../palette';
import { ema, sma, volumes } from '../classics/math';

const DEFAULT_UP = BULLISH;
const DEFAULT_DOWN = BEARISH;
const DEFAULT_HEIGHT_PCT = 20;
const DEFAULT_MA_LENGTH = 20;
const MA_TYPES = ['SMA', 'EMA'] as const;
type MaType = (typeof MA_TYPES)[number];

function num(v: InputValue | undefined, fallback: number): number {
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function str(v: InputValue | undefined, fallback: string): string {
    return typeof v === 'string' && v !== '' ? v : fallback;
}

function maType(inputs: Record<string, InputValue>): MaType {
    return inputs.maType === 'EMA' ? 'EMA' : 'SMA';
}

function maLength(inputs: Record<string, InputValue>): number {
    return Math.min(5000, Math.max(1, Math.round(num(inputs.maLength, DEFAULT_MA_LENGTH))));
}

/** The moving average of `vol` over the whole series: SMA or EMA of `len` bars, NaN while warming up. */
export function volumeMa(vol: readonly number[], type: MaType, len: number): number[] {
    return type === 'EMA' ? ema(vol, len) : sma(vol, len);
}

/**
 * Recompute the average at index `i` alone, given the values before it — the same rules as
 * `volumeMa` (an SMA needs `len` finite bars ending at `i`; an EMA steps from the previous value
 * or seeds with the SMA once `len` finite bars have run). What a live tick needs: O(len) for an
 * SMA, O(1) for a running EMA, never the whole series.
 */
export function volumeMaAt(vol: readonly number[], out: readonly number[], i: number, type: MaType, len: number): number {
    const x = vol[i];
    if (x === undefined || !Number.isFinite(x)) return Number.NaN;
    const prev = i > 0 ? out[i - 1]! : Number.NaN;
    if (type === 'EMA' && Number.isFinite(prev)) {
        const alpha = 2 / (len + 1);
        return alpha * x + (1 - alpha) * prev;
    }
    if (i + 1 < len) return Number.NaN;
    let s = 0;
    for (let k = i - len + 1; k <= i; k += 1) {
        const v = vol[k]!;
        if (!Number.isFinite(v)) return Number.NaN;
        s += v;
    }
    return s / len;
}

/** Resolve the input record into the layer payload (clamped, fraction-normalized). The
 *  columns follow the chart's candle colours unless `followCandles` is switched off. The
 *  moving-average values are attached by the instance, which owns the bars. */
export function volumeLayerData(inputs: Record<string, InputValue>, maValues: readonly number[] | null = null): VolumeLayerData {
    const follow = inputs.followCandles !== false;
    const ma: VolumeMaData | null = inputs.showMa === true && maValues
        ? {
            values: maValues,
            color: str(inputs.maColor, WARNING),
            width: Math.min(4, Math.max(1, Math.round(num(inputs.maWidth, 1)))),
            label: `${maType(inputs)} ${maLength(inputs)}`,
        }
        : null;
    return {
        upColor: follow ? null : str(inputs.upColor, DEFAULT_UP),
        downColor: follow ? null : str(inputs.downColor, DEFAULT_DOWN),
        heightFrac: Math.min(0.5, Math.max(0.05, num(inputs.heightPct, DEFAULT_HEIGHT_PCT) / 100)),
        ...(ma ? { ma } : {}),
    };
}

/**
 * The built-in VOLUME indicator: per-bar volume columns anchored to the BOTTOM of the
 * price pane, colored by bar direction. The columns use their OWN scale (the tallest
 * visible bar spans `heightPct` of the pane) so volume units never touch the price
 * autoscale — which is why this is a bespoke renderer layer, not a model series. All
 * geometry lives in the renderer's volume layer (it reads the chart's bars each frame);
 * this instance carries lifecycle + settings and, when the moving average is on, its values
 * (one per bar, recomputed in full on a history change and only at the tail on a tick).
 */
class VolumeIndicator implements NativeIndicator {
    /** Null until start() — pre-start setInputs/resume must record without pushing. */
    private ctx: NativeIndicatorContext | null = null;
    private inputs: Record<string, InputValue> = {};
    private vol: number[] = [];
    private ma: number[] | null = null;

    start(ctx: NativeIndicatorContext, inputs: Record<string, InputValue>): void {
        this.ctx = ctx;
        this.inputs = inputs;
        ctx.emit({}); // mount the legend row (the layer draws outside the model)
        this.recompute();
        this.push();
    }

    onBars(change?: NativeBarsChange): void {
        if (!this.ctx || this.inputs.showMa !== true) return;
        const bars = this.ctx.bars();
        const ma = this.ma;
        const grown = bars.length - this.vol.length;
        if (change?.cause === 'history' || !ma || grown < 0 || grown > 1 || bars.length === 0) {
            this.recompute();
        } else {
            // a tick moves the forming bar; a new bar also settles the one before it
            const type = maType(this.inputs);
            const len = maLength(this.inputs);
            const from = Math.max(0, bars.length - 1 - grown);
            for (let i = from; i < bars.length; i += 1) {
                const v = bars[i]!.volume;
                this.vol[i] = v != null && Number.isFinite(v) ? v : Number.NaN;
                ma[i] = volumeMaAt(this.vol, ma, i, type, len);
            }
        }
        this.push();
    }

    /** Visible-range normalization happens per frame in the layer. */
    onViewport(): void {}

    setInputs(inputs: Record<string, InputValue>): void {
        this.inputs = inputs;
        // Pre-start edits (a workspace restore applies stored inputs the moment the
        // handle exists) just record: start() pushes the orchestrator's replayed values.
        if (!this.ctx) return;
        this.recompute();
        this.push();
    }

    /** Hiding is a renderer-layer flag (set via `setIndicatorVisible`); no resources to free. */
    suspend(): void {}

    resume(): void {
        // Pre-start resume (a restore un-hiding an indicator that never started) is a
        // no-op — start() pushes when the context lands.
        if (!this.ctx) return;
        this.recompute();
        this.push();
    }

    stop(): void {}

    private recompute(): void {
        if (!this.ctx || this.inputs.showMa !== true) {
            this.vol = [];
            this.ma = null;
            return;
        }
        this.vol = volumes(this.ctx.bars());
        this.ma = volumeMa(this.vol, maType(this.inputs), maLength(this.inputs));
    }

    private push(): void {
        this.ctx?.pushData(volumeLayerData(this.inputs, this.ma));
    }
}

/** Descriptor for the built-in volume indicator. Bar volume needs no capability probe. */
export const volumeDescriptor: NativeIndicatorDescriptor = {
    type: 'volume',
    title: msg('indicator.volume.title', 'Volume'),
    category: INDICATOR_CATEGORIES.volume,
    paneHint: 'price',
    overlay: true,
    inputsSchema: (): InputSchema[] => [
        localizeInput({
            key: 'followCandles',
            title: msg('indicator.volume.followCandles', 'Follow candle colors'),
            type: 'bool',
            defval: true,
            tooltip: msg('indicator.volume.followCandles.tooltip', 'Color the columns like the candles; off uses the colors below.'),
        }),
        localizeInput({ key: 'upColor', title: msg('indicator.volume.upColor', 'Up color'), type: 'color', defval: DEFAULT_UP }),
        localizeInput({ key: 'downColor', title: msg('indicator.volume.downColor', 'Down color'), type: 'color', defval: DEFAULT_DOWN }),
        localizeInput({
            key: 'heightPct',
            title: msg('indicator.volume.heightPct', 'Height %'),
            type: 'int',
            defval: DEFAULT_HEIGHT_PCT,
            min: 5,
            max: 50,
            step: 1,
            tooltip: msg('indicator.volume.heightPct.tooltip', 'Panel height the tallest visible bar occupies.'),
        }),
        localizeInput({
            key: 'showMa',
            title: msg('indicator.volume.showMa', 'Moving average'),
            type: 'bool',
            defval: false,
            tooltip: msg('indicator.volume.showMa.tooltip', 'Draw a moving average of volume over the columns to show whether volume is rising or falling.'),
        }),
        localizeInput({
            key: 'maType',
            title: msg('indicator.volume.maType', 'Average type'),
            type: 'string',
            defval: 'SMA',
            options: [...MA_TYPES],
            when: { key: 'showMa', equals: true },
        }),
        localizeInput({
            key: 'maLength',
            title: msg('indicator.volume.maLength', 'Average length'),
            type: 'int',
            defval: DEFAULT_MA_LENGTH,
            min: 1,
            max: 5000,
            step: 1,
            when: { key: 'showMa', equals: true },
        }),
        localizeInput({
            key: 'maColor',
            title: msg('indicator.volume.maColor', 'Average color'),
            type: 'color',
            defval: WARNING,
            when: { key: 'showMa', equals: true },
        }),
        localizeInput({
            key: 'maWidth',
            title: msg('indicator.volume.maWidth', 'Average width'),
            type: 'int',
            defval: 1,
            min: 1,
            max: 4,
            step: 1,
            when: { key: 'showMa', equals: true },
        }),
    ],
    defaultInputs: (): Record<string, InputValue> => ({
        followCandles: true,
        upColor: DEFAULT_UP,
        downColor: DEFAULT_DOWN,
        heightPct: DEFAULT_HEIGHT_PCT,
        showMa: false,
        maType: 'SMA',
        maLength: DEFAULT_MA_LENGTH,
        maColor: WARNING,
        maWidth: 1,
    }),
    create: () => new VolumeIndicator(),
};

/** Register the built-in volume native indicator (idempotent). Called by the composition root. */
export function registerVolume(): void {
    registerNativeIndicator(volumeDescriptor);
}
