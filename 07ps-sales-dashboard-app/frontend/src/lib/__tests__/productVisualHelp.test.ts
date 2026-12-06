import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { VISUAL_HELP, vh, type VisualHelpId } from '../visualHelp';
import { BCG_DEFINITION, movementConfig, movementRule } from '../materialsAnalogy/shared';

const PRODUCT_DIR = path.resolve('src/app/(departments)/product');
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const productIds = Object.keys(VISUAL_HELP).filter((id) => id.startsWith('product.')) as VisualHelpId[];

/** Interactive Product visuals (click / hover / drill / export): each needs an "i". */
const INTERACTIVE: VisualHelpId[] = [
  'product.bcgMatrix.matrix', 'product.bcgMatrix.movement', 'product.bcgMatrix.productDetail',
  'product.stockVelocity.movers', 'product.stockVelocity.overstock', 'product.stockVelocity.frequency', 'product.stockVelocity.stockOutRisk',
  'product.stockVelocity.aging',
  'product.pimContribution.hierarchy', 'product.pimContribution.brandProducts', 'product.pimContribution.brands',
  'product.productLifecycle.productDetail', 'product.bcgMatrix.skuTrend',
];

/** Asked for longer help (2026-11-16): SKU Trend explains each status (one formula line each) and its stock source (a note). */
const LONG_HELP: VisualHelpId[] = ['product.bcgMatrix.skuTrend'];

describe('Product pages "?" and "i"', () => {
  it('every Product visual on the pages has a help entry, and every Product entry is used', () => {
    const used = new Set<string>();
    for (const file of walk(PRODUCT_DIR).filter((f) => f.endsWith('page.tsx'))) {
      for (const m of readFileSync(file, 'utf8').matchAll(/\bvh\(['"](product\.[^'"]+)['"]\)/g)) used.add(m[1]);
    }
    expect([...used].sort()).toEqual([...productIds].sort());
  });

  it('the "?" follows the app-wide rule: shown only where a number needs explaining, one short line', () => {
    const WITH_HELP: VisualHelpId[] = [
      'product.bcgMatrix.matrix', 'product.bcgMatrix.movement', 'product.bcgMatrix.productDetail', 'product.stockVelocity.movers',
      'product.stockVelocity.overstock', 'product.stockVelocity.frequency', 'product.stockVelocity.stockOutRisk',
      'product.stockVelocity.aging', 'product.stockVelocity.isr', 'product.stockVelocity.kpiDoh', 'product.stockVelocity.kpiOverstock',
      'product.stockVelocity.kpiStockOut', 'product.stockVelocity.kpiFast', 'product.stockVelocity.kpiInStock', 'product.stockVelocity.kpiInventory',
      'product.pimContribution.asp', 'product.productLifecycle.pareto',
      'product.bcgMatrix.totalSkus', 'product.bcgMatrix.productStatus', 'product.bcgMatrix.statusTable', 'product.bcgMatrix.skuTrend',
      'product.productLifecycle.kpiMature', 'product.productLifecycle.kpiDiscontinued', 'product.productLifecycle.kpiFreshness',
    ];
    for (const id of productIds) {
      const hint = vh(id);
      if (WITH_HELP.includes(id)) {
        if (!LONG_HELP.includes(id)) expect(typeof hint.help?.formula, id).toBe('string');                 // one formula line
        expect(hint.help!.definition.length, id).toBeLessThanOrEqual(90);    // one short definition
      } else {
        expect(hint.help, `${id} is self-explanatory: no "?"`).toBeUndefined();
      }
    }
  });

  it('every interactive Product visual has its "i"', () => {
    for (const id of INTERACTIVE) expect((VISUAL_HELP[id] as { interactions?: readonly string[] }).interactions?.length ?? 0, id).toBeGreaterThan(0);
    expect((VISUAL_HELP['product.bcgMatrix.movement'] as { interactions?: readonly string[] }).interactions?.[0]).toMatch(/Click a slice/);
  });

  it('Product Movement is one line from the config values; the BCG help has no thresholds', () => {
    const t = movementConfig({ bcg: { movement_stable_band_pct: 10 }, lifecycle: { new_first_sale_within_days: 180 } });
    expect(movementRule(t)).toBe('Improved > +10% · Drop < −10% · Stable within ±10% · New = first sale ≤ 180 days or none in the prior period · Discontinued = no sale in 365 days');
    const text = JSON.stringify(VISUAL_HELP['product.bcgMatrix.matrix']);
    expect(text).not.toMatch(/3,500|25,000|35%|≥|Not classified/);
  });

  it('Stock Velocity: every KPI card has its "?", the KPI cards have no "i"', () => {
    for (const id of ['kpiDoh', 'kpiOverstock', 'kpiStockOut', 'kpiFast', 'kpiInStock', 'kpiInventory', 'isr'] as const) {
      const entry = VISUAL_HELP[`product.stockVelocity.${id}`] as { help: { formula?: string }; interactions?: readonly string[] };
      expect(entry.help.formula, id).toBeTruthy();
      expect(entry.interactions, id).toBeUndefined();
    }
    expect(VISUAL_HELP['product.stockVelocity.kpiDoh'].help.formula).toMatch(/Quantity On Hand ÷ average daily Quantity Sold/);
  });

  it('BCG class definitions are words only, no numbers (the thresholds stay on the server)', () => {
    expect(BCG_DEFINITION).toEqual({
      Stars: 'High volume · high margin',
      'Cash Cows': 'High volume · low margin',
      Strategic: 'Low volume · high margin',
      Dogs: 'Low volume · low margin',
    });
  });

  it('short text (2026-11-15): every Product "?" is one line + its formula, no notes paragraph', () => {
    for (const id of productIds) {
      const help = vh(id).help as { definition: string; notes?: string } | undefined;
      if (!help) continue;
      if (!LONG_HELP.includes(id)) expect(help.notes, id).toBeUndefined();
      expect(help.definition.length, id).toBeLessThanOrEqual(90);
    }
    expect(vh('product.bcgMatrix.matrix').help?.definition).toBe('BCG class of each Active + Non Active product by volume and margin (no sales = Dogs).');
  });

  it('SKU Trend: one line per status, the stock source, non-storable products and the archived rule', () => {
    const help = vh('product.bcgMatrix.skuTrend').help!;
    expect(help.formula).toHaveLength(3);
    expect(help.notes).toMatch(/on hand at each period end/);
    expect(help.notes).toMatch(/Only storable products have stock history: any other product counts as no stock/);
    expect(help.notes).toMatch(/archived today is Dormant only in periods with no sales and no stock/);
    expect(help.definition).toMatch(/^Bars = total SKUs; lines = SKUs per status/);
    expect((VISUAL_HELP['product.bcgMatrix.skuTrend'] as { interactions?: readonly string[] }).interactions?.join(' ')).toMatch(/Click a bar to list every SKU of that period, or a line point/);
  });

  it('no median text is left in the BCG help', () => {
    for (const id of ['product.bcgMatrix.matrix', 'product.bcgMatrix.productDetail'] as const) {
      expect(JSON.stringify(VISUAL_HELP[id]), id).not.toMatch(/median/i);
    }
  });
});

