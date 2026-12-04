// @vitest-environment jsdom
// The template strip in the bottom bar: a chip per saved template and per preset, the one
// the active chart shows highlighted (following its studies, their settings and visibility),
// a click applies, the `+` saves through the dialog, and a host can leave the strip out. A host
// with `indicatorTemplateExtras` gets its own switch in the dialog and a toggle in the menu.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';

(globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v };
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

import { VelaWorkspace } from '../src/workspace/VelaWorkspace';
import { MAX_TEMPLATE_EXTRAS_BYTES } from '../src/workspace/persist';
import { chipLabel, chipTooltip, templateMenuRows } from '../src/widget/template-strip';
import type { TemplateStripOptions } from '../src/widget/template-strip';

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
    const ws = new VelaWorkspace(host, { layout: '1', volume: false, timeframe: '15', ...opts } as never);
    live.push(ws);
    return { ws, host };
}

const chips = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>('.vela-bb-template')];
const names = (host: HTMLElement) => chips(host).map((c) => c.dataset.name);

describe('the template strip', () => {
    it('shows the saved templates, then the presets after a divider, and highlights the one the chart shows', async () => {
        const { ws, host } = mount({ indicatorTemplates: [{ name: 'Clean', indicators: { manifest: [], natives: ['volume'] }, createdAt: 0, updatedAt: 0 }] });
        ws.cell('c1')!.chart.addNativeIndicator('sma');
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Mine');
        expect(names(host)).toEqual(['Mine', 'Clean']);
        expect(host.querySelectorAll('.vela-bb-template-sep').length).toBe(1);
        expect(chips(host)[0]!.dataset.active).toBe('1');
        expect(chips(host)[1]!.dataset.builtin).toBe('1');
        expect(chips(host)[0]!.querySelector('.vela-bb-template-tf')!.textContent).toBe('15m');

        ws.cell('c1')!.chart.addNativeIndicator('rsi');
        await new Promise((r) => setTimeout(r, 0)); // the chart announces the add on its own tick
        expect(chips(host)[0]!.dataset.active).toBeUndefined();
        expect(chips(host)[0]!.dataset.drifted).toBe('1');
    });

    it('follows a study\'s settings and visibility, not only the studies added and removed', async () => {
        const { ws, host } = mount();
        const sma = ws.cell('c1')!.chart.addNativeIndicator('sma', { inputs: { length: 50 } });
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Fifty');
        const tick = () => new Promise((r) => setTimeout(r, 0));
        await tick();
        expect(chips(host)[0]!.dataset.active).toBe('1');

        sma.setInputs({ length: 20 });
        await tick();
        expect(chips(host)[0]!.dataset.active).toBeUndefined();
        expect(chips(host)[0]!.dataset.drifted).toBe('1');

        sma.setInputs({ length: 50 });
        await tick();
        expect(chips(host)[0]!.dataset.active).toBe('1');

        sma.setVisible(false);
        await tick();
        expect(chips(host)[0]!.dataset.active).toBeUndefined();
        expect(chips(host)[0]!.dataset.drifted).toBe('1');
    });

    it('a click applies the template to the active chart', () => {
        const { ws, host } = mount({ indicatorTemplates: [{ name: 'Clean', indicators: { manifest: [], natives: ['volume'] }, createdAt: 0, updatedAt: 0 }] });
        ws.cell('c1')!.chart.addNativeIndicator('sma');
        chips(host)[0]!.click();
        expect(ws.cell('c1')!.chart.indicators().map((h) => h.nativeType)).toEqual(['volume']);
        expect(chips(host)[0]!.dataset.active).toBe('1');
    });

    it('the + saves the active chart\'s set under the typed name, remembering the interval by default', () => {
        const { ws, host } = mount();
        ws.cell('c1')!.chart.addNativeIndicator('ema');
        ws.setActiveCell('c1');
        host.querySelector<HTMLButtonElement>('.vela-bb-template-add')!.click();
        const input = document.querySelector<HTMLInputElement>('input[aria-label="Template name"]')!;
        input.value = 'Fast';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        expect(ws.indicatorTemplates()).toMatchObject([{ name: 'Fast', timeframe: '15', indicators: { natives: ['ema'] } }]);
        expect(names(host)).toEqual(['Fast']);
    });

    it('the save dialog names its buttons, and its Save button commits', () => {
        const { ws, host } = mount();
        ws.setActiveCell('c1');
        host.querySelector<HTMLButtonElement>('.vela-bb-template-add')!.click();
        const footer = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="dialog-footer"] button')];
        expect(footer.map((b) => b.textContent)).toEqual(['Cancel', 'Save']);
        document.querySelector<HTMLInputElement>('input[aria-label="Template name"]')!.value = 'Slow';
        footer[1]!.click();
        expect(names(host)).toEqual(['Slow']);
    });

    it('the + is disabled once ten are saved', () => {
        const { ws, host } = mount();
        ws.setActiveCell('c1');
        for (let i = 0; i < 10; i++) ws.saveIndicatorTemplate(`T${i}`);
        expect(host.querySelector<HTMLButtonElement>('.vela-bb-template-add')!.disabled).toBe(true);
        ws.removeIndicatorTemplate('T0');
        expect(host.querySelector<HTMLButtonElement>('.vela-bb-template-add')!.disabled).toBe(false);
    });

    it('a host labels the remembered interval in its own grammar', () => {
        const { ws, host } = mount({ timeframeLabel: (tf: string) => `${tf} bars` });
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Own');
        expect(chips(host)[0]!.querySelector('.vela-bb-template-tf')!.textContent).toBe('15 bars');
        expect(chips(host)[0]!.title).toContain('interval 15 bars');
    });

    it('a host can leave the strip out', () => {
        const { host } = mount({ indicatorTemplateStrip: false });
        expect(host.querySelector('.vela-bb-templates')).toBeNull();
        expect(host.querySelector('.vela-widget-bottombar')).not.toBeNull();
    });
});

