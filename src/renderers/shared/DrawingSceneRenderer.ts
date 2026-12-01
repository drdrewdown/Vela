import type {
    LabelStyle,
    LabelYLoc,
    DrawingLine,
    DrawingBox,
    DrawingLabel,
    DrawingPolyline,
    DrawingLinefill,
    DrawingExtend,
    DrawingGradientStop,
    BoxTextSize,
    BoxVAlign,
} from '../../core/model/drawings';
import type { SeriesSpec, MarkerPoint, MarkerSeries } from '../../core/model/series';
import type { VelaTheme } from '../../core/options';
import { dashPattern, extendEndpoints, contrastColor, namedFontSize, autoFontSize } from './drawing-geometry';
import { wrapTextLines } from './text-wrap';

/** The full set of Pine drawings for one indicator, batched into one pass. */
export interface DrawingSet {
    lines: DrawingLine[];
    boxes: DrawingBox[];
    labels: DrawingLabel[];
    polylines: DrawingPolyline[];
    linefills: DrawingLinefill[];
}

/** Renderer-side resolvers (kept out of core); identical across backends. */
export interface LayerDeps {
    /** Drawing `bar_time` (ms) → fractional logical bar index. */
    timeToLogical: (ms: number) => number;
    /** Bar high/low at a (rounded) logical index, for label yloc above/below. */
    barAt: (logical: number) => { high: number; low: number } | null;
    theme: VelaTheme;
    /** Merge overlapping chips/labels into one (default true). */
    mergeLabels?: () => boolean;
}

/** Drawing price range over the visible bar window (backend-neutral autoscale geometry). */
export interface DrawingPriceRange {
    min: number;
    max: number;
    aboveMargin: number;
    belowMargin: number;
}

export const EMPTY_DRAWING_SET: DrawingSet = { lines: [], boxes: [], labels: [], polylines: [], linefills: [] };

/** A model shape carrying optional Pine drawing arrays (structurally `IndicatorModel`). */
export interface DrawingSetSource {
    lines?: DrawingLine[];
    boxes?: DrawingBox[];
    labels?: DrawingLabel[];
    polylines?: DrawingPolyline[];
    linefills?: DrawingLinefill[];
    /** Value series; only `kind: 'markers'` entries contribute (see {@link markerLabels}). */
    series?: SeriesSpec[];
}

/** `MarkerPoint.shape` is a neutral token "mapped per renderer" — this is the mapping.
 *  Case-insensitive; anything outside the point-shape label styles paints as a circle. */
const MARKER_SHAPES: ReadonlySet<LabelStyle> = new Set<LabelStyle>([
    'circle', 'square', 'diamond', 'flag', 'arrowup', 'arrowdown', 'triangleup', 'triangledown', 'cross', 'xcross',
]);

function markerStyle(shape: string): LabelStyle {
    const token = shape.trim().toLowerCase() as LabelStyle;
    return MARKER_SHAPES.has(token) ? token : 'circle';
}

const MARKER_YLOC: Record<MarkerPoint['position'], LabelYLoc> = { aboveBar: 'abovebar', belowBar: 'belowbar', inBar: 'inbar' };

/**
 * The labels one `kind: 'markers'` series paints as. Memoised on the markers ARRAY: the
 * drawing set is rebuilt several times per frame, and a value patch replaces the array
 * (never mutates it), so identity is exactly the right cache key — unchanged markers cost
 * nothing per frame, a patch invalidates on its own.
 */
const markerLabelCache = new WeakMap<readonly MarkerPoint[], { seriesId: string; paneId: string; overlay: boolean; labels: DrawingLabel[] }>();

/** Inclusive epoch-ms window; a drawing set built with one carries only the marker labels and
 *  the time-anchored labels inside it. */
export interface TimeWindow {
    from: number;
    to: number;
}

/** How far past the canvas edges, in CSS px, a label's anchor may sit and still be painted (its
 *  text can reach into view). A drawing window must cover at least this much. */
export const LABEL_CULL_PX = 50;

/**
 * A label list's time-anchored labels, ordered by time so a viewport window is a binary search.
 * Labels a window cannot judge by their anchor — bar-index anchors, labels riding a segment,
 * pinned price chips — are kept in every window. Memoised on the list, which a patch replaces.
 */
interface LabelTimeIndex {
    length: number;
    times: Float64Array;
    order: Int32Array;
    always: Int32Array;
}

const labelTimeIndexCache = new WeakMap<readonly DrawingLabel[], LabelTimeIndex>();

function labelTimeIndex(labels: readonly DrawingLabel[]): LabelTimeIndex {
    const hit = labelTimeIndexCache.get(labels);
    if (hit && hit.length === labels.length) return hit;
    const anchored: number[] = [];
    const always: number[] = [];
    labels.forEach((l, i) => {
        const pinned = l.style === 'label_left' && l.yloc === 'price';
        (l.xloc === 'bar_time' && !l.track && !pinned ? anchored : always).push(i);
    });
    anchored.sort((a, b) => labels[a]!.x - labels[b]!.x || a - b);
    const index: LabelTimeIndex = {
        length: labels.length,
        times: Float64Array.from(anchored, (i) => labels[i]!.x),
        order: Int32Array.from(anchored),
        always: Int32Array.from(always),
    };
    labelTimeIndexCache.set(labels, index);
    return index;
}

