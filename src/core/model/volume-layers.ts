/**
 * Config payloads the built-in volume native indicators push to the renderer's bespoke
 * layers via `setNativeData` (see the port). Both indicators draw with their OWN local
 * scale (never through the indicator model), so their units can't disturb the price
 * autoscale; the payloads carry only cosmetics/shape — the layers read the chart's bars
 * directly each frame.
 */

/** `setNativeData('volume', …)`: bottom-anchored per-bar volume columns on the price pane. */
export interface VolumeLayerData {
    /** Column colour for an up bar; `null` follows the chart's candle up colour. */
    upColor: string | null;
    /** Column colour for a down bar; `null` follows the chart's candle down colour. */
    downColor: string | null;
    /** Pane-height fraction (0..1) the tallest VISIBLE bar occupies (the layer's own scale). */
    heightFrac: number;
    /** A moving average of volume drawn over the columns on their own scale; `null` when off. */
    ma?: VolumeMaData | null;
}

/** The volume moving-average line: one value per chart bar (NaN while warming up or across a gap). */
export interface VolumeMaData {
    /** Index-aligned to the chart's bars. */
    values: readonly number[];
    color: string;
    width: number;
    /** Legend label, e.g. `SMA 20`. */
    label: string;
}

/** `setNativeData('vpvr', …)`: right-anchored visible-range volume-by-price profile. */
export interface VpvrLayerData {
    /** Number of price rows the visible range is bucketed into. */
    rows: number;
    /** Pane-width fraction (0..1) of the largest row (the profile's horizontal scale). */
    widthFrac: number;
    upColor: string;
    downColor: string;
    /** Outline the point-of-control (highest-volume) row. */
    showPoc: boolean;
    /** Volume fraction (0..1) the highlighted value area covers (rows outside it draw dimmer). */
    valueAreaFrac: number;
}
