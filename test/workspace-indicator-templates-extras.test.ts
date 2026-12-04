// @vitest-environment jsdom
// The `indicatorTemplateExtras` option: a host's own data captured into a template when it is
// saved with `includeExtras`, from the saving cell, and set or cleared afterwards with
// `setIndicatorTemplateExtras`. Without the option, `includeExtras` does nothing.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';

(globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v };
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

import { VelaWorkspace } from '../src/workspace/VelaWorkspace';
import { MAX_TEMPLATE_EXTRAS_BYTES } from '../src/workspace/persist';

beforeAll(() => {
    Element.prototype.animate ??= (() => ({ cancel() {}, finish() {}, addEventListener() {} })) as unknown as Element['animate'];
});

const live: VelaWorkspace[] = [];
afterEach(() => {
    for (const ws of live.splice(0)) ws.destroy();
});

function mount(opts: Record<string, unknown> = {}): VelaWorkspace {
    const host = document.createElement('div');
    document.body.append(host);
    const ws = new VelaWorkspace(host, { layout: '2h', volume: false, timeframe: '15', ...opts } as never);
    live.push(ws);
    return ws;
}

describe('indicatorTemplateExtras', () => {
    it('a save with includeExtras captures from the saving cell and stores the result', () => {
        const capture = vi.fn((cellId: string) => ({ panel: { from: cellId } }));
        const ws = mount({ indicatorTemplateExtras: { label: 'Include panel settings', capture } });
        ws.setActiveCell('c1');
        expect(ws.saveIndicatorTemplate('Carried', { cellId: 'c2', includeExtras: true }).ok).toBe(true);
        expect(capture).toHaveBeenCalledWith('c2');
        expect(ws.indicatorTemplates()[0]!.extras).toEqual({ panel: { from: 'c2' } });
    });

    it('without includeExtras nothing is captured and nothing carried', () => {
        const capture = vi.fn(() => ({ panel: 1 }));
        const ws = mount({ indicatorTemplateExtras: { label: 'Include panel settings', capture } });
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Plain');
        ws.saveIndicatorTemplate('Off', { includeExtras: false });
        expect(capture).not.toHaveBeenCalled();
        expect(ws.indicatorTemplates().map((t) => 'extras' in t)).toEqual([false, false]);
    });

    it('a capture that returns null leaves no extras', () => {
        const ws = mount({ indicatorTemplateExtras: { label: 'Include panel settings', capture: () => null } });
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Nothing', { includeExtras: true });
        expect('extras' in ws.indicatorTemplates()[0]!).toBe(false);
    });

    it('without the option includeExtras is ignored', () => {
        const ws = mount();
        ws.setActiveCell('c1');
        expect(ws.saveIndicatorTemplate('Bare', { includeExtras: true }).ok).toBe(true);
        expect('extras' in ws.indicatorTemplates()[0]!).toBe(false);
    });

    it('a re-save with includeExtras keeps the data it has when there is nothing to capture', () => {
        const bare = mount();
        bare.setActiveCell('c1');
        bare.saveIndicatorTemplate('Synced');
        bare.setIndicatorTemplateExtras('Synced', { panel: { mode: 'wide' } });
        expect(bare.saveIndicatorTemplate('Synced', { includeExtras: true }).ok).toBe(true);
        expect(bare.indicatorTemplates()[0]!.extras).toEqual({ panel: { mode: 'wide' } });

        let data: Record<string, unknown> | null = { panel: { mode: 'dense' } };
        const ws = mount({ indicatorTemplateExtras: { label: 'Include panel settings', capture: () => data } });
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Held', { includeExtras: true });
        data = null;
        ws.saveIndicatorTemplate('Held', { includeExtras: true });
        expect(ws.indicatorTemplates()[0]!.extras).toEqual({ panel: { mode: 'dense' } });
        data = { blob: 'x'.repeat(MAX_TEMPLATE_EXTRAS_BYTES) };
        ws.saveIndicatorTemplate('Held', { includeExtras: true });
        expect(ws.indicatorTemplates()[0]!.extras).toEqual({ panel: { mode: 'dense' } });
    });

    it('setIndicatorTemplateExtras sets, clears with null, refuses an unknown name, and announces', () => {
        const ws = mount();
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Mine');
        let announced = 0;
        ws.on('indicators:templates', () => announced++);
        expect(ws.setIndicatorTemplateExtras('mine', { panel: { mode: 'wide' } })).toBe(true);
        expect(ws.indicatorTemplates()[0]!.extras).toEqual({ panel: { mode: 'wide' } });
        expect(ws.setIndicatorTemplateExtras('Mine', null)).toBe(true);
        expect('extras' in ws.indicatorTemplates()[0]!).toBe(false);
        expect(ws.setIndicatorTemplateExtras('Nobody', { a: 1 })).toBe(false);
        expect(announced).toBe(2);
    });

    it('setIndicatorTemplateExtras refuses data it cannot carry and keeps what the template has', () => {
        const ws = mount();
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Mine');
        ws.setIndicatorTemplateExtras('Mine', { panel: { mode: 'wide' } });
        let announced = 0;
        ws.on('indicators:templates', () => announced++);
        expect(ws.setIndicatorTemplateExtras('Mine', { blob: 'x'.repeat(MAX_TEMPLATE_EXTRAS_BYTES) })).toBe(false);
        expect(ws.setIndicatorTemplateExtras('Mine', [1, 2] as never)).toBe(false);
        expect(ws.setIndicatorTemplateExtras('Mine', {})).toBe(false);
        expect(ws.indicatorTemplates()[0]!.extras).toEqual({ panel: { mode: 'wide' } });
        expect(announced).toBe(0);
    });
});
