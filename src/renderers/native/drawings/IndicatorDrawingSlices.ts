import type { VelaTheme } from '../../../core/options';
import type { DrawingTable } from '../../../core/model/drawings';
import type { IndicatorModel } from '../../../core/model/indicator';
import type { CoordinateSystem, PriceScale } from '../core/CoordinateSystem';
import type { SceneGraph, PaneNode, DrawingSlice } from '../core/SceneGraph';
import {
    DrawingSceneRenderer,
    modelDrawingSet,
    drawingSetEmpty,
    LABEL_CULL_PX,
    type DrawingSet,
    type LabelTipRegion,
    type TimeWindow,
} from '../../shared/DrawingSceneRenderer';
import { paintTable } from '../../shared/TableCanvasRenderer';
import { beginPlotFrame } from '../core/plotDirection';

/** A small number per object for the life of the page — a frame's inputs keyed by identity. */
const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;
function idOf(o: object | null | undefined): number {
    if (!o) return 0;
    let id = objectIds.get(o);
    if (id === undefined) {
        id = nextObjectId++;
        objectIds.set(o, id);
    }
    return id;
}

/** Everything a model contributes to a slice: its drawing lists and tables by identity (a patch
 *  replaces them, never edits them), its markers, its glide revision, its index offset and the
 *  scale it is painted against. */
function modelInputs(m: IndicatorModel, overlay: boolean, scale: PriceScale, offset: number, revision: number): string {
    let markers = '';
    for (const s of m.series) if (s.kind === 'markers') markers += `${idOf(s.markers)},`;
    return `${idOf(m)}${overlay ? 'o' : ''}:${idOf(m.lines)}:${idOf(m.boxes)}:${idOf(m.labels)}:${idOf(m.polylines)}:${idOf(m.linefills)}:${idOf(m.tables)}:${markers}:${revision}:${offset}:${scale.min}:${scale.max}:${scale.log ? 1 : 0}:${scale.invert ? 1 : 0}`;
}

/** Font loads finished since the page loaded. A paint can start a load itself (a face no element
 *  has used yet), so a slice keyed on the count repaints once the face lands. */
let fontLoads = 0;
let watchingFonts = false;
function fontGeneration(): number {
    if (!watchingFonts && typeof document !== 'undefined' && document.fonts) {
        watchingFonts = true;
        document.fonts.addEventListener('loadingdone', () => {
            fontLoads++;
        });
    }
    return fontLoads;
}

/** A slice as last painted: the inputs it was painted from, its version and its tooltips. */
interface SliceState {
    canvas: HTMLCanvasElement;
    inputs: string;
    version: number;
    tips: LabelTipRegion[];
}

/**
 * The time window a frame's drawing set is cut to: every anchor whose x the label painter keeps —
 * the canvas from {@link LABEL_CULL_PX} left of its left edge to that far past the plot's right
 * edge (the right edge sits a scale gutter in when the scale docks left) — and never less than
 * the visible range two bars out. One bar of slack each side absorbs the time↔logical rounding.
 */
export function drawingTimeWindow(coords: CoordinateSystem, visible = coords.visibleLogicalRange()): TimeWindow {
    const from = Math.min(visible.from - 2, coords.xToLogical(-LABEL_CULL_PX) - 1);
    const to = Math.max(visible.to + 2, coords.xToLogical(coords.leftOffsetPx + coords.width + LABEL_CULL_PX) + 1);
    return { from: coords.logicalToTime(from), to: coords.logicalToTime(to) };
}

/**
 * The slice key for an indicator's drawings: the first series boundary STRICTLY above
 * the model's z — the drawings composite above the model's own series (a tie in
 * `sliceKeyFor` terms would put them under it) but below the next slot — or Infinity
 * when the model tops its pane's stack (composited above the force_overlay series).
 */
export function indicatorSliceKey(z: number, boundaries: readonly number[]): number {
    return boundaries.find((b) => b > z) ?? Infinity;
}

/** One model's contribution to a slice canvas: its drawing set + tables painted against
 *  a pane (whose `scale` is already the model's effective one) at its index offset. */
