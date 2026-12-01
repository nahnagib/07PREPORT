'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { EmptyState, ErrorState, KpiTile, LoadingSkeleton, VisualInfoIcons, exportElementAsImage, type SemanticStatus } from '@07ps/ui';
import { useAuth } from '../../lib/AuthProvider';
import { BASE, ENTRY } from '../../lib/pdp/api';
import { usePdp } from '../../lib/pdp/hooks';
import { TRACKER, filterQuery, trackerDownload, type Dashboard as DashboardData, type Filters, type KpiKey, type Options, type Product, type StageCode, EMPTY_FILTERS } from '../../lib/pdt/api';
import { ExportButtons } from '../product/ProductUi';
import { FilterBar, fmtDay, fmtMonth, fmtStamp, useLookup } from './common';
import { DrillModal } from './DrillModal';
import { ProductDrawer } from './ProductDrawer';
import { StagePipeline, stageFromParam, stageToParam } from './StageSummary';
import { LaunchHeatmap, type HeatGrain, type HeatKind, type HeatSelection } from './LaunchHeatmap';
import { vh, type VisualHelpId } from '../../lib/visualHelp';
import s from './Pdt.module.css';

/** What the open details table shows. */
type Drill =
  | { kind: 'kpi'; key: KpiKey }
  | { kind: 'stage'; stage: StageCode }
  | { kind: 'family'; familyId: number | null; family: string; stage?: StageCode }
  | { kind: 'heat'; sel: HeatSelection };

const KPI_LABEL: Record<KpiKey, string> = {
  total: 'Total products',
  inMarket: 'Launched',
  active: 'In Progress',
  planned: 'Planned',
  onTrack: 'On Track',
  needAttention: 'Need attention',
  canceled: 'Canceled',
  upcomingLaunches: 'Launches in next 90 days',
  healthNotSet: 'Status not set',
  startDateNotSet: 'Start date not set',
  otherStatus: 'Other manual status',
};

/** The "i" of each card. */
const KPI_HELP: Partial<Record<KpiKey, VisualHelpId>> = {
  total: 'productDevelopment.total', inMarket: 'productDevelopment.inMarket', active: 'productDevelopment.active', planned: 'productDevelopment.planned',
  onTrack: 'productDevelopment.onTrack', needAttention: 'productDevelopment.needAttention', canceled: 'productDevelopment.canceled', upcomingLaunches: 'productDevelopment.upcoming',
};
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The ?stage= of the current URL (deep link to a stage). */
function stageInUrl(): StageCode | null {
  if (typeof window === 'undefined') return null;
  return stageFromParam(new URLSearchParams(window.location.search).get('stage'));
}


/**
 * Product → Product Development Plan (dashboard tab). Read with product_development_plan View.
 *   Row 1 (portfolio): Total = In market + Active (target within 12 months) + Planned (no date, > 12 months, date passed).
 *   Row 2 (status, not-launched products): On track, Need attention, Launches in next 90 days (+ "Health not set" note).
 *   Sections (full-width rows): development stage pipeline (chevrons), where we stand (family x stage table), launch
 *   roadmap (= the 90-day card) next to the open blockers & decisions, launches by year.
 * Every card, stage, count cell and year opens the details table (DrillModal) of its products; a row opens the product
 * drawer; a family name filters the page. Everything follows the filters (backend applies them; the drill-downs use the
 * same filtered set). A stage click also sets the Stage filter (?stage= in the URL).
 */