describe('the host\'s extras switch', () => {
    const switches = () => [...document.querySelectorAll<HTMLElement>('.vela-td-row')];
    const openSave = (host: HTMLElement, name: string) => {
        host.querySelector<HTMLButtonElement>('.vela-bb-template-add')!.click();
        document.querySelector<HTMLInputElement>('input[aria-label="Template name"]')!.value = name;
    };
    const commit = () => document.querySelector<HTMLInputElement>('input[aria-label="Template name"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const menuItem = (id: string) => {
        const rows = [...document.querySelectorAll<HTMLElement>(`li[data-vei-id="${id}"]`)];
        return rows[rows.length - 1]!;
    };
    const switchedOn = (li: HTMLElement) => li.querySelector('.vela-menu-switch')!.hasAttribute('data-on');
    /** Zag applies an open and a highlight on a later tick. */
    const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 50));
    const openMenu = async (chip: HTMLElement) => {
        chip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 30 }));
        await settled();
    };
    const pick = async (id: string) => {
        const row = menuItem(id);
        row.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: 50, clientY: 40 }));
        await settled();
        row.click();
        await settled();
    };

    it('the save dialog shows a third switch with the host\'s label and hint, off by default', () => {
        const { ws, host } = mount({ indicatorTemplateExtras: { label: 'Panel settings', hint: (id: string) => `wide (${id})`, capture: () => ({ panel: 1 }) } });
        ws.setActiveCell('c1');
        openSave(host, 'Off');
        const rows = switches();
        expect(rows).toHaveLength(3);
        expect(rows[2]!.querySelector('label')!.textContent).toBe('Panel settings wide (c1)');
        expect(rows[2]!.querySelector<HTMLInputElement>('input')!.checked).toBe(false);
        commit();
        expect('extras' in ws.indicatorTemplates()[0]!).toBe(false);
    });

    it('switched on, the save carries the captured extras', () => {
        const { ws, host } = mount({ indicatorTemplateExtras: { label: 'Panel settings', capture: () => ({ panel: { mode: 'wide' } }) } });
        ws.setActiveCell('c1');
        openSave(host, 'On');
        const input = switches()[2]!.querySelector<HTMLInputElement>('input')!;
        input.checked = true;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        commit();
        expect(ws.indicatorTemplates()[0]!.extras).toEqual({ panel: { mode: 'wide' } });
    });

    it('without the option the dialog has its two switches only', () => {
        const { ws, host } = mount();
        ws.setActiveCell('c1');
        openSave(host, 'Two');
        expect(switches()).toHaveLength(2);
    });

    it('the chip menu toggles the extras: checked when carried, off clears, on captures', async () => {
        let mode = 'wide';
        const { ws, host } = mount({ indicatorTemplateExtras: { label: 'Panel settings', capture: () => ({ panel: { mode } }) } });
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Mine', { includeExtras: true });
        await openMenu(chips(host)[0]!);
        expect(menuItem('extras').textContent).toContain('Panel settings');
        expect(switchedOn(menuItem('extras'))).toBe(true);
        await pick('extras');
        expect('extras' in ws.indicatorTemplates()[0]!).toBe(false);
        mode = 'narrow';
        await openMenu(chips(host)[0]!);
        expect(switchedOn(menuItem('extras'))).toBe(false);
        await pick('extras');
        expect(ws.indicatorTemplates()[0]!.extras).toEqual({ panel: { mode: 'narrow' } });
    });

    it('a switch in the open menu moves when it is clicked, without reopening the menu', async () => {
        const { ws, host } = mount({ symbol: 'BTCUSD', indicatorTemplateExtras: { label: 'Panel settings', capture: () => ({ panel: 1 }) } });
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Mine');
        await openMenu(chips(host)[0]!);
        for (const id of ['symbol', 'timeframe', 'extras']) {
            const before = switchedOn(menuItem(id));
            await pick(id);
            expect(switchedOn(menuItem(id)), `${id} after one click`).toBe(!before);
            await pick(id);
            expect(switchedOn(menuItem(id)), `${id} after two clicks`).toBe(before);
        }
        expect(menuItem('extras').closest('[data-state]')?.getAttribute('data-state')).toBe('open');
    });

    it('switching the extras toggle on with nothing to carry says so', async () => {
        let data: Record<string, unknown> | null = null;
        const { ws, host } = mount({ indicatorTemplateExtras: { label: 'Panel settings', capture: () => data } });
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Mine');
        const toast = () => host.querySelector<HTMLElement>('.vela-toast[data-open]');
        await openMenu(chips(host)[0]!);
        await pick('extras');
        expect('extras' in ws.indicatorTemplates()[0]!).toBe(false);
        expect(toast()?.textContent).toBe('Panel settings could not be added to the template.');
        expect(toast()?.dataset.type).toBe('error');
        data = { blob: 'x'.repeat(MAX_TEMPLATE_EXTRAS_BYTES) };
        toast()?.removeAttribute('data-open');
        await openMenu(chips(host)[0]!);
        await pick('extras');
        expect('extras' in ws.indicatorTemplates()[0]!).toBe(false);
        expect(toast()?.textContent).toBe('Panel settings could not be added to the template.');
    });

    it('a toggle handler typed for the interval and the symbol still fits the options', () => {
        const flipped: string[] = [];
        const onToggleMemory = (name: string, key: 'timeframe' | 'symbol'): void => void flipped.push(`${name}:${key}`);
        const opts: Pick<TemplateStripOptions, 'onToggleMemory'> = { onToggleMemory };
        opts.onToggleMemory('S', 'symbol');
        expect(flipped).toEqual(['S:symbol']);
    });

    it('Update re-captures the extras of a template that carries them', async () => {
        let mode = 'wide';
        const { ws, host } = mount({ indicatorTemplateExtras: { label: 'Panel settings', capture: () => ({ panel: { mode } }) } });
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Mine', { includeExtras: true });
        mode = 'narrow';
        await openMenu(chips(host)[0]!);
        await pick('update');
        expect(ws.indicatorTemplates()[0]!.extras).toEqual({ panel: { mode: 'narrow' } });
    });

    it('the tooltip says what the template carries', () => {
        const { ws, host } = mount({ indicatorTemplateExtras: { label: 'Panel settings', capture: () => ({ panel: 1 }) } });
        ws.setActiveCell('c1');
        ws.saveIndicatorTemplate('Mine', { includeExtras: true });
        expect(chips(host)[0]!.title.split('\n')).toContain('Carries Panel settings');
        expect(chipTooltip({ name: 'S', builtIn: false, studies: [], state: null, extras: true }, undefined, null, 'Panel settings').split('\n')).toContain('Carries Panel settings');
        expect(templateMenuRows({ name: 'S', builtIn: false, studies: [], state: null }).map((r) => r.id)).toEqual(['update', 'rename', 'timeframe', 'symbol', 'remove']);
        expect(templateMenuRows({ name: 'S', builtIn: false, studies: [], state: null, extras: true }, null, 'Panel settings').map((r) => r.id)).toEqual(['update', 'rename', 'timeframe', 'symbol', 'extras', 'remove']);
    });
});

