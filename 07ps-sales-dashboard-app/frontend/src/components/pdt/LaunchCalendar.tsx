'use client';
import React, { useMemo, useState } from 'react';
import type { HeatmapCell } from '../../lib/pdt/api';
import s from './Pdt.module.css';

/**
 * The launch calendar (2026-12-01 as the "launch heatmap", replacing "Launches by year"; renamed 2026-12-06): rows = years,
 * columns = months (or quarters), cell
 * colour = number of launches (one hue per kind, light -> dark: green = launched on the actual date, accent blue =
 * planned on the target date). "All" splits each cell: launched solid on the left, planned hatched on the right. A red
 * corner marks planned launches whose target date has passed; the current month is outlined. Row and column totals; hover
 * = the count and the products, click = the product list of that cell.
 */
export type HeatKind = 'all' | 'launched' | 'planned';
export type HeatGrain = 'month' | 'quarter';
export interface HeatSelection { year: number; from: number; to: number; kind: HeatKind; codes: string[] }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Shade of a count against the busiest cell (5 steps, never the full ink so the count stays readable). */
const shade = (n: number, max: number) => (n <= 0 || max <= 0 ? 0 : 18 + Math.round((Math.min(n, max) / max) * 4) * 12);

export function LaunchCalendar({ years, today, names, onPick, kind, grain }: {
  years: { year: number; cells: HeatmapCell[] }[];
  today: string;
  names: Map<string, string>;
  onPick: (sel: HeatSelection) => void;
  kind: HeatKind;
  grain: HeatGrain;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const cols = grain === 'month'
    ? MONTHS.map((label, i) => ({ label, from: i + 1, to: i + 1 }))
    : [1, 2, 3, 4].map((q) => ({ label: `Q${q}`, from: (q - 1) * 3 + 1, to: q * 3 }));
  const curYear = Number(today.slice(0, 4));
  const curMonth = Number(today.slice(5, 7));

  const grid = useMemo(() => years.map((y) => ({
    year: y.year,
    cells: cols.map((c) => {
      const inCol = y.cells.filter((x) => x.month >= c.from && x.month <= c.to);
      const launched = inCol.flatMap((x) => x.launched);
      const planned = inCol.flatMap((x) => x.planned);
      const overdue = inCol.flatMap((x) => x.overdue);
      return { ...c, launched, planned, overdue };
    }),
  })), [years, grain]); // eslint-disable-line react-hooks/exhaustive-deps

  const count = (c: { launched: string[]; planned: string[] }) =>
    kind === 'launched' ? c.launched.length : kind === 'planned' ? c.planned.length : c.launched.length + c.planned.length;
  const maxL = Math.max(0, ...grid.flatMap((r) => r.cells.map((c) => c.launched.length)));
  const maxP = Math.max(0, ...grid.flatMap((r) => r.cells.map((c) => c.planned.length)));
  const colTotals = cols.map((_, i) => grid.reduce((n, r) => n + count(r.cells[i]), 0));
  const total = colTotals.reduce((a, b) => a + b, 0);

  const tip = (year: number, c: (typeof grid)[number]['cells'][number]) => {
    const list = (codes: string[]) => codes.slice(0, 8).map((x) => names.get(x) ?? x).join(', ') + (codes.length > 8 ? ` +${codes.length - 8} more` : '');
    const parts = [`${c.label} ${year}`];
    if (kind !== 'planned') parts.push(`Launched ${c.launched.length}${c.launched.length ? `: ${list(c.launched)}` : ''}`);
    if (kind !== 'launched') parts.push(`Planned ${c.planned.length}${c.planned.length ? `: ${list(c.planned)}` : ''}${c.overdue.length ? ` (${c.overdue.length} overdue)` : ''}`);
    return parts.join('\n');
  };

  return (
    <div className={s.tableWrap} style={{ margin: 0 }}>
      <table className={s.heatmap} data-testid="pdt-calendar" aria-label="Launches by year and month">
        <thead>
          <tr><th scope="col">Year</th>{cols.map((c) => <th key={c.label} scope="col">{c.label}</th>)}<th scope="col">Total</th></tr>
        </thead>
        <tbody>
          {grid.map((r) => (
            <tr key={r.year}>
              <th scope="row">{r.year}</th>
              {r.cells.map((c) => {
                const n = count(c);
                const id = `${r.year}-${c.label}`;
                const current = r.year === curYear && curMonth >= c.from && curMonth <= c.to;
                const showOverdue = kind !== 'launched' && c.overdue.length > 0;
                const codes = kind === 'launched' ? c.launched : kind === 'planned' ? c.planned : [...c.launched, ...c.planned];
                const fillL = `color-mix(in srgb, var(--ps-color-success) ${shade(c.launched.length, maxL)}%, transparent)`;
                const fillP = `color-mix(in srgb, var(--ps-color-accent) ${shade(c.planned.length, maxP)}%, transparent)`;
                return (
                  <td key={c.label}>
                    {n === 0 ? (
                      <span className={`${s.heatCell} ${s.heatEmpty}${current ? ` ${s.heatNow}` : ''}`} title={`${c.label} ${r.year}: no launch`}>·</span>
                    ) : (
                      <button type="button" className={`${s.heatCell}${current ? ` ${s.heatNow}` : ''}${hover === id ? ` ${s.heatHover}` : ''}`}
                        title={tip(r.year, c)} aria-label={tip(r.year, c).replace(/\n/g, '. ')} data-testid={`heat-${id}`}
                        onMouseEnter={() => setHover(id)} onMouseLeave={() => setHover(null)}
                        onClick={() => onPick({ year: r.year, from: c.from, to: c.to, kind, codes })}
                        style={kind === 'launched' ? { background: fillL } : kind === 'planned' ? { background: fillP }
                          : { background: `linear-gradient(90deg, ${fillL} 0 50%, transparent 50%)` }}>
                        {kind === 'all' && c.planned.length > 0 && <span className={s.heatPlannedHalf} style={{ '--fill': fillP } as React.CSSProperties} aria-hidden />}
                        <span className={s.heatCount}>{n}</span>
                        {showOverdue && <span className={s.heatOverdue} aria-hidden />}
                      </button>
                    )}
                  </td>
                );
              })}
              <td className={s.heatTotal}>{r.cells.reduce((m, c) => m + count(c), 0) || <span className={s.muted}>·</span>}</td>
            </tr>
          ))}
          <tr className={s.totalRow}>
            <th scope="row">Total</th>
            {colTotals.map((n, i) => <td key={cols[i].label}>{n || <span className={s.muted}>·</span>}</td>)}
            <td data-testid="pdt-calendar-total">{total}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
