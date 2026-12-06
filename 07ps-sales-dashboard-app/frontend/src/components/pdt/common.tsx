'use client';
import React, { useMemo } from 'react';
import { DateInput, Select, VisualInfoIcons } from '@07ps/ui';
import { FilterBar as SharedFilterBar } from '../FilterBar';
import { usePdp } from '../../lib/pdp/hooks';
import { Pin } from 'lucide-react';
import { vh } from '../../lib/visualHelp';
import { EMPTY_FILTERS, NOT_SET, STATUS_CANCELLED, STATUS_LAUNCHED, STATUS_NOT_SET, TRACKER, countActiveFilters, type DropdownValue, type Filters, type HealthCode, type Options, type PriorityCode, type Product, type StageCode } from '../../lib/pdt/api';
import s from './Pdt.module.css';

/** The tracker's /options (lists, settings, owners, subfamilies, today). */
export function useTrackerOptions(revision = 0) {
  return usePdp<Options>(`${TRACKER}/options`, revision);
}

export interface Lookup {
  /** Active stages in order (the Launched stage last). */
  stages: DropdownValue[];
  /** Statuses (was Health). */
  health: DropdownValue[];
  priorities: DropdownValue[];
  families: DropdownValue[];
  brands: DropdownValue[];
  /** Cancellation reasons (2026-12-06), every one (a deactivated reason still names old products). */
  cancelReasons: DropdownValue[];
  /** The Launched stage's code. */
  launchStage: string;
  of: (list: DropdownValue['list_key'], code: string | null | undefined) => DropdownValue | undefined;
  label: (list: DropdownValue['list_key'], code: string | null | undefined) => string;
  familyColor: (familyId: number | null | undefined) => string;
}

export function useLookup(options: Options | null): Lookup {
  return useMemo(() => {
    const all = options?.dropdowns ?? [];
    const byList = (k: DropdownValue['list_key']) => all.filter((d) => d.list_key === k).sort((a, b) => a.sort_order - b.sort_order);
    const of = (list: DropdownValue['list_key'], code: string | null | undefined) => (code ? all.find((d) => d.list_key === list && d.code === code) : undefined);
    return {
      stages: byList('stage').filter((x) => x.is_active).sort((a, b) => Number(a.is_launch_stage ?? 0) - Number(b.is_launch_stage ?? 0) || a.sort_order - b.sort_order),
      health: byList('status').filter((x) => x.is_active),
      priorities: byList('priority'),
      families: byList('family'),
      brands: byList('brand').filter((x) => x.is_active),
      cancelReasons: byList('cancel_reason'),
      launchStage: options?.launchStage ?? all.find((d) => d.list_key === 'stage' && d.is_launch_stage)?.code ?? 'LAUNCHED',
      of,
      label: (list, code) => of(list, code)?.label ?? code ?? '',
      familyColor: (id) => all.find((d) => d.list_key === 'family' && d.value_id === id)?.color ?? '#8a94a6',
    };
  }, [options]);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM-DD' -> '28 Nov 2026' (the draft's format); empty for null. */
export function fmtDay(v: string | null | undefined): string {
  if (!v) return '';
  const [y, m, d] = v.slice(0, 10).split('-');
  return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
}

