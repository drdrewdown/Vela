// The indicator templates in the state document: a SHARED preference (one list per shell)
// of named indicator ledgers, validated like a cell's ledger, unique by name, capped — and
// additive: a document written before the field existed decodes exactly as it did. A template
// may carry the host's own data (`extras`), kept whole and never read.
import { describe, it, expect } from 'vitest';

import { MAX_INDICATOR_TEMPLATES, MAX_TEMPLATE_EXTRAS_BYTES, sanitizeIndicatorTemplates, sanitizeState, encodeState, decodeState } from '../src/state/document';

const base = { version: 1 as const, layout: '1', charts: [] };
const ledger = { manifest: ['Williams Fractal'], natives: ['volume', { type: 'sma', inputs: { length: 50 }, hidden: true }] };
const tpl = (name: string, extra: Record<string, unknown> = {}) => ({ name, indicators: ledger, createdAt: 1, updatedAt: 2, ...extra });

describe('indicator templates in the state document', () => {
    it('round-trips a template with its ledger, interval and symbol', () => {
        const doc = { ...base, indicatorTemplates: [tpl('Scalp', { timeframe: '1', symbol: 'CME:ES' })] };
        const back = decodeState(encodeState(sanitizeState(doc)!))!;
        expect(back.indicatorTemplates).toEqual([{ name: 'Scalp', indicators: ledger, timeframe: '1', symbol: 'CME:ES', createdAt: 1, updatedAt: 2 }]);
    });

    it('a document without the field decodes without it', () => {
        expect(sanitizeState(base)!.indicatorTemplates).toBeUndefined();
        expect(sanitizeState({ ...base, indicatorTemplates: [] })!.indicatorTemplates).toBeUndefined();
    });

    it('drops an entry without a name or a ledger, and validates the ledger like a cell\'s', () => {
        const doc = {
            ...base,
            indicatorTemplates: [
                { name: '', indicators: ledger },
                { name: 'No ledger' },
                { name: 'Loose', indicators: { manifest: [42, { nope: 1 }], natives: [{ type: 'rsi', inputs: 'bad', hidden: 'yes' }, null] } },
                'not an object',
            ],
        };
        expect(sanitizeState(doc)!.indicatorTemplates).toEqual([
            { name: 'Loose', indicators: { manifest: [], natives: ['rsi'] }, createdAt: expect.any(Number), updatedAt: expect.any(Number) },
        ]);
    });

    it('keeps the first of two names that differ only in case, trimmed', () => {
        const doc = { ...base, indicatorTemplates: [tpl('  Structure '), tpl('structure'), tpl('STRUCTURE')] };
        expect(sanitizeState(doc)!.indicatorTemplates!.map((t) => t.name)).toEqual(['Structure']);
    });

    it(`keeps at most ${MAX_INDICATOR_TEMPLATES}, in document order`, () => {
        const many = Array.from({ length: MAX_INDICATOR_TEMPLATES + 3 }, (_, i) => tpl(`T${i}`));
        const kept = sanitizeState({ ...base, indicatorTemplates: many })!.indicatorTemplates!;
        expect(kept.length).toBe(MAX_INDICATOR_TEMPLATES);
        expect(kept[kept.length - 1]!.name).toBe(`T${MAX_INDICATOR_TEMPLATES - 1}`);
    });

    it('a cell\'s ledger is validated exactly as before', () => {
        const doc = { ...base, charts: [{ id: 'c1', indicators: { manifest: ['Fractal', { name: 'X', props: { a: 1 } }], natives: [{ type: 'volume' }, { type: 'ema', inputs: { length: 9 } }] } }] };
        expect(sanitizeState(doc)!.charts[0]!.indicators).toEqual({ manifest: ['Fractal', { name: 'X', props: { a: 1 } }], natives: ['volume', { type: 'ema', inputs: { length: 9 } }] });
    });

    it('keeps the host\'s extras whole, as a copy', () => {
        const extras = { panel: { v: 1, style: 'dense', nested: [1, 2, { on: true }] } };
        const doc = { ...base, indicatorTemplates: [tpl('Carried', { extras })] };
        const back = decodeState(encodeState(sanitizeState(doc)!))!;
        expect(back.indicatorTemplates![0]!.extras).toEqual(extras);
        const kept = sanitizeIndicatorTemplates([tpl('Copied', { extras })])!;
        extras.panel.style = 'changed';
        expect(kept[0]!.extras).toEqual({ panel: { v: 1, style: 'dense', nested: [1, 2, { on: true }] } });
    });

    it('drops extras that are not a plain object, or too large, and keeps the template', () => {
        const big = { blob: 'x'.repeat(MAX_TEMPLATE_EXTRAS_BYTES) };
        const kept = sanitizeIndicatorTemplates([
            tpl('List', { extras: [1, 2] }),
            tpl('Text', { extras: 'panel' }),
            tpl('Null', { extras: null }),
            tpl('Big', { extras: big }),
        ])!;
        expect(kept.map((t) => t.name)).toEqual(['List', 'Text', 'Null', 'Big']);
        for (const t of kept) expect('extras' in t).toBe(false);
    });

    it('drops extras that serialize to something other than an object, or to an empty one', () => {
        const kept = sanitizeIndicatorTemplates([
            tpl('Date', { extras: new Date(0) }),
            tpl('ListJson', { extras: { toJSON: () => [1, 2] } }),
            tpl('Nothing', { extras: { toJSON: () => undefined } }),
            tpl('Empty', { extras: {} }),
            tpl('Undefined', { extras: { panel: undefined } }),
        ])!;
        expect(kept.map((t) => t.name)).toEqual(['Date', 'ListJson', 'Nothing', 'Empty', 'Undefined']);
        for (const t of kept) expect('extras' in t).toBe(false);
    });

    it('a template without extras decodes exactly as before', () => {
        const kept = sanitizeIndicatorTemplates([tpl('Plain', { timeframe: '5' })])!;
        expect(kept).toEqual([{ name: 'Plain', indicators: ledger, timeframe: '5', createdAt: 1, updatedAt: 2 }]);
    });
});