describe('the chip\'s label, tooltip and menu', () => {
    it('cuts a long name with an ellipsis and keeps a short one', () => {
        expect(chipLabel('Scalp')).toBe('Scalp');
        expect(chipLabel('A very long template name')).toBe('A very long t…');
    });
    it('the tooltip lists the studies and what is remembered', () => {
        const tip = chipTooltip({ name: 'S', builtIn: false, timeframe: '5', symbol: 'CME:ES', studies: ['RSI', 'Volume'], state: null });
        expect(tip.split('\n')).toEqual(['S', 'RSI, Volume', 'Remembers interval 5m and symbol CME:ES']);
        expect(chipTooltip({ name: 'E', builtIn: true, studies: [], state: null })).toContain('No studies');
    });
    it('a saved chip manages; a preset only copies', () => {
        expect(templateMenuRows({ name: 'S', builtIn: false, timeframe: '5', studies: [], state: null }).map((r) => r.id)).toEqual(['update', 'rename', 'timeframe', 'symbol', 'remove']);
        expect(templateMenuRows({ name: 'S', builtIn: false, timeframe: '5', studies: [], state: null }).find((r) => r.id === 'timeframe')!.checked).toBe(true);
        expect(templateMenuRows({ name: 'P', builtIn: true, studies: [], state: null }).map((r) => r.id)).toEqual(['copy']);
    });
});