interface SliceEntry {
    set: DrawingSet;
    tables: DrawingTable[];
    pane: PaneNode;
    indexOffset: number;
}

/**
 * Prepaints each indicator's Pine drawings (line/box/label/polyline/linefill) AND its
 * tables into interleave-layer canvases the geometry backend composites into the
 * pane's series stack — the same {@link DrawingSlice} contract user drawings ride.
 * Keyed at the first series boundary STRICTLY ABOVE the owning model's z, they paint
 * over the model's own series but under everything stacked higher (candles included),
 * so the whole model moves as one unit when its object-tree row is reordered.
 * force_overlay content paints on the price pane above its whole stack (`Infinity`),
 * mirroring where force_overlay series paint.
 *
 * Also collects the label + table-cell tooltip hit-rects (plot space) each frame —
 * painting moved off the chrome canvas / DOM, so the tooltip lookup lives here now.
 */
export class IndicatorDrawingSlices {
    private readonly drawScene = new DrawingSceneRenderer({ timeToLogical: () => 0, barAt: () => null, theme: {} as VelaTheme });
    /** Slice canvases and what they hold, keyed `paneId|beforeZ` — same lifecycle as the
     *  user-drawing cache. A slice whose inputs are unchanged keeps its pixels and its version. */
    private readonly sliceCache = new Map<string, SliceState>();
    private nextVersion = 1;
    /** Tooltip hit-rects of every label drawn this frame, in plot coords (rebuilt per prepare). */
    private tips: LabelTipRegion[] = [];

