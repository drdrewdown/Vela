// @vitest-environment jsdom
// `indicators:templateApplied`: one event per successful apply, from every door (the API, a
// chip, a shortcut), after the remembered interval and symbol have switched, carrying the
// cells it reached and a copy of the template's host data.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';

(globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v };
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

import { VelaWorkspace } from '../src/workspace/VelaWorkspace';

beforeAll(() => {
    Element.prototype.animate ??= (() => ({ cancel() {}, finish() {}, addEventListener() {} })) as unknown as Element['animate'];
});

const live: VelaWorkspace[] = [];
afterEach(() => {
    for (const ws of live.splice(0)) ws.destroy();
});

function mount(opts: Record<string, unknown> = {}): { ws: VelaWorkspace; host: HTMLElement } {
    const host = document.createElement('div');
    document.body.append(host);
    const ws = new VelaWorkspace(host, { layout: '2h', volume: false, timeframe: '15', ...opts } as never);
    live.push(ws);
    return { ws, host };
}

type Applied = { name: string; cells: string[]; allCells: boolean; extras: Record<string, unknown> | null };

function record(ws: VelaWorkspace): Applied[] {
    const seen: Applied[] = [];
    ws.on('indicators:templateApplied', (e) => void seen.push(e));
    return seen;
}

const tpl = (name: string, extra: Record<string, unknown> = {}) => ({ name, indicators: { manifest: [], natives: ['volume'] }, createdAt: 1, updatedAt: 1, ...extra });

describe('indicators:templateApplied', () => {
    it('fires once per apply with the cells it reached', () => {
        const { ws } = mount({ indicatorTemplates: [tpl('Clean')] });
        const seen = record(ws);
        ws.applyIndicatorTemplate('Clean', { cellId: 'c2' });
        expect(seen).toEqual([{ name: 'Clean', cells: ['c2'], allCells: false, extras: null }]);
        ws.applyIndicatorTemplate('Clean', { allCells: true });
        expect(seen).toHaveLength(2);
        expect(seen[1]).toEqual({ name: 'Clean', cells: ['c1', 'c2'], allCells: true, extras: null });
    });

    it('carries the template\'s extras as a copy', () => {
        const { ws } = mount({ indicatorTemplates: [tpl('Carried', { extras: { panel: { mode: 'wide' } } })] });
        const seen = record(ws);
        ws.applyIndicatorTemplate('Carried', { cellId: 'c1' });
        expect(seen[0]!.extras).toEqual({ panel: { mode: 'wide' } });
        (seen[0]!.extras!.panel as { mode: string }).mode = 'changed';
        expect(ws.builtInIndicatorTemplates()[0]!.extras).toEqual({ panel: { mode: 'wide' } });
    });

    it('fires after the remembered interval has switched', () => {
        const { ws } = mount({ indicatorTemplates: [tpl('Hourly', { timeframe: '60' })] });
        let tfSeen = '';
        ws.on('indicators:templateApplied', (e) => {
            tfSeen = ws.cell(e.cells[0]!)!.timeframe;
        });
        ws.applyIndicatorTemplate('Hourly', { cellId: 'c1' });
        expect(tfSeen).toBe('60');
    });

    it('a chip click and a shortcut reach it', () => {
        const { ws, host } = mount();
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Mine');
        const seen = record(ws);
        host.querySelector<HTMLButtonElement>('.vela-bb-template')!.click();
        ws.keymap.handleKeydown(new KeyboardEvent('keydown', { key: '1', altKey: true, cancelable: true }));
        expect(seen.map((e) => [e.name, e.cells])).toEqual([['Mine', ['c1']], ['Mine', ['c1']]]);
    });

    it('a failed apply emits nothing', () => {
        const { ws } = mount();
        const seen = record(ws);
        expect(ws.applyIndicatorTemplate('Nobody')).toEqual({ ok: false, reason: 'unknown' });
        expect(seen).toEqual([]);
    });
});