/** First index with `times[i] >= t` in a sorted array. */
function lowerBoundTime(times: Float64Array, t: number): number {
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (times[mid]! < t) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

/** The labels a viewport window can show, in their original (paint) order. */
export function windowLabels(labels: readonly DrawingLabel[], window?: TimeWindow): readonly DrawingLabel[] {
    if (!window || labels.length === 0) return labels;
    const index = labelTimeIndex(labels);
    const lo = lowerBoundTime(index.times, window.from);
    const hi = lowerBoundTime(index.times, window.to + 1);
    if (hi - lo === index.times.length) return labels;
    const pick = new Int32Array(index.always.length + hi - lo);
    pick.set(index.always);
    pick.set(index.order.subarray(lo, hi), index.always.length);
    pick.sort();
    return Array.from(pick, (i) => labels[i]!);
}

/** First index with `labels[i].x >= t` in a time-sorted label array. */
function lowerBound(labels: readonly DrawingLabel[], t: number): number {
    let lo = 0;
    let hi = labels.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (labels[mid]!.x < t) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

function labelsOfMarkerSeries(s: MarkerSeries, paneId: string): DrawingLabel[] {
    const overlay = s.overlay === true;
    const hit = markerLabelCache.get(s.markers);
    if (hit && hit.seriesId === s.id && hit.paneId === paneId && hit.overlay === overlay) return hit.labels;
    const labels: DrawingLabel[] = s.markers.map((m, i) => ({
        id: `${s.id}:${m.time}:${i}`,
        paneId,
        xloc: 'bar_time',
        x: m.time,
        // bar-anchored labels carry no price (Pine passes `na`); `inbar` resolves to the bar's midpoint at paint time
        y: Number.NaN,
        yloc: MARKER_YLOC[m.position],
        text: m.text,
        tooltip: m.tooltip ?? m.text,
        style: markerStyle(m.shape),
        color: m.color,
        size: m.size ?? 'small',
        textAlign: 'center',
        fontFamily: 'default',
        ...(overlay ? { overlay: true } : {}),
    }));
    // Kept time-sorted so a viewport window is a binary search, not a scan. Markers arrive in
    // bar order from every producer we know; an unsorted series pays one sort per patch.
    for (let i = 1; i < labels.length; i++) {
        if (labels[i]!.x < labels[i - 1]!.x) {
            labels.sort((a, b) => a.x - b.x);
            break;
        }
    }
    markerLabelCache.set(s.markers, { seriesId: s.id, paneId, overlay, labels });
    return labels;
}

/**
 * A `kind: 'markers'` series painted as point-shape labels — the painter that already owns
 * above/below-bar anchoring, autoscale headroom, viewport clipping and hover tooltips.
 * A marker's text doubles as its tooltip unless it carries one. Ids are series-scoped and
 * stable across runs.
 */
export function markerLabels(series: readonly SeriesSpec[] | undefined, paneId = '', window?: TimeWindow): DrawingLabel[] {
    const out: DrawingLabel[] = [];
    for (const s of series ?? []) {
        if (s.kind !== 'markers' || s.markers.length === 0) continue;
        const all = labelsOfMarkerSeries(s, paneId);
        if (!window) {
            for (const l of all) out.push(l);
            continue;
        }
        // Only the labels in the viewport enter the frame's drawing set — a marker study on
        // tens of thousands of bars costs the frame what is on screen, nothing more.
        const lo = lowerBound(all, window.from);
        const hi = lowerBound(all, window.to + 1);
        for (let i = lo; i < hi; i++) out.push(all[i]!);
    }
    return out;
}

/** A model's Pine drawings routed ONE way: its own pane (`overlay` false) or forced onto
 *  the price pane (`overlay` true, Pine's `force_overlay`) — every consumer of a model's
 *  drawings splits along this same seam. */
export function modelDrawingSet(m: DrawingSetSource, overlay: boolean, window?: TimeWindow): DrawingSet {
    const want = (d: { overlay?: boolean }): boolean => Boolean(d.overlay) === overlay;
    return {
        lines: (m.lines ?? []).filter(want),
        boxes: (m.boxes ?? []).filter(want),
        labels: [...windowLabels(m.labels ?? [], window), ...markerLabels(m.series, '', window)].filter(want),
        polylines: (m.polylines ?? []).filter(want),
        linefills: (m.linefills ?? []).filter(want),
    };
}

/** True when the set draws nothing at all. */
export function drawingSetEmpty(s: DrawingSet): boolean {
    return !s.lines.length && !s.boxes.length && !s.labels.length && !s.polylines.length && !s.linefills.length;
}

/** Hover hit-rect of one rendered label that carries a tooltip (canvas coords of the last render). */
export interface LabelTipRegion {
    left: number;
    top: number;
    right: number;
    bottom: number;
    text: string;
}

function fontSizePx(size: BoxTextSize): number {
    return size === 'auto' ? 12 : namedFontSize(size);
}

/** A vertical gradient from pixel row `y0` (offset 0) to `y1` (offset 1); offsets outside 0..1 clamp to the edges. */
function verticalGradient(ctx: CanvasRenderingContext2D, y0: number, y1: number, stops: ReadonlyArray<DrawingGradientStop>): CanvasGradient {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    for (const s of stops) g.addColorStop(Math.max(0, Math.min(1, s.offset)), s.color);
    return g;
}

/** A painted text block, in canvas pixels. */
interface TextRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

/** Box text laid out for painting: its font and colour, its anchor and lines, and the block it covers. */
interface BoxTextLayout {
    font: string;
    color: string;
    align: CanvasTextAlign;
    tx: number;
    lines: string[];
    lineH: number;
    blockTop: number;
    rect: TextRect;
}

function overlaps(a: TextRect, b: TextRect): boolean {
    return Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
}

/** The colour of the stop nearest a gradient's middle: what a box's default text is read against. */
function middleStop(stops: ReadonlyArray<DrawingGradientStop>): string {
    let best = stops[0]!;
    for (const s of stops) if (Math.abs(s.offset - 0.5) < Math.abs(best.offset - 0.5)) best = s;
    return best.color;
}

/**
 * Whether any painted part of a line — anchor segment plus its `extend`
 * projection — crosses the visible bar window `[lo, hi]` (logical x). A vertical
 * line (x1 == x2) extends along itself, so extend adds no horizontal coverage.
 */
function lineCoversWindow(a: number, b: number, extend: DrawingExtend, lo: number, hi: number): boolean {
    const minX = Math.min(a, b);
    const maxX = Math.max(a, b);
    if (a === b) return a >= lo && a <= hi;
    if (extend === "both") return true;
    if (extend === "left") return maxX >= lo;
    if (extend === "right") return minX <= hi;
    return maxX >= lo && minX <= hi;
}

/**
 * Backend-agnostic renderer for all Pine drawing objects (line/box/label/
 * polyline/linefill) — shared verbatim by the lightweight-charts `DrawingLayer`
 * primitive and the native renderer. The caller supplies a canvas2d context plus
 * `xOf` (logical→x) / `yOf` (price→y) closures; this class owns ONLY the drawing
 * logic + a measureText cache. Order, bottom→top: linefills → boxes → polylines
 * → lines → labels.
 */
export class DrawingSceneRenderer {
    /** measureText width cache, keyed by `${font} ${text}`, persists across frames. */
    private readonly widthCache = new Map<string, number>();
    /** Tooltip hit-rects captured while drawing the CURRENT set (rebuilt per render). */
    private tipRegions: LabelTipRegion[] = [];
    /**
     * Index offset of the CURRENT set's model: its `xloc:'bar_index'` coordinates count
     * from the model's anchor bar, so they shift by this to land on chart logical indices.
     * 0 (the norm) for whole-chart models; set alongside `setSet` when rendering a model
     * computed over a suffix of the bars. `bar_time` coordinates are unaffected.
     */
    private indexOffset = 0;

    constructor(
        private deps: LayerDeps,
        private set: DrawingSet = EMPTY_DRAWING_SET,
    ) {}

    setSet(set: DrawingSet, indexOffset = 0): void {
        this.set = set;
        this.indexOffset = indexOffset;
    }

    /** Refresh the coordinate/theme resolvers (the native backend rebinds per frame). */
    setDeps(deps: LayerDeps): void {
        this.deps = deps;
    }

    isEmpty(): boolean {
        const s = this.set;
        return !s.lines.length && !s.boxes.length && !s.labels.length && !s.polylines.length && !s.linefills.length;
    }

    /** Tooltip hit-rects of the labels drawn by the LAST `render` call (same coords as `ctx`). */
    labelTipRegions(): readonly LabelTipRegion[] {
        return this.tipRegions;
    }

    /** Draw the whole set into `ctx` using the supplied coordinate closures. */
    render(ctx: CanvasRenderingContext2D, W: number, H: number, xOf: (l: number) => number, yOf: (p: number) => number | null): void {
        this.tipRegions = [];
        if (this.isEmpty()) return;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, W, H);
        ctx.clip();
        this.drawLinefills(ctx, W, H, xOf, yOf);
        this.drawBoxes(ctx, W, H, xOf, yOf);
        this.drawPolylines(ctx, W, xOf, yOf);
        this.drawLines(ctx, W, H, xOf, yOf);
        this.drawLabels(ctx, W, H, xOf, yOf);
        ctx.restore();
    }

    /**
     * Price min/max (+ above/below pixel margins) over the drawings intersecting
     * the visible bar range [from, to] — for autoscale. Returns null if nothing
     * in range contributes a price.
     */
    priceRange(from: number, to: number): DrawingPriceRange | null {
        const lo = Math.min(from, to);
        const hi = Math.max(from, to);
        // Painted-part coverage: the anchor span plus the side(s) `extend` projects
        // toward. A one-sided extension paints nothing on its other side, so a window
        // entirely there must not inherit the drawing's prices.
        const visible = (a: number, b: number, extend: DrawingExtend): boolean => {
            if (extend === 'both') return true;
            if (extend === 'left') return Math.max(a, b) >= lo;
            if (extend === 'right') return Math.min(a, b) <= hi;
            return Math.max(a, b) >= lo && Math.min(a, b) <= hi;
        };
        let min = Infinity;
        let max = -Infinity;
        const fold = (v: number): void => {
            if (v < min) min = v;
            if (v > max) max = v;
        };

        for (const ln of this.set.lines) {
            if (ln.invisible) continue;
            // A line folds its ANCHOR prices (y1/y2) while some painted part of it
            // crosses the window: the extension widens WHERE the line is, but its
            // projected values never define the scale. A vertical line (x1 == x2)
            // extends along itself — no horizontal coverage beyond its own bar — so
            // one anchored off-screen contributes nothing (it paints nothing here).
            if (!lineCoversWindow(this.logicalOf(ln.xloc, ln.x1), this.logicalOf(ln.xloc, ln.x2), ln.extend, lo, hi)) continue;
            fold(ln.y1);
            fold(ln.y2);
        }
        for (const bx of this.set.boxes) {
            if (!bx.bgColor && !bx.bgGradient?.length && !(bx.borderColor && bx.borderWidth > 0) && !bx.text) continue;
            if (!visible(this.logicalOf(bx.xloc, bx.left), this.logicalOf(bx.xloc, bx.right), bx.extend)) continue;
            fold(bx.top);
            fold(bx.bottom);
        }
        for (const lf of this.set.linefills) {
            if (!lf.color) continue;
            const xs = [lf.line1.x1, lf.line1.x2, lf.line2.x1, lf.line2.x2].map((x: any, i: any) => this.logicalOf(i < 2 ? lf.line1.xloc : lf.line2.xloc, x));
            const lfExt: DrawingExtend = lf.line1.extend !== 'none' || lf.line2.extend !== 'none' ? 'both' : 'none';
            if (!visible(Math.min(...xs), Math.max(...xs), lfExt)) continue;
            fold(lf.line1.y1);
            fold(lf.line1.y2);
            fold(lf.line2.y1);
            fold(lf.line2.y2);
        }
        for (const pl of this.set.polylines) {
            if (pl.points.length < 2) continue;
            const xs = pl.points.map((p: any) => this.logicalOf(p.xloc, p.x));
            if (!visible(Math.min(...xs), Math.max(...xs), 'none')) continue;
            for (const p of pl.points) fold(p.price);
        }
        let aboveMargin = 0;
        let belowMargin = 0;
        for (const lb of this.set.labels) {
            const lx = this.logicalOf(lb.xloc, lb.x);
            if (!visible(lx, lx, 'none')) continue;
            if (lb.yloc === 'price') {
                fold(lb.y);
                continue;
            }
            if (lb.yloc === 'top' || lb.yloc === 'bottom') continue;
            const bar = this.deps.barAt(lx);
            if (!bar) continue;
            if (lb.yloc === 'inbar') {
                fold((bar.high + bar.low) / 2);
                continue;
            }
            fold(lb.yloc === 'abovebar' ? bar.high : bar.low);
            const fontPx = fontSizePx(lb.size);
            const lineCount = Math.max(1, (lb.text ?? '').split('\n').length);
            const ext = this.isPointShape(lb.style)
                ? 14 + Math.max(4, fontPx * 0.6) + 2
                : 14 + fontPx * 1.25 * lineCount + 8 + 7;
            if (lb.yloc === 'abovebar') aboveMargin = Math.max(aboveMargin, ext);
            else belowMargin = Math.max(belowMargin, ext);
        }

        if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
        return { min, max, aboveMargin, belowMargin };
    }

    private logicalOf(xloc: 'bar_index' | 'bar_time', x: number): number {
        return xloc === 'bar_time' ? this.deps.timeToLogical(x) : x + this.indexOffset;
    }

    // ── lines ────────────────────────────────────────────────────────────────
    private drawLines(ctx: CanvasRenderingContext2D, W: number, H: number, xOf: (l: number) => number, yOf: (p: number) => number | null): void {
        for (const ln of this.set.lines) {
            if (ln.invisible) continue;
            const x1 = xOf(this.logicalOf(ln.xloc, ln.x1));
            const x2 = xOf(this.logicalOf(ln.xloc, ln.x2));
            const y1 = yOf(ln.y1);
            const y2 = yOf(ln.y2);
            if (y1 === null || y2 === null) continue;
            const extL = ln.extend === "left" || ln.extend === "both";
            const extR = ln.extend === "right" || ln.extend === "both";
            if (!extL && !extR && (Math.max(x1, x2) < 0 || Math.min(x1, x2) > W)) continue;
            const [ax, ay, bx, by] = extendEndpoints(x1, y1, x2, y2, ln.extend, W, H);
            const color = ln.color ?? this.deps.theme.textColor;
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(bx, by);
            ctx.strokeStyle = color;
            ctx.lineWidth = ln.width;
            ctx.setLineDash(dashPattern(ln.style, ln.width));
            ctx.stroke();
            ctx.setLineDash([]);
            if (ln.tooltip) {
                const minX = Math.min(ax, bx);
                const maxX = Math.max(ax, bx);
                const minY = Math.min(ay, by) - 4;
                const maxY = Math.max(ay, by) + 4;
                this.tipRegions.push({ left: minX, right: maxX, top: minY, bottom: maxY, text: ln.tooltip });
            }
            const p2Right = x2 >= x1;
            if (ln.arrowRight) {
                const tip = (p2Right ? extR : extL) ? p2Right ? [bx, by] : [ax, ay] : [x2, y2];
                this.drawArrow(ctx, tip[0]!, tip[1]!, x1, y1, ln.width, color);
            }
            if (ln.arrowLeft) {
                const tip = (p2Right ? extL : extR) ? p2Right ? [ax, ay] : [bx, by] : [x1, y1];
                this.drawArrow(ctx, tip[0]!, tip[1]!, x2, y2, ln.width, color);
            }
        }
    }

    private drawArrow(ctx: CanvasRenderingContext2D, tipX: number, tipY: number, fromX: number, fromY: number, width: number, color: string): void {
        const angle = Math.atan2(tipY - fromY, tipX - fromX);
        const size = 6 + width * 2;
        const spread = 0.45;
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - size * Math.cos(angle - spread), tipY - size * Math.sin(angle - spread));
        ctx.lineTo(tipX - size * Math.cos(angle + spread), tipY - size * Math.sin(angle + spread));
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
    }

    // ── linefills ────────────────────────────────────────────────────────────
    private drawLinefills(ctx: CanvasRenderingContext2D, W: number, H: number, xOf: (l: number) => number, yOf: (p: number) => number | null): void {
        for (const lf of this.set.linefills) {
            if (!lf.color) continue;
            const a = this.resolveLine(lf.line1, W, H, xOf, yOf);
            const b = this.resolveLine(lf.line2, W, H, xOf, yOf);
            if (!a || !b) continue;
            const orient = (s: [number, number, number, number]): [number, number, number, number] =>
                s[0] > s[2] || (s[0] === s[2] && s[1] > s[3]) ? [s[2], s[3], s[0], s[1]] : s;
            const a2 = orient(a);
            const b2 = orient(b);
            ctx.beginPath();
            ctx.moveTo(a2[0], a2[1]);
            ctx.lineTo(a2[2], a2[3]);
            ctx.lineTo(b2[2], b2[3]);
            ctx.lineTo(b2[0], b2[1]);
            ctx.closePath();
            ctx.fillStyle = lf.color;
            ctx.fill();
        }
    }

    private resolveLine(ln: DrawingLine, W: number, H: number, xOf: (l: number) => number, yOf: (p: number) => number | null): [number, number, number, number] | null {
        const x1 = xOf(this.logicalOf(ln.xloc, ln.x1));
        const x2 = xOf(this.logicalOf(ln.xloc, ln.x2));
        const y1 = yOf(ln.y1);
        const y2 = yOf(ln.y2);
        if (y1 === null || y2 === null) return null;
        return extendEndpoints(x1, y1, x2, y2, ln.extend, W, H);
    }

    // ── polylines ──────────────────────────────────────────────────────────────
    private drawPolylines(ctx: CanvasRenderingContext2D, W: number, xOf: (l: number) => number, yOf: (p: number) => number | null): void {
        for (const pl of this.set.polylines) {
            const pts: Array<[number, number]> = [];
            // the pixel rows of the path's highest and lowest prices, which anchor a gradient fill
            let hiPrice = -Infinity;
            let loPrice = Infinity;
            let yHi = 0;
            let yLo = 0;
            for (const p of pl.points) {
                const y = yOf(p.price);
                if (y === null) continue;
                pts.push([xOf(this.logicalOf(p.xloc, p.x)), y]);
                if (p.price > hiPrice) {
                    hiPrice = p.price;
                    yHi = y;
                }
                if (p.price < loPrice) {
                    loPrice = p.price;
                    yLo = y;
                }
            }
            if (pts.length < 2) continue;
            let minX = Infinity;
            let maxX = -Infinity;
            for (const p of pts) {
                if (p[0] < minX) minX = p[0];
                if (p[0] > maxX) maxX = p[0];
            }
            if (maxX < 0 || minX > W) continue;
            ctx.beginPath();
            if (pl.curved) this.curvedPath(ctx, pts, pl.closed);
            else {
                ctx.moveTo(pts[0]![0], pts[0]![1]);
                for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i]![0], pts[i]![1]);
            }
            if (pl.closed) ctx.closePath();
            if (pl.fillGradient?.length) {
                ctx.fillStyle = verticalGradient(ctx, yHi, yLo, pl.fillGradient);
                ctx.fill();
            } else if (pl.fillColor) {
                ctx.fillStyle = pl.fillColor;
                ctx.fill();
            }
            if (pl.lineColor) {
                ctx.strokeStyle = pl.lineColor;
                ctx.lineWidth = pl.lineWidth;
                ctx.setLineDash(dashPattern(pl.lineStyle, pl.lineWidth));
                ctx.stroke();
                ctx.setLineDash([]);
                if (pl.arrowLeft || pl.arrowRight) {
                    const segs = pl.closed ? pts.length : pts.length - 1;
                    for (let i = 0; i < segs; i += 1) {
                        const a = pts[i]!;
                        const b = pts[(i + 1) % pts.length]!;
                        if (pl.arrowRight) this.drawArrow(ctx, b[0], b[1], a[0], a[1], pl.lineWidth, pl.lineColor);
                        if (pl.arrowLeft) this.drawArrow(ctx, a[0], a[1], b[0], b[1], pl.lineWidth, pl.lineColor);
                    }
                }
            }
        }
    }

    private curvedPath(ctx: CanvasRenderingContext2D, pts: Array<[number, number]>, closed: boolean): void {
        const n = pts.length;
        const at = (i: number): [number, number] => {
            if (closed) return pts[((i % n) + n) % n]!;
            return pts[Math.max(0, Math.min(n - 1, i))]!;
        };
        ctx.moveTo(pts[0]![0], pts[0]![1]);
        const last = closed ? n : n - 1;
        for (let i = 0; i < last; i += 1) {
            const p0 = at(i - 1);
            const p1 = at(i);
            const p2 = at(i + 1);
            const p3 = at(i + 2);
            const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
            const cp1y = p1[1] + (p2[1] - p0[1]) / 6;
            const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
            const cp2y = p2[1] - (p3[1] - p1[1]) / 6;
            ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2[0], p2[1]);
        }
    }

    // ── boxes ──────────────────────────────────────────────────────────────────
    private drawBoxes(ctx: CanvasRenderingContext2D, W: number, H: number, xOf: (l: number) => number, yOf: (p: number) => number | null): void {
        // Text blocks already painted by boxes that keep their text off each other (`avoidTextOverlap`).
        const kept: TextRect[] = [];
        for (const bx of this.set.boxes) {
            let xl = xOf(this.logicalOf(bx.xloc, bx.left));
            let xr = xOf(this.logicalOf(bx.xloc, bx.right));
            if (bx.extend === 'left' || bx.extend === 'both') xl = -2;
            if (bx.extend === 'right' || bx.extend === 'both') xr = W + 2;
            const yt = yOf(bx.top);
            const yb = yOf(bx.bottom);
            if (yt === null || yb === null) continue;

            const left = Math.min(xl, xr);
            const right = Math.max(xl, xr);
            const top = Math.min(yt, yb);
            const bottom = Math.max(yt, yb);
            const w = right - left;
            const h = bottom - top;

            if (right < 0 || left > W || bottom < 0 || top > H) continue;

            if (bx.bgGradient?.length) {
                ctx.fillStyle = verticalGradient(ctx, yt, yb, bx.bgGradient);
                ctx.fillRect(left, top, w, h);
            } else if (bx.bgColor) {
                ctx.fillStyle = bx.bgColor;
                ctx.fillRect(left, top, w, h);
            }
            if (bx.borderColor && bx.borderWidth > 0) {
                ctx.strokeStyle = bx.borderColor;
                ctx.lineWidth = bx.borderWidth;
                ctx.setLineDash(dashPattern(bx.borderStyle, bx.borderWidth));
                ctx.strokeRect(left, top, w, h);
                ctx.setLineDash([]);
            }
            // Aether: a labelled box answers hover on its LABEL only — a trader sweeping the cursor
            // through a zone must not get a tooltip from every rectangle under it. An unlabelled
            // box keeps the whole rectangle as its hit region.
            // A box keeping its text off others answers hover on its text alone: with no clear place
            // for the text it is not drawn, and the box has no hit region.
            const text = bx.text ? this.placeBoxText(ctx, bx, left, top, w, h, W, kept) : null;
            if (text) {
                this.paintBoxText(ctx, text);
                if (bx.avoidTextOverlap) kept.push(text.rect);
            }
            const silent = !text && !!bx.text && bx.avoidTextOverlap === true;
            if (bx.tooltip && !silent) this.tipRegions.push({ ...(text?.rect ?? { left, top, right, bottom }), text: bx.tooltip });
        }
    }

    private measure(ctx: CanvasRenderingContext2D, font: string, text: string): number {
        const key = `${font} ${text}`;
        let cached = this.widthCache.get(key);
        if (cached === undefined) {
            ctx.font = font;
            cached = ctx.measureText(text).width;
            this.widthCache.set(key, cached);
        }
        return cached;
    }

    private wrapText(ctx: CanvasRenderingContext2D, font: string, text: string, maxWidth: number): string[] {
        return wrapTextLines(text, maxWidth, (t) => this.measure(ctx, font, t));
    }

    /** Where the box text goes: at the box's own `vAlign`, or — for a box with `avoidTextOverlap` — at
     *  the first of its vertical alignments whose text block shares no pixel with one in `kept`. Null
     *  when the automatic size finds the box too small for readable text, or no alignment is clear. */
    private placeBoxText(ctx: CanvasRenderingContext2D, bx: DrawingBox, left: number, top: number, w: number, h: number, W: number, kept: readonly TextRect[]): BoxTextLayout | null {
        if (!bx.avoidTextOverlap) return this.layoutBoxText(ctx, bx, bx.vAlign, left, top, w, h, W);
        const order: BoxVAlign[] = [bx.vAlign, ...(['top', 'bottom', 'center'] as const).filter((v) => v !== bx.vAlign)];
        for (const vAlign of order) {
            const layout = this.layoutBoxText(ctx, bx, vAlign, left, top, w, h, W);
            if (!layout) return null;
            if (!kept.some((r) => overlaps(r, layout.rect))) return layout;
        }
        return null;
    }

    /** The box text laid out at `vAlign`, and the rectangle it covers; null when the automatic size
     *  finds the box too small to hold readable text. */
    private layoutBoxText(ctx: CanvasRenderingContext2D, bx: DrawingBox, vAlign: BoxVAlign, left: number, top: number, w: number, h: number, W: number): BoxTextLayout | null {
        const text = bx.text!;
        const family = bx.fontFamily === 'monospace' ? 'monospace' : this.deps.theme.fontFamily || 'sans-serif';
        const variant = `${bx.italic ? 'italic ' : ''}${bx.bold ? 'bold ' : ''}`;
        const pad = 4;

        let size = namedFontSize(bx.textSize);
        let lines: string[];
        if (size === 0) {
            const ref = `${variant}14px ${family}`;
            lines = bx.wrap ? this.wrapText(ctx, ref, text, Math.max(1, w - pad * 2)) : text.split('\n');
            let widest = 0;
            for (const l of lines) widest = Math.max(widest, this.measure(ctx, ref, l));
            size = autoFontSize(widest, lines.length, w - pad * 2, h);
            if (size === 0) return null;
        } else {
            const font = `${variant}${size}px ${family}`;
            lines = bx.wrap ? this.wrapText(ctx, font, text, Math.max(1, w - pad * 2)) : text.split('\n');
        }
        const font = `${variant}${size}px ${family}`;
        const lineH = size * 1.3;
        const blockH = lineH * lines.length;

        // Aether: a box that runs past the visible plot keeps its label ON SCREEN — the anchor
        // is clamped to the painted part of the box, so a right-aligned tag of a zone that
        // extends into the future sits at the plot's right edge instead of off-canvas.
        const visLeft = Math.max(left, 0);
        const visRight = Math.min(left + w, W);
        const align: CanvasTextAlign = bx.hAlign === 'left' ? 'left' : bx.hAlign === 'right' ? 'right' : 'center';
        const tx = bx.hAlign === 'left' ? visLeft + pad : bx.hAlign === 'right' ? visRight - pad : (visLeft + visRight) / 2;
        let blockTop: number;
        if (vAlign === 'top') blockTop = top + pad;
        else if (vAlign === 'bottom') blockTop = top + h - pad - blockH;
        else blockTop = top + (h - blockH) / 2;

        const textW = Math.max(1, ...lines.map((l) => this.measure(ctx, font, l)));
        const rawLeft = bx.hAlign === 'left' ? tx : bx.hAlign === 'right' ? tx - textW : tx - textW / 2;
        const hit = 3; // a little slack around the glyphs so the hover is forgiving
        return {
            font,
            color: bx.textColor ?? contrastColor(bx.bgGradient?.length ? middleStop(bx.bgGradient) : bx.bgColor),
            align,
            tx,
            lines,
            lineH,
            blockTop,
            rect: { left: rawLeft - hit, top: blockTop - hit, right: rawLeft + textW + hit, bottom: blockTop + blockH + hit },
        };
    }

    private paintBoxText(ctx: CanvasRenderingContext2D, t: BoxTextLayout): void {
        ctx.font = t.font;
        ctx.fillStyle = t.color;
        ctx.textAlign = t.align;
        ctx.textBaseline = 'middle';
        for (let i = 0; i < t.lines.length; i += 1) ctx.fillText(t.lines[i]!, t.tx, t.blockTop + (i + 0.5) * t.lineH);
    }

    // ── labels ───────────────────────────────────────────────────────────────
    private drawLabels(ctx: CanvasRenderingContext2D, W: number, H: number, xOf: (l: number) => number, yOf: (p: number) => number | null): void {
        const rawList: any[] = [];
        for (const lb of this.set.labels) {
            let px = xOf(this.logicalOf(lb.xloc, lb.x));
            if (lb.track) {
                // A label describing a segment rides the midpoint of the segment's visible part.
                const a = xOf(this.logicalOf(lb.xloc, lb.track.x1));
                const b = xOf(this.logicalOf(lb.xloc, lb.track.x2));
                const lo = Math.max(0, Math.min(a, b));
                const hi = Math.min(W, Math.max(a, b));
                if (lo <= hi) px = (lo + hi) / 2;
            }
            // Cull by x BEFORE any bar lookup or price projection: a chart with tens of
            // thousands of bar-anchored labels (marker studies) must pay only for the ones
            // in view. Pinned price chips are exempt — they re-anchor to the margin below.
            const pinned = lb.style === "label_left" && lb.yloc === "price";
            if (!pinned && (px < -LABEL_CULL_PX || px > W + LABEL_CULL_PX)) continue;
            let py;
            if (lb.yloc === "price") {
                py = yOf(lb.y);
            } else if (lb.yloc === "top") {
                py = 14;
            } else if (lb.yloc === "bottom") {
                py = H - 14;
            } else {
                const bar = this.deps.barAt(this.logicalOf(lb.xloc, lb.x));
                if (!bar) continue;
                if (lb.yloc === "inbar") {
                    py = yOf((bar.high + bar.low) / 2);
                } else {
                    const base = yOf(lb.yloc === "abovebar" ? bar.high : bar.low);
                    py = base === null ? null : base + (lb.yloc === "abovebar" ? -14 : 14);
                }
            }
            if (py === null) continue;
            // Respect visible range: price & bar-relative labels MUST disappear when off-screen vertically (no clamping to canvas edge)
            if (lb.yloc !== "top" && lb.yloc !== "bottom" && (py < -30 || py > H + 30)) continue;

            const fontPx = fontSizePx(lb.size);
            rawList.push({ lb, px, py, color: lb.color ?? this.deps.theme.textColor, fontPx });
        }

        const doMerge = this.deps.mergeLabels?.() ?? true;
        let renderList: any[] = [];

        if (!doMerge || rawList.length <= 1) {
            renderList = rawList;
        } else {
            // Separate into pinned right margin price chips vs on-chart anchored labels;
            // a label that opted out (`merge: false`) paints as it is and joins neither group
            const pinnedChips: any[] = [];
            const restLabels: any[] = [];

            for (const item of rawList) {
                if (item.lb.merge === false) {
                    renderList.push(item);
                } else if (item.lb.style === "label_left" && item.lb.yloc === "price") {
                    pinnedChips.push(item);
                } else {
                    restLabels.push(item);
                }
            }

            // 1. Pinned price chips. Where a chip paints is settled BEFORE any merge: past the
            // right edge it comes back to the margin, and off the left edge it does not paint —
            // so it takes no part in a merge either. A merged chip then sits at its rightmost
            // member: the mean of the anchors let one chip anchored far off the left drag the
            // level it merged with under the axis, or off the canvas altogether.
            const placed = pinnedChips.filter((item: any) => {
                item.px = DrawingSceneRenderer.pinnedX(item.lb.text, item.fontPx, item.px, W);
                return item.px >= -50;
            });
            // Group chips within MERGE_PX vertically — ticker-agnostic & zoom-adaptive — and
            // within MERGE_X_PX horizontally: chips at the margin share one x and merge, a
            // previous session's chip mid-chart keeps its own place and its own name.
            placed.sort((a: any, b: any) => a.py - b.py);
            const MERGE_PX = 20;
            const MERGE_X_PX = 40;
            const rows: any[][] = [];
            let a = 0;
            while (a < placed.length) {
                let b = a + 1;
                while (b < placed.length && placed[b].py - placed[a].py <= MERGE_PX) b++;
                const row = placed.slice(a, b).sort((g1: any, g2: any) => g1.px - g2.px);
                let c = 0;
                while (c < row.length) {
                    let d = c + 1;
                    while (d < row.length && row[d].px - row[c].px <= MERGE_X_PX) d++;
                    rows.push(row.slice(c, d));
                    c = d;
                }
                a = b;
            }
            for (const grp of rows) {
                if (grp.length === 1) {
                    renderList.push(grp[0]);
                } else {
                    // Tokenize label tags (remove trailing price)
                    const tok = (s: any) => (s || "").split("\n")[0].replace(/\s*[\d.,]+\s*$/, "").trim() || s;

                    // Priority hierarchy for merged chip style & color:
                    // Trade signals/orders > Key Levels / 777 > ICT Time / Liquidity / VP
                    grp.sort((g1, g2) => {
                        const getPriority = (g: any) => {
                            const id = g.lb.id || "";
                            if (id.startsWith("lbl_active_") || id.startsWith("trade_")) return 10;
                            if (id.startsWith("kl_") || id.startsWith("s777_") || id.startsWith("aether_")) return 8;
                            if (id.startsWith("ict_lbl_ny") || id.startsWith("ict_lbl_london")) return 6;
                            if (id.startsWith("ict_") || id.startsWith("vp_")) return 5;
                            return 1;
                        };
                        return getPriority(g2) - getPriority(g1);
                    });
                    const primary = grp[0]!;

                    // Tags joined by middle dot '·'
                    // Deduplicate tags while preserving order
                    const seenTags = new Set();
                    const tags: any[] = [];
                    for (const g of grp) {
                        const t = tok(g.lb.text);
                        if (t && !seenTags.has(t)) {
                            seenTags.add(t);
                            tags.push(t);
                        }
                    }
                    const mergedTag = tags.join("·");

                    // Price string: primary's price
                    const priceMatch = (primary.lb.text || "").match(/[\d.,]+\s*$/);
                    const priceStr = priceMatch ? priceMatch[0].trim() : "";
                    const mergedText = priceStr ? `${mergedTag} ${priceStr}` : mergedTag;

                    // Merge tooltips with separator
                    const mergedTooltip = grp.map((g: any) => g.lb.tooltip).filter(Boolean).join("\n──────\n");

                    const avgY = Math.round(grp.reduce((sum, g) => sum + g.py, 0) / grp.length);
                    const rightPx = Math.max(...grp.map((g: any) => g.px));

                    const mergedLb = {
                        ...primary.lb,
                        id: `merge_${grp.map((g: any) => g.lb.id).join("_")}`,
                        text: mergedText,
                        tooltip: mergedTooltip,
                        color: primary.color,
                    };

                    renderList.push({
                        lb: mergedLb,
                        px: rightPx,
                        py: avgY,
                        color: primary.color,
                        fontPx: primary.fontPx,
                    });
                }
            }

            // 2. Process Rest (on-chart anchored labels)
            if (restLabels.length > 0) {
                const unmerged = [...restLabels];
                while (unmerged.length > 0) {
                    const pivot = unmerged.shift();
                    const cluster = [pivot];
                    for (let i = unmerged.length - 1; i >= 0; i--) {
                        if (Math.abs(unmerged[i].px - pivot.px) <= 25 && Math.abs(unmerged[i].py - pivot.py) <= 15) {
                            cluster.push(unmerged.splice(i, 1)[0]);
                        }
                    }
                    if (cluster.length === 1) {
                        renderList.push(cluster[0]);
                    } else {
                        const tok = (s: any) => (s || "").split("\n")[0].replace(/\s*[\d.,]+\s*$/, "").trim() || s;
                        const mergedTag = cluster.map((g: any) => tok(g.lb.text)).join("·");
                        const primary = cluster[0]!;
                        const mergedTooltip = cluster.map((g: any) => g.lb.tooltip).filter(Boolean).join("\n──────\n");
                        renderList.push({
                            lb: {
                                ...primary.lb,
                                text: mergedTag,
                                tooltip: mergedTooltip,
                            },
                            px: Math.round(cluster.reduce((s: any, g: any) => s + g.px, 0) / cluster.length),
                            py: Math.round(cluster.reduce((s: any, g: any) => s + g.py, 0) / cluster.length),
                            color: primary.color,
                            fontPx: primary.fontPx,
                        });
                    }
                }
            }
        }

        // Now render items with right-margin clamping
        for (const item of renderList) {
            let { lb, px, py, color, fontPx } = item;

            // Pinned margin price chips: keep on-canvas near the right pane edge (a merged chip
            // is wider than the member that placed it, so the margin is settled again here).
            if (lb.style === "label_left" && lb.yloc === "price") {
                px = DrawingSceneRenderer.pinnedX(lb.text, fontPx, px, W);
                if (px < -50) continue;
            } else {
                if (px < -50 || px > W + 50) continue;
            }

            if (this.isPointShape(lb.style)) {
                if (!lb.noFill) this.drawLabelShape(ctx, lb.style, px, py, fontPx, color);
                if (lb.text) this.drawLabelText(ctx, lb, px, py + fontPx, fontPx);
                if (lb.tooltip) {
                    const r = Math.max(4, fontPx * 0.6) + 3;
                    this.tipRegions.push({ left: px - r, top: py - r, right: px + r, bottom: py + r, text: lb.tooltip });
                }
            } else if (lb.style === "none" || lb.style === "text_outline") {
                if (lb.text) {
                    this.drawLabelText(ctx, lb, px, py, fontPx, lb.style === "text_outline");
                    if (lb.tooltip) this.tipRegions.push(this.textRegion(ctx, lb, px, py, fontPx, lb.tooltip));
                }
            } else {
                const r = this.drawBubble(ctx, lb, px, py, fontPx, color);
                if (lb.tooltip) this.tipRegions.push({ left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h, text: lb.tooltip });
            }
        }
    }

    /** Where a pinned price chip paints: at its anchor, or pulled back to the right margin
     *  when the anchor lies past the edge (the width is estimated from the text). */
    private static pinnedX(text: string | undefined, fontPx: number, px: number, W: number): number {
        const estW = Math.max(45, (text?.length || 6) * (fontPx * 0.65) + 16);
        return px + estW + 14 > W ? W - estW - 14 : px;
    }

    private labelFont(lb: DrawingLabel, fontPx: number): string {
        const family = lb.fontFamily === 'monospace' ? 'monospace' : this.deps.theme.fontFamily || 'sans-serif';
        return `${lb.italic ? 'italic ' : ''}${lb.bold ? 'bold ' : ''}${fontPx}px ${family}`;
    }

    /** Hover rect of a text-only label (style none/text_outline/noFill), centered like drawLabelText. */
    private textRegion(ctx: CanvasRenderingContext2D, lb: DrawingLabel, cx: number, cy: number, fontPx: number, text: string): LabelTipRegion {
        const font = this.labelFont(lb, fontPx);
        const lines = (lb.text ?? '').split('\n');
        const w = Math.max(1, ...lines.map((l) => this.measure(ctx, font, l)));
        const h = fontPx * 1.25 * lines.length;
        const left = lb.textAlign === 'left' ? cx : lb.textAlign === 'right' ? cx - w : cx - w / 2;
        return { left, top: cy - h / 2, right: left + w, bottom: cy + h / 2, text };
    }

    private isPointShape(style: DrawingLabel['style']): boolean {
        switch (style) {
            case 'circle':
            case 'square':
            case 'diamond':
            case 'flag':
            case 'arrowup':
            case 'arrowdown':
            case 'triangleup':
            case 'triangledown':
            case 'cross':
            case 'xcross':
                return true;
            default:
                return false;
        }
    }

    private drawLabelText(ctx: CanvasRenderingContext2D, lb: DrawingLabel, cx: number, cy: number, fontPx: number, outline = false): void {
        ctx.font = this.labelFont(lb, fontPx);
        ctx.textAlign = lb.textAlign === 'left' ? 'left' : lb.textAlign === 'right' ? 'right' : 'center';
        ctx.textBaseline = 'middle';
        const lines = lb.text!.split('\n');
        const lineH = fontPx * 1.25;
        const startY = cy - (lineH * (lines.length - 1)) / 2;
        if (outline) {
            ctx.lineWidth = 3;
            ctx.strokeStyle = contrastColor(lb.textColor ?? this.deps.theme.textColor);
            for (let i = 0; i < lines.length; i += 1) ctx.strokeText(lines[i]!, cx, startY + i * lineH);
        }
        ctx.fillStyle = lb.textColor ?? this.deps.theme.textColor;
        for (let i = 0; i < lines.length; i += 1) ctx.fillText(lines[i]!, cx, startY + i * lineH);
    }

    private drawLabelShape(ctx: CanvasRenderingContext2D, style: DrawingLabel['style'], cx: number, cy: number, fontPx: number, color: string): void {
        const r = Math.max(4, fontPx * 0.6);
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, r * 0.3);
        ctx.beginPath();
        switch (style) {
            case 'circle':
                ctx.arc(cx, cy, r, 0, Math.PI * 2);
                ctx.fill();
                break;
            case 'square':
                ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
                break;
            case 'diamond':
                ctx.moveTo(cx, cy - r);
                ctx.lineTo(cx + r, cy);
                ctx.lineTo(cx, cy + r);
                ctx.lineTo(cx - r, cy);
                ctx.closePath();
                ctx.fill();
                break;
            case 'triangleup':
            case 'arrowup':
                ctx.moveTo(cx, cy - r);
                ctx.lineTo(cx + r, cy + r);
                ctx.lineTo(cx - r, cy + r);
                ctx.closePath();
                ctx.fill();
                break;
            case 'triangledown':
            case 'arrowdown':
                ctx.moveTo(cx, cy + r);
                ctx.lineTo(cx + r, cy - r);
                ctx.lineTo(cx - r, cy - r);
                ctx.closePath();
                ctx.fill();
                break;
            case 'flag':
                ctx.moveTo(cx - r * 0.7, cy - r);
                ctx.lineTo(cx - r * 0.7, cy + r);
                ctx.moveTo(cx - r * 0.7, cy - r);
                ctx.lineTo(cx + r, cy - r * 0.4);
                ctx.lineTo(cx - r * 0.7, cy + r * 0.2);
                ctx.stroke();
                ctx.fill();
                break;
            case 'cross':
                ctx.moveTo(cx, cy - r);
                ctx.lineTo(cx, cy + r);
                ctx.moveTo(cx - r, cy);
                ctx.lineTo(cx + r, cy);
                ctx.stroke();
                break;
            case 'xcross':
                ctx.moveTo(cx - r, cy - r);
                ctx.lineTo(cx + r, cy + r);
                ctx.moveTo(cx + r, cy - r);
                ctx.lineTo(cx - r, cy + r);
                ctx.stroke();
                break;
            default:
                ctx.arc(cx, cy, r, 0, Math.PI * 2);
                ctx.fill();
        }
    }

    /** Draw a bubble label; returns the bubble body rect (for tooltip hit-testing). */
    private drawBubble(ctx: CanvasRenderingContext2D, lb: DrawingLabel, px: number, py: number, fontPx: number, color: string): { x: number; y: number; w: number; h: number } {
        ctx.font = this.labelFont(lb, fontPx);
        const lines = (lb.text ?? '').split('\n');
        const padX = 6;
        const padY = 4;
        const lineH = fontPx * 1.25;
        const textW = Math.max(1, ...lines.map((l) => this.measure(ctx, ctx.font, l)));
        const w = textW + padX * 2;
        const h = lineH * lines.length + padY * 2;
        const ptr = 7;

        let bx = px - w / 2;
        let by = py - h - ptr;
        let pointer: 'down' | 'up' | 'left' | 'right' | 'none' = 'down';
        switch (lb.style) {
            case 'label_up':
                bx = px - w / 2; by = py + ptr; pointer = 'up'; break;
            case 'label_left':
                bx = px + ptr; by = py - h / 2; pointer = 'left'; break;
            case 'label_right':
                bx = px - w - ptr; by = py - h / 2; pointer = 'right'; break;
            case 'label_center':
                bx = px - w / 2; by = py - h / 2; pointer = 'none'; break;
            case 'label_lower_left':
                bx = px + ptr; by = py - h - ptr; pointer = 'none'; break;
            case 'label_lower_right':
                bx = px - w - ptr; by = py - h - ptr; pointer = 'none'; break;
            case 'label_upper_left':
                bx = px + ptr; by = py + ptr; pointer = 'none'; break;
            case 'label_upper_right':
                bx = px - w - ptr; by = py + ptr; pointer = 'none'; break;
            default:
                bx = px - w / 2; by = py - h - ptr; pointer = 'down';
        }

        if (!lb.noFill) {
            ctx.fillStyle = color;
            this.roundRect(ctx, bx, by, w, h, 4);
            ctx.fill();
            if (pointer !== 'none') {
                ctx.beginPath();
                if (pointer === 'down') {
                    ctx.moveTo(px - ptr, by + h);
                    ctx.lineTo(px + ptr, by + h);
                    ctx.lineTo(px, py);
                } else if (pointer === 'up') {
                    ctx.moveTo(px - ptr, by);
                    ctx.lineTo(px + ptr, by);
                    ctx.lineTo(px, py);
                } else if (pointer === 'left') {
                    ctx.moveTo(bx, py - ptr);
                    ctx.lineTo(bx, py + ptr);
                    ctx.lineTo(px, py);
                } else {
                    ctx.moveTo(bx + w, py - ptr);
                    ctx.lineTo(bx + w, py + ptr);
                    ctx.lineTo(px, py);
                }
                ctx.closePath();
                ctx.fill();
            }
        }

        if (lb.text) {
            // With no bubble behind it, contrast-of-bubble is meaningless — fall
            // back to the theme's text color (same default as bare label text).
            ctx.fillStyle = lb.textColor ?? (lb.noFill ? this.deps.theme.textColor : contrastColor(color));
            ctx.textBaseline = 'middle';
            // Pine `textalign` aligns the LINES inside the bubble (the bubble itself stays put).
            let tx: number;
            if (lb.textAlign === 'left') {
                ctx.textAlign = 'left';
                tx = bx + padX;
            } else if (lb.textAlign === 'right') {
                ctx.textAlign = 'right';
                tx = bx + w - padX;
            } else {
                ctx.textAlign = 'center';
                tx = bx + w / 2;
            }
            const startY = by + padY + lineH / 2;
            for (let i = 0; i < lines.length; i += 1) ctx.fillText(lines[i]!, tx, startY + i * lineH);
        }
        return { x: bx, y: by, w, h };
    }

    private roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
        const rr = Math.min(r, w / 2, h / 2);
        ctx.beginPath();
        ctx.moveTo(x + rr, y);
        ctx.arcTo(x + w, y, x + w, y + h, rr);
        ctx.arcTo(x + w, y + h, x, y + h, rr);
        ctx.arcTo(x, y + h, x, y, rr);
        ctx.arcTo(x, y, x + w, y, rr);
        ctx.closePath();
    }
}