    /**
     * Rebuild the per-indicator drawing slices for this data frame. `ref` is the data
     * canvas the slices must match pixel-for-pixel (the backend composites them 1:1).
     * Runs from the renderer's data paint, just before the backend composites the scene.
     *
     * The animator paints a data frame at every vsync while anything moves — the live
     * candle's glide alone keeps it running — but a slice's pixels depend only on its
     * models' drawings, the scales and bounds they paint against, the view, the newest
     * bar (bar-anchored labels read it), the theme and the canvas. A slice whose inputs
     * are unchanged is not repainted and keeps its version, so a backend need not
     * re-upload it. `revisionOf` reports a model's in-place drawing edits (the price glide).
     */
    prepare(scene: SceneGraph, coords: CoordinateSystem, theme: VelaTheme, ref: HTMLCanvasElement, revisionOf: (modelId: string) => number = () => 0): Map<string, DrawingSlice[]> {
        this.tips = [];
        const out = /* @__PURE__ */ new Map();
        if (ref.width === 0 || ref.height === 0) {
            this.sliceCache.clear();
            return out;
        }
        this.drawScene.setDeps({
            timeToLogical: (ms) => coords.timeToLogical(ms),
            barAt: (logical) => {
                const b = scene.bars[Math.round(logical)];
                return b ? { high: b.high, low: b.low } : null;
            },
            theme,
            mergeLabels: () => scene.mergeChips,
        });
        const dpr = coords.dpr;
        const dataW = coords.width;
        const buckets = /* @__PURE__ */ new Map();
        const paneInputs = new Map<string, string[]>();
        const note = (paneId: string, inputs: string) => {
            const list = paneInputs.get(paneId);
            if (list) list.push(inputs);
            else paneInputs.set(paneId, [inputs]);
        };
        const add = (paneId: string, beforeZ: number, entry: any) => {
            const key = `${paneId}|${beforeZ}`;
            const bucket = buckets.get(key);
            if (bucket) bucket.entries.push(entry);
            else buckets.set(key, { paneId, beforeZ, entries: [entry] });
        };
        const win = drawingTimeWindow(coords);
        for (const pane of scene.orderedPanes()) {
            if (pane.collapsed) continue;
            const boundaries = scene.seriesBoundaries(pane.id);
            for (const m of scene.orderedIndicatorsForPane(pane.id)) {
                const set = modelDrawingSet(m, false, win);
                const tables = (m.tables ?? []).filter((t) => !t.overlay);
                if (drawingSetEmpty(set) && tables.length === 0) continue;
                const sc = scene.scaleFor(m, pane);
                const mp = sc === pane.scale ? pane : { ...pane, scale: sc };
                const beforeZ = indicatorSliceKey(scene.zOf(m.id), boundaries);
                add(pane.id, beforeZ, { set, tables, pane: mp, indexOffset: scene.offsetOf(m.id) });
                note(pane.id, `${beforeZ}|${modelInputs(m, false, sc, scene.offsetOf(m.id), revisionOf(m.id))}`);
            }
            if (pane.kind === "price") {
                for (const m of scene.indicators.values()) {
                    const set = modelDrawingSet(m, true, win);
                    const tables = (m.tables ?? []).filter((t) => t.overlay === true);
                    if (drawingSetEmpty(set) && tables.length === 0) continue;
                    add(pane.id, Infinity, { set, tables, pane, indexOffset: scene.offsetOf(m.id) });
                    note(pane.id, `Infinity|${modelInputs(m, true, pane.scale, scene.offsetOf(m.id), revisionOf(m.id))}`);
                }
            }
        }
        if (scene.mergeChips) {
            for (const pane of scene.orderedPanes()) {
                const allPaneLabels = [];
                for (const [bKey, b] of buckets) {
                    if (b.paneId === pane.id) {
                        for (const e of b.entries) {
                            if (e.set && e.set.labels && e.set.labels.length > 0) {
                                allPaneLabels.push(...e.set.labels);
                                e.set = { ...e.set, labels: [] };
                            }
                        }
                    }
                }
                if (allPaneLabels.length > 0) {
                    const topKey = `${pane.id}|Infinity`;
                    const topBucket = buckets.get(topKey);
                    if (topBucket && topBucket.entries.length > 0) {
                        const lastEntry = topBucket.entries[topBucket.entries.length - 1];
                        lastEntry.set = { ...lastEntry.set, labels: [...(lastEntry.set.labels || []), ...allPaneLabels] };
                    } else {
                        add(pane.id, Infinity, {
                            set: { lines: [], boxes: [], labels: allPaneLabels, polylines: [], linefills: [] },
                            tables: [],
                            pane,
                            indexOffset: 0
                        });
                    }
                }
            }
        }
        // What every slice of this frame shares: the canvas, the view, the theme, the label merge,
        // the newest bar (a label anchored above or below a bar reads its range) and the fonts.
        const vr = coords.visibleLogicalRange();
        const last = scene.bars[scene.bars.length - 1];
        const fonts = fontGeneration();
        const frameInputs = `${ref.width}x${ref.height}|${dpr}|${dataW}|${coords.leftOffsetPx}|${vr.from}|${vr.to}|${idOf(theme)}|${scene.mergeChips ? 1 : 0}|${idOf(scene.bars)}:${scene.bars.length}:${last?.time}:${last?.high}:${last?.low}|${fonts}`;
        for (const [key, { paneId, beforeZ, entries }] of buckets) {
            // a pane's slices are keyed together: merged chips move labels between them
            const pane = scene.panes.get(paneId);
            const inputs = `${frameInputs}|${pane?.bounds.top}:${pane?.bounds.height}|${[...buckets.keys()].filter((k) => k.startsWith(`${paneId}|`)).join(',')}|${(paneInputs.get(paneId) ?? []).join(';')}`;
            let state = this.sliceCache.get(key);
            if (state && state.inputs === inputs && state.canvas.width === ref.width && state.canvas.height === ref.height) {
                this.tips.push(...state.tips);
                const slices = out.get(paneId) ?? [];
                slices.push({ beforeZ, canvas: state.canvas, version: state.version });
                out.set(paneId, slices);
                continue;
            }
            if (!state) {
                const fresh: SliceState = { canvas: document.createElement('canvas'), inputs: '', version: 0, tips: [] };
                // a lost 2D context comes back blank: the slice must repaint whatever its inputs say
                const forget = () => {
                    fresh.inputs = '';
                };
                fresh.canvas.addEventListener('contextlost', forget);
                fresh.canvas.addEventListener('contextrestored', forget);
                state = fresh;
                this.sliceCache.set(key, state);
            }
            const canvas = state.canvas;
            if (canvas.width !== ref.width || canvas.height !== ref.height) {
                canvas.width = ref.width;
                canvas.height = ref.height;
            }
            const ctx = canvas.getContext("2d");
            if (!ctx) continue;
            beginPlotFrame(ctx, dpr);
            ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);
            const tipsFrom = this.tips.length;
            // Tables read above every drawing on the slice, as Pine draws them over all of a
            // chart's drawings: every entry's drawings first, then every entry's tables.
            for (const e of entries) this.paintEntry(ctx, e, coords, dataW, theme, 'drawings');
            for (const e of entries) if (e.tables.length > 0) this.paintEntry(ctx, e, coords, dataW, theme, 'tables');
            state.inputs = inputs;
            state.version = this.nextVersion++;
            state.tips = this.tips.slice(tipsFrom);
            const slices = out.get(paneId) ?? [];
            slices.push({ beforeZ, canvas, version: state.version });
            out.set(paneId, slices);
        }
        for (const key of [...this.sliceCache.keys()]) if (!buckets.has(key)) this.sliceCache.delete(key);
        for (const slices of out.values()) slices.sort((a: any, b: any) => a.beforeZ - b.beforeZ);
        return out;
    }

    /** Paints one entry's drawing set, or its tables, against its pane. */
    private paintEntry(ctx: CanvasRenderingContext2D, e: SliceEntry, coords: CoordinateSystem, dataW: number, theme: VelaTheme, part: 'drawings' | 'tables'): void {
        const isLeft = coords.leftOffsetPx > 0; // the scale docks left
        const fullW = ctx.canvas.width / coords.dpr;
        const axisW = fullW - dataW;
        const clipX = isLeft ? axisW : 0;
        const { pane } = e;
        const paneTips: LabelTipRegion[] = [];
        ctx.save();
        ctx.translate(0, pane.bounds.top); // pane-relative space (drawings use [0, H])
        ctx.beginPath();
        ctx.rect(clipX, 0, dataW, pane.bounds.height);
        ctx.clip();
        if (part === 'drawings') {
            this.drawScene.setSet(e.set, e.indexOffset);
            this.drawScene.render(
                ctx,
                isLeft ? fullW : dataW,
                pane.bounds.height,
                (l) => coords.logicalToX(l),
                (price) => coords.priceToY(price, pane.scale, pane.bounds) - pane.bounds.top,
            );
            paneTips.push(...this.drawScene.labelTipRegions());
        } else {
            for (const t of e.tables) paintTable(ctx, t, { paneHeight: pane.bounds.height, plotWidth: dataW, plotLeft: clipX, theme }, paneTips);
        }
        ctx.restore();
        // Collect this entry's tooltip rects, shifted from pane space into plot space.
        for (const r of paneTips) {
            this.tips.push({ ...r, top: r.top + pane.bounds.top, bottom: r.bottom + pane.bounds.top });
        }
    }

    /** Tooltip of the topmost label or table cell under a plot-space point, or null. Fed by the last prepare. */
    labelTooltipAt(x: number, y: number): string | null {
        for (let i = this.tips.length - 1; i >= 0; i -= 1) {
            const r = this.tips[i]!;
            if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return r.text;
        }
        return null;
    }
}

/**
 * Merge the indicator slices with the user-drawing slices into one per-pane, z-sorted
 * list for the backend. On a shared `beforeZ` the indicator content composites first
 * (user drawings stay on top of engine output at the same slot).
 */
export function mergeSlices(
    indicator: ReadonlyMap<string, DrawingSlice[]>,
    user: ReadonlyMap<string, ReadonlyArray<DrawingSlice>>,
): ReadonlyMap<string, DrawingSlice[]> {
    const out = new Map<string, DrawingSlice[]>();
    for (const [paneId, slices] of indicator) out.set(paneId, [...slices]);
    for (const [paneId, slices] of user) out.set(paneId, [...(out.get(paneId) ?? []), ...slices]);
    for (const slices of out.values()) slices.sort((a: any, b: any) => a.beforeZ - b.beforeZ); // stable: ties keep indicator-first
    return out;
}