describe('Product Development Plan "?" and "i" (2026-12-01)', () => {
  const ids = Object.keys(VISUAL_HELP).filter((id) => id.startsWith('productDevelopment.')) as VisualHelpId[];
  it('the page "?", every card, the funnel, the launch calendar, cancelled by reason, the Status filter and field have a one or two line definition', () => {
    for (const id of ['page', 'total', 'inMarket', 'active', 'planned', 'onTrack', 'needAttention', 'cancelled', 'upcoming', 'funnel', 'launchCalendar', 'cancelledByReason', 'statusFilter', 'statusField']) {
      expect(ids, id).toContain(`productDevelopment.${id}`);
    }
    for (const id of ids) expect(vh(id).help!.definition.length, id).toBeLessThanOrEqual(200);
    expect(vh('productDevelopment.statusField').help!.definition).toMatch(/^Calculated from start date, target launch and stage\. Each stage gets an equal share of the time\. Behind schedule = At Risk\. Admin \/ Data editor can override\.$/);
  });
  it('every entry is used by the Product Development components', () => {
    const used = new Set<string>();
    const dir = path.join(__dirname, '..', '..', 'components', 'pdt');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.tsx'))) {
      for (const m of readFileSync(path.join(dir, f), 'utf8').matchAll(/['"](productDevelopment\.[A-Za-z]+)['"]/g)) used.add(m[1]);
    }
    expect([...used].sort()).toEqual([...ids].sort());
  });
});