/** An ISO instant -> '18 Nov 2026 14:05' in the viewer's zone. */
export function fmtStamp(v: string | null | undefined): string {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const firstName = (name: string | null): string => (name ? (name.trim().split(/\s+/)[0] ?? name) : 'No owner');

export function Chip({ color, children, title }: { color: string; children: React.ReactNode; title?: string }) {
  return (
    <span className={s.chip} title={title} style={{ background: `color-mix(in srgb, ${color} 14%, transparent)`, color }}>
      {children}
    </span>
  );
}

/**
 * Status chip (was Health, 2026-12-01). "Status not set" (no start date / target launch) in a neutral dashed chip, "—"
 * for a launched product, and a pin when the status was set by hand (tooltip: who, when, why). A Cancelled chip's
 * tooltip names the cancellation reason and note (2026-12-06).
 */
export function HealthChip({ code, lookup, product }: { code: HealthCode | null; lookup: Lookup; product?: Pick<Product, 'statusOverride' | 'overrideBy' | 'overrideAt' | 'overrideReason' | 'cancelReason' | 'cancelNote'> }) {
  if (code === STATUS_LAUNCHED) return <span className={s.muted} title="Launched: no status">—</span>;
  if (!code || code === STATUS_NOT_SET) return <span className={s.chipUnset} title="Needs a start date and a target launch date">Status not set</span>;
  const v = lookup.of('status', code);
  const manual = product?.statusOverride ? manualNote(product) : null;
  const reason = code === STATUS_CANCELLED && product ? cancelText(product) : null;
  return (
    <span className={s.statusWrap}>
      <Chip color={v?.color ?? '#8a94a6'} title={reason ?? undefined}>{v?.label ?? code}</Chip>
      {manual && <span className={s.pin} title={manual} aria-label={manual} data-testid="status-manual"><Pin size={11} aria-hidden /></span>}
    </span>
  );
}

/** "Reason: Strategy change · Board decision in March" (a Cancelled product). */
export function cancelText(p: Pick<Product, 'cancelReason' | 'cancelNote'>): string {
  return [`Reason: ${p.cancelReason ?? 'not recorded'}`, p.cancelNote].filter(Boolean).join(' · ');
}

/** "Set by hand by Omar Ali on 01 Dec 2026 14:05 · Waiting for raw material". */
export function manualNote(p: Pick<Product, 'overrideBy' | 'overrideAt' | 'overrideReason'>): string {
  return [`Set by hand${p.overrideBy ? ` by ${p.overrideBy}` : ''}${p.overrideAt ? ` on ${fmtStamp(p.overrideAt)}` : ''}`, p.overrideReason].filter(Boolean).join(' · ');
}

/** Stage chips use the accent like the draft (the column colour is for the kanban only). */
export function StageChip({ code, lookup }: { code: StageCode; lookup: Lookup }) {
  return <Chip color="var(--ps-color-accent)">{lookup.label('stage', code)}</Chip>;
}

export function PriorityText({ code, lookup }: { code: PriorityCode | null; lookup: Lookup }) {
  if (!code) return <span className={s.prioOther}>—</span>;
  return <span className={code === 'HIGH' ? s.prioHigh : s.prioOther}>{code === 'HIGH' ? '↑' : '–'} {lookup.label('priority', code)}</span>;
}

export function Readiness({ pct }: { pct: number | null }) {
  if (pct === null) return <span className={s.muted}>—</span>;
  return (
    <span className={s.bar} aria-label={`Readiness ${pct}%`}>
      <span className={s.barTrack}>
        <span className={s.barFill} style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
      </span>
      {pct}%
    </span>
  );
}

export const countActive = countActiveFilters;

const withNotSet = (opts: { value: string; label: string }[], label = 'Not set') => [...opts, { value: NOT_SET, label }];

/** Same width as every field of the shared filter bar. */
const fieldBox: React.CSSProperties = { width: 152, flexShrink: 0 };
const searchLabel: React.CSSProperties = { display: 'block', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--ps-color-muted-text)', marginBottom: 4 };

/**
 * The page's filters in the app's shared filter bar (components/FilterBar: "Filters" header with the active-filter badge,
 * Hide / Show filters, Reset filters, the info line on the right): Search, Family, Brand, Subfamily, Status, Stage,
 * Owner, Priority, Target launch range. Every section of the page follows them.
 */
export function FilterBar({ filters, onChange, lookup, options, infoText }: { filters: Filters; onChange: (f: Filters) => void; lookup: Lookup; options: Options; infoText?: string }) {
  const set = (patch: Partial<Filters>) => onChange({ ...filters, ...patch });
  const byCode = (list: DropdownValue[]) => list.map((d) => ({ value: d.code ?? String(d.value_id), label: d.label }));
  // Subfamilies of the chosen families (all when none is chosen).
  const subs = [...new Set(options.subfamilies.filter((x) => filters.familyIds.length === 0 || filters.familyIds.includes(String(x.familyId))).map((x) => x.subfamily))].sort();
  const active = countActiveFilters(filters);
  return (
    <div className={s.filterBar} data-testid="pdt-filters">
      <SharedFilterBar
        showDateRange={false}
        showCompanyDimension={false}
        showTransactionDimensions={false}
        showLastOrderInfo={false}
        onReset={() => onChange(EMPTY_FILTERS)}
        isPristine={active === 0}
        activeCount={active}
        infoText={infoText}
        extraFields={
          <>
            <div style={fieldBox}>
              <label style={searchLabel} htmlFor="pdt-search">Search</label>
              <input id="pdt-search" className={s.search} type="search" placeholder="Name or code" value={filters.search} onChange={(e) => set({ search: e.target.value })} />
            </div>
            <div style={fieldBox}>
              <Select
                label="Family"
                multiSelect
                options={lookup.families.map((f) => ({ value: String(f.value_id), label: f.label }))}
                value={filters.familyIds}
                onChange={(v) => set({ familyIds: v, subfamilies: filters.subfamilies.filter((x) => subs.includes(x)) })}
              />
            </div>
            <div style={fieldBox}>
              <Select label="Brand" multiSelect searchable options={(options.brands ?? []).map((b) => ({ value: b, label: b }))} value={filters.brands} onChange={(v) => set({ brands: v })} />
            </div>
            <div style={fieldBox}>
              <Select label="Subfamily" multiSelect searchable options={subs.map((x) => ({ value: x, label: x }))} value={filters.subfamilies} onChange={(v) => set({ subfamilies: v })} />
            </div>
            <div style={fieldBox} className={s.filterInfo}>
              <Select label="Status" multiSelect options={[...withNotSet(byCode(lookup.health)), { value: STATUS_LAUNCHED, label: 'Launched (no status)' }]} value={filters.health} onChange={(v) => set({ health: v })} />
              <span><VisualInfoIcons title="Status" {...vh('productDevelopment.statusFilter')} size={12} /></span>
            </div>
            <div style={fieldBox}>
              <Select label="Stage" multiSelect options={byCode(lookup.stages)} value={filters.stages} onChange={(v) => set({ stages: v })} />
            </div>
            <div style={fieldBox}>
              <Select label="Owner" multiSelect searchable options={withNotSet(options.owners.map((o) => ({ value: o, label: o })), 'No owner')} value={filters.owners} onChange={(v) => set({ owners: v })} />
            </div>
            <div style={fieldBox}>
              <Select label="Priority" multiSelect options={withNotSet(byCode(lookup.priorities))} value={filters.priorities} onChange={(v) => set({ priorities: v })} />
            </div>
            <div style={fieldBox}>
              <DateInput label="Target launch from" value={filters.launchFrom} max={filters.launchTo || undefined} onChange={(v) => set({ launchFrom: v })} />
            </div>
            <div style={fieldBox}>
              <DateInput label="Target launch to" value={filters.launchTo} min={filters.launchFrom || undefined} onChange={(v) => set({ launchTo: v })} />
            </div>
          </>
        }
      />
    </div>
  );
}

/** Field-level error line under an input. */
export function FieldError({ field, error }: { field: string; error: { field?: string; message: string } | null }) {
  if (!error || error.field !== field) return null;
  return (
    <div className={s.error} role="alert">
      {error.message}
    </div>
  );
}