export function TrackerDashboard({ options, revision, refresh }: { options: Options; revision: number; refresh: () => void }) {
  const { token, canView } = useAuth();
  const lookup = useLookup(options);
  const [filters, setFilters] = useState<Filters>(() => {
    const st = stageInUrl();
    return st ? { ...EMPTY_FILTERS, stages: [st] } : EMPTY_FILTERS;
  });
  const [drill, setDrill] = useState<Drill | null>(() => {
    const st = stageInUrl();
    return st ? { kind: 'stage', stage: st } : null;
  });
  const [open, setOpen] = useState<{ code: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const query = filterQuery(filters);
  const dash = usePdp<DashboardData>(`${TRACKER}/dashboard${query}`, revision);
  const d = dash.data;

  // One selected stage = exactly one stage in the Stage filter; kept in the URL (?stage=development).
  const selected = filters.stages.length === 1 ? (filters.stages[0] as StageCode) : null;
  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      const p = stageToParam(selected);
      if (p) url.searchParams.set('stage', p);
      else url.searchParams.delete('stage');
      if (url.toString() !== window.location.href) window.history.replaceState(null, '', url.toString());
    } catch {
      /* the URL is a convenience only */
    }
  }, [selected]);

  const byCode = useMemo(() => new Map((d?.tracker ?? []).map((p) => [p.code, p])), [d]);
  const closeDrill = useCallback(() => setDrill(null), []);

  /** Clicking a stage filters the page on it and opens its products; clicking the selected stage again clears both. */
  const clickStage = (stage: StageCode) => {
    if (selected === stage) {
      setFilters((f) => ({ ...f, stages: [] }));
      setDrill(null);
      return;
    }
    setFilters((f) => ({ ...f, stages: [stage] }));
    setDrill({ kind: 'stage', stage });
  };

  const drillView = useMemo((): { title: string; subtitle?: string; products: Product[]; file: string } | null => {
    if (!d || !drill) return null;
    const all = d.tracker;
    switch (drill.kind) {
      case 'kpi': {
        const codes = d.kpiCodes[drill.key] ?? [];
        const label = drill.key === 'upcomingLaunches' ? `Launches in next ${d.settings.upcomingWindowDays} days` : KPI_LABEL[drill.key];
        return { title: label, subtitle: KPI_RULE(d.settings.upcomingWindowDays)[drill.key], products: codes.map((c) => byCode.get(c)).filter((p): p is Product => Boolean(p)), file: `product-development-${drill.key}` };
      }
      case 'stage':
        return { title: `${lookup.label('stage', drill.stage)} stage`, products: all.filter((p) => p.stage === drill.stage), file: `product-development-stage-${stageToParam(drill.stage)}` };
      case 'family': {
        const inFamily = all.filter((p) => p.familyId === drill.familyId && (!drill.stage || p.stage === drill.stage));
        return { title: drill.stage ? `${drill.family} · ${lookup.label('stage', drill.stage)}` : drill.family, products: inFamily, file: 'product-development-family' };
      }
      case 'heat': {
        const { sel } = drill;
        const period = sel.from === sel.to ? `${MONTH_NAMES[sel.from - 1]} ${sel.year}` : `Q${Math.ceil(sel.to / 3)} ${sel.year}`;
        const what = sel.kind === 'launched' ? 'Launched' : sel.kind === 'planned' ? 'Planned' : 'Launches';
        return {
          title: `${what} · ${period}`,
          subtitle: 'Launched on the actual launch date; planned (not launched, not canceled) on the target launch date.',
          products: sel.codes.map((c) => byCode.get(c)).filter((p): p is Product => Boolean(p)),
          file: `product-development-launches-${sel.year}-${sel.from}`,
        };
      }
      default:
        return null;
    }
  }, [d, drill, byCode, lookup]);

  /** A family name filters the page to that family (again = all families). */
  const focusFamily = (id: number | null) =>
    id !== null && setFilters((f) => ({ ...f, familyIds: f.familyIds.length === 1 && f.familyIds[0] === String(id) ? [] : [String(id)] }));

  const kpiActive = (key: KpiKey) => drill?.kind === 'kpi' && drill.key === key;
  const kpi = (key: KpiKey, value: number, status: SemanticStatus, footnote?: string) => (
    <div className={s.kpiWrap} key={key}>
    {KPI_HELP[key] && <span className={s.kpiInfo}><VisualInfoIcons title={KPI_LABEL[key]} {...vh(KPI_HELP[key]!)} size={12} /></span>}
    <button
      key={key}
      type="button"
      className={`${s.kpiBtn}${key === 'inMarket' ? ` ${s.launchedKpi}` : ''}${kpiActive(key) ? ` ${s.kpiBtnActive}` : ''}`}
      aria-pressed={kpiActive(key)}
      onClick={() => setDrill(kpiActive(key) ? null : { kind: 'kpi', key })}
      data-testid={`pdt-kpi-${key}`}
    >
      <KpiTile label={key === 'upcomingLaunches' && d ? `Launches in next ${d.settings.upcomingWindowDays} days` : KPI_LABEL[key]} value={String(value)} status={status} footnote={footnote} />
    </button>
    </div>
  );
  const note = (key: KpiKey, label: string, n: number) => (n > 0 ? (
    <button key={key} type="button" className={`${s.noteBtn}${kpiActive(key) ? ` ${s.noteBtnActive}` : ''}`} onClick={() => setDrill({ kind: 'kpi', key })} data-testid={`pdt-note-${key}`}>
      {label}: <b>{n}</b>
    </button>
  ) : null);
  const [heatKind, setHeatKind] = useState<HeatKind>('all');
  const [heatGrain, setHeatGrain] = useState<HeatGrain>('month');
  const heatRef = useRef<HTMLDivElement>(null);
  const names = useMemo(() => new Map((d?.tracker ?? []).map((p) => [p.code, p.name])), [d]);

  const roadmapCount = d ? d.roadmap.months.reduce((n, m) => n + m.products.length, 0) : 0;

  return (
    <div className={s.stack} data-testid="pdt-dashboard">
      <div className={s.headHelp} data-testid="pdt-page-help">
        <VisualInfoIcons title="Product Development Plan: how to use this page" {...vh('productDevelopment.page')} />
        <span>How to use this page</span>
      </div>
      <FilterBar filters={filters} onChange={setFilters} lookup={lookup} options={options} infoText={d ? `Last Excel import: ${d.lastImport ? fmtStamp(d.lastImport) : 'never'}` : undefined} />

      {notice && <div className={s.badge} role="status" style={{ padding: '8px 10px', fontSize: 13, width: 'fit-content' }}>{notice}</div>}
      {dash.error && <ErrorState message={dash.error} onRetry={dash.retry} />}
      {!d && !dash.error && <LoadingSkeleton variant="kpi" />}

      {d && d.totalProducts === 0 && (
        <EmptyState message="No products yet. Upload the Product Development Excel file (or add products) under Data entry & follow-up." />
      )}
      {d && d.totalProducts === 0 && canView(ENTRY) && (
        <div><Link className={s.linkBtn} href={`${BASE}/entry?tab=import`}>Go to Excel import →</Link></div>
      )}

      {d && d.totalProducts > 0 && (
        <>
          <div className={s.kpiBlock} data-testid="pdt-kpis">
            <div className={s.kpiHead}>
              <span className={s.kpiHint}>Click a card for its products</span>
              <ExportButtons label="dashboard" xlsxText="Export dashboard" onXlsx={() => trackerDownload(`/dashboard/export${query}`, token, 'product-development-dashboard.xlsx')} />
            </div>
            <div className={s.kpiRow} data-testid="pdt-kpi-portfolio">
              {kpi('total', d.kpis.total, 'neutral', d.kpis.canceled ? `incl. ${d.kpis.canceled} canceled` : undefined)}
              {kpi('inMarket', d.kpis.inMarket, 'success', 'Already In Market')}
              {kpi('active', d.kpis.active, 'neutral', 'To be launched within 12 months')}
              {kpi('planned', d.kpis.planned, 'neutral', `No date ${d.kpis.plannedNoDate} · >12 months ${d.kpis.plannedBeyond} · Date passed ${d.kpis.plannedPassed}`)}
            </div>
            <div className={s.kpiRow4} data-testid="pdt-kpi-status">
              {kpi('onTrack', d.kpis.onTrack, 'success', 'Not launched')}
              {kpi('needAttention', d.kpis.needAttention, d.kpis.needAttention > 0 ? 'watch' : 'neutral',
                `At risk ${d.kpis.atRisk} · Blocked ${d.kpis.blocked}${d.kpis.needAttention - d.kpis.atRisk - d.kpis.blocked > 0 ? ` · Other ${d.kpis.needAttention - d.kpis.atRisk - d.kpis.blocked}` : ''}`)}
              {kpi('canceled', d.kpis.canceled, 'neutral', 'Set by hand')}
              {kpi('upcomingLaunches', d.kpis.upcomingLaunches, 'neutral', 'Same as the roadmap')}
            </div>
            <div className={s.notes} data-testid="pdt-notes">
              {note('healthNotSet', 'Status not set', d.kpis.healthNotSet)}
              {note('startDateNotSet', 'Start date not set', d.kpis.startDateNotSet)}
              {note('otherStatus', 'Other manual status', d.kpis.otherStatus)}
            </div>
          </div>

          <section className={s.card} data-testid="pdt-pipeline-card">
            <div className={s.cardHeadTight}>
              <h2 className={s.cardTitle}>Development Stage <VisualInfoIcons title="Development Stage" {...vh('productDevelopment.funnel')} size={12} /></h2>
              <span className={s.hint}>Hover a stage for its products · click to open them</span>
            </div>
            <StagePipeline tiles={d.stageSummary.stages} totals={d.stageSummary.totals} selected={selected} onSelect={clickStage} />
          </section>

          <section className={s.card} data-testid="pdt-matrix">
            <div className={s.cardHead}>
              <div>
                <h2 className={s.cardTitle}>Where we stand</h2>
                <p className={s.cardSub}>Products by family and stage. Click a number to see its products; click a family to see only that family.</p>
              </div>
              <span className={s.badge}>{d.matrix.total} products</span>
            </div>
            <div className={s.tableWrap} style={{ margin: 0 }}>
              <table className={s.matrix}>
                <thead>
                  <tr>
                    <th scope="col">Family</th>
                    {lookup.stages.map((st) => <th key={st.code} scope="col">{st.label}</th>)}
                    <th scope="col">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {d.matrix.rows.map((r) => {
                    const famActive = filters.familyIds.length === 1 && filters.familyIds[0] === String(r.familyId);
                    return (
                      <tr key={r.familyId ?? 'none'}>
                        <td>
                          <button type="button" className={s.familyBtn} onClick={() => focusFamily(r.familyId)} aria-pressed={famActive} title={lookup.families.find((f) => f.value_id === r.familyId)?.description ?? undefined}>
                            <span className={s.dot} style={{ background: lookup.familyColor(r.familyId) }} />
                            {r.family}
                          </button>
                        </td>
                        {lookup.stages.map((st) => {
                          const n = r.counts[st.code as StageCode] ?? 0;
                          const active = drill?.kind === 'family' && drill.familyId === r.familyId && drill.stage === st.code;
                          return (
                            <td key={st.code}>
                              {n === 0 ? (
                                <span className={`${s.cell} ${s.cellZero}`}>·</span>
                              ) : (
                                <button
                                  type="button"
                                  className={`${s.cell}${active ? ` ${s.cellActive}` : ''}`}
                                  style={{ background: `color-mix(in srgb, ${st.color} ${Math.min(14 + n * 6, 46)}%, transparent)` }}
                                  onClick={() => setDrill({ kind: 'family', familyId: r.familyId, family: r.family, stage: st.code as StageCode })}
                                  aria-label={`${r.family}, ${st.label}: ${n}`}
                                >
                                  {n}
                                </button>
                              )}
                            </td>
                          );
                        })}
                        <td><b>{r.total}</b></td>
                      </tr>
                    );
                  })}
                  <tr className={s.totalRow}>
                    <td>Total</td>
                    {lookup.stages.map((st) => <td key={st.code}>{d.matrix.totals[st.code as StageCode] ?? 0}</td>)}
                    <td>{d.matrix.total}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <div className={s.twoCol}>
            <section className={s.card} data-testid="pdt-roadmap">
              <div className={s.cardHead}>
                <div>
                  <h2 className={s.cardTitle}>Launch roadmap</h2>
                  <p className={s.cardSub}>Upcoming target launches · grouped by month</p>
                </div>
                <button type="button" className={`${s.badge} ${s.badgeBtn}`} onClick={() => setDrill({ kind: 'kpi', key: 'upcomingLaunches' })} data-testid="pdt-roadmap-all">
                  NEXT {d.settings.upcomingWindowDays} DAYS · {roadmapCount}
                </button>
              </div>
              <div className={s.roadmap}>
                {d.roadmap.months.map((m) => (
                  <div key={m.month} className={s.month}>
                    <div className={s.monthName}>{fmtMonth(m.month)}</div>
                    {m.products.length === 0 && <span className={s.muted}>No launch</span>}
                    {m.products.map((p) => (
                      <button key={p.code} type="button" className={s.launch} onClick={() => setOpen({ code: p.code })}>
                        <b>{p.name}</b>
                        <span>{fmtDay(p.targetLaunch)}</span>
                        <span className={s.launchHealth}>{!p.health || p.health === 'NOT_SET' ? 'Status not set' : lookup.label('status', p.health)}</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
              <p className={s.footnote}>
                Target launch {fmtDay(d.today)} – {fmtDay(d.roadmap.windowEnd)}. {d.roadmap.outsideWindow} other product(s) have target dates outside this window. Readiness is manually estimated.
              </p>
            </section>

            <section className={s.card} data-testid="pdt-blockers">
              <div className={s.cardHead}>
                <div>
                  <h2 className={s.cardTitle}>Blockers &amp; decisions</h2>
                  <p className={s.cardSub}>Actions that need attention to keep delivery moving.</p>
                </div>
                <span className={`${s.badge} ${s.badgeWarn}`}>{d.blockers.length} open</span>
              </div>
              <div className={s.items}>
                {d.blockers.length === 0 && (
                  <div className={s.item}>
                    <span className={s.muted}>Nothing open. Blockers and decisions come from the Excel file&apos;s &quot;Blockers &amp; decisions&quot; sheet or the product drawer.</span>
                  </div>
                )}
                {d.blockers.map((b) => (
                  <div key={b.blockerId} className={`${s.item} ${s.itemLink}${b.overdue ? ` ${s.itemOverdue}` : ''}`} role="button" tabIndex={0} onClick={() => b.productCode && setOpen({ code: b.productCode })} onKeyDown={(e) => e.key === 'Enter' && b.productCode && setOpen({ code: b.productCode })}>
                    <span className={`${s.itemIcon}${b.overdue ? ` ${s.itemIconOverdue}` : ''}`} aria-hidden>!</span>
                    <div>
                      <div className={s.itemTitle}>{b.title}</div>
                      <div className={s.itemMeta}>
                        {b.productName} · {b.ownerName ?? 'No owner'} · Due {fmtDay(b.dueDate)}{b.overdue ? ' · Overdue' : ''}
                      </div>
                      <div className={s.itemAction}>{b.requiredAction}</div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <section className={s.card} data-testid="pdt-heatmap-card" ref={heatRef}>
            <div className={s.cardHead}>
              <div>
                <h2 className={s.cardTitle}>Launch heatmap <VisualInfoIcons title="Launch heatmap" {...vh('productDevelopment.heatmap')} size={12} /></h2>
                <p className={s.cardSub}>When launches happen and whether planned ones are late. Hover a cell for its products, click to open them.</p>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <span className={s.toggle} role="group" aria-label="Launches shown">
                  {(['all', 'launched', 'planned'] as const).map((k) => (
                    <button key={k} type="button" aria-pressed={heatKind === k} onClick={() => setHeatKind(k)}>{k === 'all' ? 'All' : k === 'launched' ? 'Launched' : 'Planned'}</button>
                  ))}
                </span>
                <span className={s.toggle} role="group" aria-label="Columns">
                  {(['month', 'quarter'] as const).map((g) => (
                    <button key={g} type="button" aria-pressed={heatGrain === g} onClick={() => setHeatGrain(g)}>{g === 'month' ? 'Month' : 'Quarter'}</button>
                  ))}
                </span>
                <button type="button" className={s.linkBtn} onClick={() => heatRef.current && void exportElementAsImage(heatRef.current, 'product-development-launch-heatmap')}>Export image</button>
              </div>
            </div>
            <LaunchHeatmap years={d.heatmap.years} today={d.today} names={names} kind={heatKind} grain={heatGrain} onPick={(sel) => setDrill({ kind: 'heat', sel })} />
            <div className={s.legendRow}>
              {heatKind !== 'planned' && <span><i className={s.legendSwatch} style={{ background: 'color-mix(in srgb, var(--ps-color-success) 60%, transparent)' }} />Launched (actual date)</span>}
              {heatKind !== 'launched' && <span><i className={s.legendSwatch} style={{ background: 'repeating-linear-gradient(45deg, color-mix(in srgb, var(--ps-color-accent) 60%, transparent) 0 4px, transparent 4px 6px)' }} />Planned (target date)</span>}
              {heatKind !== 'launched' && <span><i className={s.legendSwatch} style={{ background: 'var(--ps-color-alert)', width: 8 }} />Planned, target passed</span>}
              <span><i className={s.legendSwatch} style={{ border: '2px solid var(--ps-color-text)' }} />This month</span>
            </div>
          </section>
        </>
      )}

      {d && drillView && (
        <DrillModal
          key={JSON.stringify(drill)}
          title={drillView.title}
          subtitle={drillView.subtitle}
          products={drillView.products}
          lookup={lookup}
          today={d.today}
          fileName={drillView.file}
          onClose={closeDrill}
          onOpenProduct={(code) => setOpen({ code })}
          paused={open !== null}
        />
      )}

      {open && (
        <ProductDrawer
          key={open.code}
          code={open.code}
          options={options}
          lookup={lookup}
          onClose={() => setOpen(null)}
          onChanged={refresh}
          onDeleted={setNotice}
        />
      )}
    </div>
  );
}


/** One line under the drill-down title: the card's rule. */
const KPI_RULE = (days: number): Record<KpiKey, string> => ({
  total: 'Every product, every stage. Total = In market + Active + Planned + Canceled.',
  inMarket: 'Stage = Launched.',
  active: 'Not launched, target launch from today to today + 12 months.',
  planned: 'Not launched: no target date, target more than 12 months away, or target date already passed.',
  onTrack: 'Not launched, status = On Track (automatic: at or past the stage expected today, target not passed).',
  needAttention: 'Not launched, status = At Risk or Blocked (or an added status that counts in Need attention).',
  canceled: 'Status = Canceled (set by hand). Left out of In Progress, Planned and the launches.',
  startDateNotSet: 'Not launched, not canceled, no start date (its status cannot be calculated).',
  otherStatus: 'Not launched, with a status added by an admin that does not count in Need attention.',
  upcomingLaunches: `Not launched, target launch from today to today + ${days} days (the launch roadmap).`,
  healthNotSet: 'Not launched, not canceled: no start date or no target launch, so no automatic status.',
});
