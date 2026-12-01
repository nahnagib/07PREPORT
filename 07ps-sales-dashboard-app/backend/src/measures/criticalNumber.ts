/**
 * Critical Number page metric definitions.
 *
 * Manual definition (07Ps_Phase1_Architecture_Standards.md Section 2.1.1 + Section 5.5 data
 * dictionary): "Critical Number: translates the annual target into a required daily value; tracks
 * working-day consumption, missing days/value, and forced closures." / "Critical Number (required
 * daily value to stay on annual pace)".
 *
 * Source tables (confirmed against the live throwaway/validation warehouse, same DB Tachometer
 * reads from -- not a second data source):
 *
 *   Metric                    | Source table(s)                        | How
 *   ---------------------------|------------------------------------------|---------------------------
 *   Daily Critical Number      | critical_number_history (Admin > Critical | base value active on each day
 *                               | Number), see criticalNumberHistory.ts,     | x the scope's share of that
 *                               | x v_sales_targets (sales_targets.xlsx)     | year's revenue target
 *   Daily/Monthly/Yearly       | v_sales_lines (value)                    | actual value for the day /
 *   Counter actuals            |                                            | MTD / YTD window
 *   Working Days / Weekly Rest | dim_date.IsWeeklyRestDay + calendar        | see computeWorkingDays below
 *   Official Holidays /        | official_holidays / forced_closures        | admin-owned tables (Admin
 *   Forced Closures            | (Admin Panel > Holidays & Closures)        | Panel > Official Holidays /
 *                               |                                            | Forced Closures) -- Company/
 *                               |                                            | Branch columns are text, not
 *                               |                                            | FKs, matched against the
 *                               |                                            | current scope in JS, see
 *                               |                                            | offDayMatchesScope below
 *   Missing Days/Value YTD     | derived                                    | per working day: actual vs
 *                               |                                            | Daily Critical Number
 *
 * Weekly-rest-day / working-day math is done with plain UTC date arithmetic (isFriday), not a
 * dim_date row lookup, because dim_date is only populated up to "today" (it's built incrementally
 * as data lands) while a Daily Critical Number needs the FULL calendar year's working-day count,
 * including months that haven't happened yet. official_holidays/forced_closures, by contrast,
 * genuinely carry future-dated rows (e.g. Aug/Nov holidays already scheduled), so those are read
 * straight from the DB. Confirmed against the live data: every dim_date row with
 * IsWeeklyRestDay=1 is a Friday, and Friday is the only weekday ever flagged that way --
 * isFriday() reproduces that exactly.
 *
 * Working Days YTD deliberately excludes Weekly Rest Days + Official Holidays (both apply
 * company/enterprise-wide) but NOT Forced Closures (forced_closures rows are single-branch
 * incidents -- a closure at one branch doesn't close the whole company, so it doesn't reduce the
 * enterprise-wide Working Days count; it's surfaced on its own card instead).
 *
 * official_holidays/forced_closures replaced fact_offdays as this page's off-day source in the
 * 2026-09 admin-panel revision pass -- see the "Official Holidays / Forced Closures access"
 * section below for why (fact_offdays is ETL-owned and gets overwritten on every pipeline run).
 */

import type { Pool } from 'mysql2/promise';
import { DateTime } from 'luxon';
import { getAppTimezone, utcSqlDateTimeToDate } from '../lib/timezone';
import { classifyVsTarget, variancePct, TargetStatus } from './classify';
import { fetchValueVolume } from './tachometer';
import { criticalNumberLookup, loadCriticalNumberHistory } from './criticalNumberHistory';
import {
  buildWhereClause,
  SCOPE_MONTH,
  dateOnlyUTC,
  mtdWindow,
  ytdWindow,
  type DateWindow,
  type Filters,
  PEOPLE_TARGETS,
} from './filters';

function toDateOnlyString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function isFriday(d: Date): boolean {
  return d.getUTCDay() === 5;
}

function addDaysUTC(d: Date, days: number): Date {
  return new Date(d.getTime() + days * 86_400_000);
}

function countCalendarDays(window: DateWindow): number {
  return Math.round((window.end.getTime() - window.start.getTime()) / 86_400_000) + 1;
}

function countWeeklyRestDays(window: DateWindow): number {
  let count = 0;
  for (let cur = window.start; cur.getTime() <= window.end.getTime(); cur = addDaysUTC(cur, 1)) {
    if (isFriday(cur)) count += 1;
  }
  return count;
}

function yearWindow(year: number): DateWindow {
  return { start: dateOnlyUTC(year, 1, 1), end: dateOnlyUTC(year, 12, 31) };
}

function monthWindowFull(year: number, month1to12: number): DateWindow {
  const start = dateOnlyUTC(year, month1to12, 1);
  const lastDay = new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
  return { start, end: dateOnlyUTC(year, month1to12, lastDay) };
}

/** Same-day-of-year window one calendar year earlier (used for the Working Days YTD vs LYTD comparison). */
function shiftYearBack(window: DateWindow): DateWindow {
  return {
    start: dateOnlyUTC(window.start.getUTCFullYear() - 1, window.start.getUTCMonth() + 1, window.start.getUTCDate()),
    end: dateOnlyUTC(window.end.getUTCFullYear() - 1, window.end.getUTCMonth() + 1, window.end.getUTCDate()),
  };
}

// ---------------------------------------------------------------------------
// Official Holidays / Forced Closures access
//
// Admin-managed (Admin Panel > Official Holidays / Forced Closures) -- these two tables replaced
// fact_offdays as this page's off-day source in the 2026-09 admin-panel revision pass.
// fact_offdays is ETL-owned (resynced from OffDays.xlsx every pipeline run), so an admin-added row
// there would be silently wiped on the next run; official_holidays/forced_closures are plain
// admin-owned reference tables (see data/warehouse/migrations/0020_holidays_closures_admin.sql)
// that the ETL never touches, so Admin Panel edits take effect immediately and stay put.
// ---------------------------------------------------------------------------

export type OffDayType = 'official' | 'unexpected';

interface OffDayRow {
  date: Date;
  company: string | null;
  branch: string | null;
  holidayName: string | null;
  reason: string | null;
}

/** official_holidays -> OffDayRow, one row per calendar-day occurrence within `window`. A
 * `recurring` row's stored `holiday_date` is just a reference year -- it's re-anchored to every
 * calendar year the window spans, matched by (month, day), so e.g. a recurring Jan 1 holiday
 * stored as 2026-01-01 also fires for a 2027 or 2028 window. */
async function fetchOfficialHolidayRows(pool: Pool, window: DateWindow): Promise<OffDayRow[]> {
  const sql = `
    SELECT holiday_name AS holidayName, holiday_date AS holidayDate, recurring, company
    FROM official_holidays
    WHERE is_active = 1
      AND (recurring = 1 OR holiday_date BETWEEN ? AND ?)
  `;
  const [rows] = await pool.query(sql, [toDateOnlyString(window.start), toDateOnlyString(window.end)]);
  const out: OffDayRow[] = [];
  for (const r of rows as any[]) {
    const stored = r.holidayDate as Date;
    const toRow = (occurrence: Date): OffDayRow => ({
      date: occurrence,
      company: r.company ?? null,
      branch: null,
      holidayName: r.holidayName ?? null,
      reason: null,
    });
    if (!r.recurring) {
      out.push(toRow(new Date(Date.UTC(stored.getFullYear(), stored.getMonth(), stored.getDate()))));
      continue;
    }
    const month = stored.getMonth();
    const day = stored.getDate();
    for (let year = window.start.getUTCFullYear(); year <= window.end.getUTCFullYear(); year += 1) {
      const occurrence = new Date(Date.UTC(year, month, day));
      if (occurrence.getTime() >= window.start.getTime() && occurrence.getTime() <= window.end.getTime()) {
        out.push(toRow(occurrence));
      }
    }
  }
  return out;
}

/** forced_closures -> OffDayRow, one row per calendar-day occurrence within `window`. A closure
 * can span multiple days (`duration_days`); each covered day is expanded into its own OffDayRow
 * (clipped to `window`) so per-day occurrence lists/counts work exactly as before. */
async function fetchForcedClosureRows(pool: Pool, window: DateWindow): Promise<OffDayRow[]> {
  // Fetch any closure whose [closure_date, closure_date + duration_days - 1] span could overlap
  // the window at all, then expand + clip in JS below.
  const sql = `
    SELECT branch_key AS branch, company, closure_date AS closureDate, duration_days AS durationDays, reason
    FROM forced_closures
    WHERE is_active = 1
      AND closure_date <= ?
      AND DATE_ADD(closure_date, INTERVAL duration_days - 1 DAY) >= ?
  `;
  const [rows] = await pool.query(sql, [toDateOnlyString(window.end), toDateOnlyString(window.start)]);
  const out: OffDayRow[] = [];
  for (const r of rows as any[]) {
    const start = r.closureDate as Date;
    const startUtc = new Date(Date.UTC(start.getFullYear(), start.getMonth(), start.getDate()));
    const duration = Math.max(1, Number(r.durationDays) || 1);
    for (let i = 0; i < duration; i += 1) {
      const occurrence = addDaysUTC(startUtc, i);
      if (occurrence.getTime() >= window.start.getTime() && occurrence.getTime() <= window.end.getTime()) {
        out.push({ date: occurrence, company: r.company ?? null, branch: r.branch, holidayName: null, reason: r.reason ?? null });
      }
    }
  }
  return out;
}

async function fetchOffDayRows(pool: Pool, type: OffDayType, window: DateWindow): Promise<OffDayRow[]> {
  return type === 'official' ? fetchOfficialHolidayRows(pool, window) : fetchForcedClosureRows(pool, window);
}

/**
 * Most recent calendar date the ETL has actually loaded: the business-timezone date of the latest
 * SUCCESSFUL sales run in etl_run_log (the date the legacy pipeline used to extend dim_date to), falling
 * back to the latest order date when no sales run is logged yet. Independent of any Company/Branch scope.
 * Used by the /critical-number/overview route to detect "today hasn't loaded yet" and fall back to the
 * last available day instead of showing today's (empty) figures. Returns null only for an empty warehouse.
 *
 * Not MAX(dim_date.Date): the conformed dim_date covers the calendar to the end of next year (due dates), so
 * its maximum says nothing about data freshness.
 */
export async function fetchLastAvailableDate(pool: Pool): Promise<Date | null> {
  const [runs] = await pool.query(
    `SELECT MAX(finished_at_utc) AS lastRun FROM etl_run_log
     WHERE status = 'success' AND (department = 'sales' OR (department IS NULL AND mode IN ('full', 'incremental')))`,
  );
  const lastRun = (runs as any[])[0]?.lastRun as Date | string | null | undefined;
  if (lastRun) {
    // the pool reads DATETIME as UTC (timezone 'Z'), so a Date here is already the UTC instant
    const utc = lastRun instanceof Date ? lastRun : utcSqlDateTimeToDate(String(lastRun));
    if (utc) {
      const local = DateTime.fromJSDate(utc).setZone(getAppTimezone());
      return new Date(Date.UTC(local.year, local.month - 1, local.day));
    }
  }
  const [rows] = await pool.query('SELECT MAX(OrderDate) AS lastDate FROM v_sales_orders');
  const d = (rows as any[])[0]?.lastDate as Date | null | undefined;
  if (!d) return null;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

async function fetchCompanyNamesByKey(pool: Pool): Promise<Map<number, string>> {
  const [rows] = await pool.query('SELECT CompanyKey AS companyKey, Company AS company FROM dim_company');
  const map = new Map<number, string>();
  for (const r of rows as any[]) map.set(Number(r.companyKey), String(r.company));
  return map;
}

/**
 * An official_holidays/forced_closures row applies to the current filter scope if:
 *  - its Company is null (official, country-wide holidays apply regardless of company filter), OR
 *    it matches one of the selected companyKeys (case-insensitive -- source data mixes "Majaal"
 *    and "TIKA" casing);
 *  - AND, if it has a Branch (forced closures always do), that branch is unfiltered or matches one
 *    of the selected salesTeamKeys.
 */
function offDayMatchesScope(row: OffDayRow, filters: Filters, companyNamesByKey: Map<number, string>): boolean {
  if (row.company && filters.companyKeys && filters.companyKeys.length > 0) {
    const allowedNames = filters.companyKeys.map((k) => companyNamesByKey.get(k)?.toLowerCase());
    if (!allowedNames.includes(row.company.toLowerCase())) return false;
  }
  if (row.branch && filters.salesTeamKeys && filters.salesTeamKeys.length > 0) {
    if (!filters.salesTeamKeys.includes(row.branch)) return false;
  }
  return true;
}

/** Working days = calendar days - weekly rest days - scope-matched official holidays. Forced
 * closures are NOT subtracted here -- see module docstring. */
async function computeWorkingDays(
  pool: Pool,
  window: DateWindow,
  filters: Filters,
  companyNamesByKey: Map<number, string>,
): Promise<number> {
  const totalDays = countCalendarDays(window);
  const restDays = countWeeklyRestDays(window);
  const officialRows = await fetchOffDayRows(pool, 'official', window);
  const officialCount = officialRows.filter(
    (r) => offDayMatchesScope(r, filters, companyNamesByKey) && !isFriday(r.date),
  ).length;
  return Math.max(0, totalDays - restDays - officialCount);
}

/** Every working day of `window` (not a Friday, not a scope-matched official holiday -- the same rule as
 * computeWorkingDays and fetchYtdPaceDays), in date order: the days a period's target is summed over. */
async function listWorkingDays(
  pool: Pool,
  window: DateWindow,
  filters: Filters,
  companyNamesByKey: Map<number, string>,
): Promise<Date[]> {
  const officialRows = await fetchOffDayRows(pool, 'official', window);
  const holidayKeys = new Set(
    officialRows.filter((r) => offDayMatchesScope(r, filters, companyNamesByKey)).map((r) => dateKeyOf(r.date)),
  );
  const days: Date[] = [];
  for (let cur = window.start; cur.getTime() <= window.end.getTime(); cur = addDaysUTC(cur, 1)) {
    if (!isFriday(cur) && !holidayKeys.has(dateKeyOf(cur))) days.push(cur);
  }
  return days;
}

/** A running sum of daily targets, kept as day count x value per distinct value: while the value never changed it
 * is exactly days x value -- the same figure, to the last digit, as before the Critical Number became dated. */
class TargetSum {
  private readonly counts = new Map<number, number>();

  add(value: number): void {
    this.counts.set(value, (this.counts.get(value) ?? 0) + 1);
  }

  get total(): number {
    let total = 0;
    for (const [value, count] of this.counts) total += count * value;
    return total;
  }
}

/** Sum of the Daily Critical Number over the given days, each day at its own value. */
function sumTarget(days: Date[], target: DailyTarget): number {
  const sum = new TargetSum();
  for (const d of days) sum.add(dailyTargetOn(target, d));
  return sum.total;
}

// ---------------------------------------------------------------------------
// Daily Critical Number
// ---------------------------------------------------------------------------

/**
 * The group-wide base value is not derived from v_sales_targets. Confirmed with the business owner (2026-09-14
 * revision pass): "560 is a critical number, it has no relation with the target." Previously this was computed as
 * Full-Year Target Revenue / working days in the year; that read as "wrong" because the two numbers were never meant
 * to be the same thing -- the Critical Number is a flat operational pace goal, the FY Target a separate planning figure.
 * The targets only split that base between scopes (below): their size never changes the group's number.
 *
 * Admin-editable since 2026-10-21: the base value is dated (critical_number_history, migration 0055; read through
 * criticalNumberHistory.ts's getCriticalNumber / criticalNumberLookup), so every day uses the value that was active on
 * it. A change never rewrites a past day, and the Monthly / Yearly targets are the SUM of each working day's own value,
 * not today's value x the number of days.
 *
 * Since 2026-11-09 every scope gets its own share of that base: its part of the year's revenue target in
 * Input/sales_targets.xlsx (computeTargetShare / computeDailyCriticalNumberSchedule below, docs/critical-number-split.md).
 */
// eslint-disable-next-line no-unused-vars -- parameter names of a function type (the base rule misreads them)
export type DailyTarget = number | ((date: Date) => number);

/** The (scaled) Daily Critical Number on one day. A plain number = the same value every day. */
export function dailyTargetOn(target: DailyTarget, date: Date): number {
  return typeof target === 'function' ? target(date) : target;
}

/** Where the share of a day's year came from (shown on the Critical Number page next to the Daily Critical Number):
 *   current   -- the targets of that year;
 *   fallback  -- that year has no targets (or they total 0): the latest earlier year that has them;
 *   missing   -- no year up to that one has targets: factor 1 (the base unchanged), logged;
 *   error     -- the v_sales_targets query failed: factor 1, logged loudly, the page stays up. */
export type TargetShareSource = 'current' | 'fallback' | 'missing' | 'error';

export interface TargetShare {
  /** 0-1: the scope's part of the year's revenue target (1 = the whole group, or the factor-1 cases above). */
  share: number;
  /** The year whose targets gave the share, null for missing / error. */
  shareYear: number | null;
  shareSource: TargetShareSource;
}

interface TargetTotals {
  scoped: number;
  total: number;
}

/** buildWhereClause returns a bare condition ('1=1' with no filters, never a leading WHERE / AND); this keeps the
 * CASE WHEN below valid SQL even if that ever changes. */
export function asSqlCondition(clause: string): string {
  const cond = clause.replace(/^\s*(WHERE|AND)\s+/i, '').trim();
  return cond === '' ? '1=1' : cond;
}

/** The scope's and the whole group's revenue target of every year in v_sales_targets (Input/sales_targets.xlsx), in
 * one query: the scoped sum uses the page's filters (buildWhereClause, so the salesperson admin overrides move a
 * person's target exactly as they move their actual sales), the denominator none. customerKeys are ignored: targets
 * have no customer. */
async function loadTargetTotalsByYear(pool: Pool, filters: Filters): Promise<Map<number, TargetTotals>> {
  const { clause, params } = buildWhereClause({ ...filters, customerKeys: undefined }, 't', false, { monthExpr: SCOPE_MONTH.yearMonth('t') });
  const [rows] = await pool.query(
    `SELECT t.Year AS year,
            SUM(CASE WHEN ${asSqlCondition(clause)} THEN t.Target_Revenue ELSE 0 END) AS scoped,
            SUM(t.Target_Revenue) AS total
     FROM v_sales_targets t
     WHERE ${PEOPLE_TARGETS('t')}
     GROUP BY t.Year`,
    params,
  );
  const totals = new Map<number, TargetTotals>();
  for (const r of rows as { year: number; scoped: number | string | null; total: number | string | null }[]) {
    totals.set(Number(r.year), { scoped: Number(r.scoped ?? 0), total: Number(r.total ?? 0) });
  }
  return totals;
}

/** The share of `year` from the per-year totals: that year, else the latest earlier year whose total is > 0. A scope
 * whose target is 0 (e.g. a person with no target) gets 0 -- correct, never 100%. */
function shareFromTotals(totals: Map<number, TargetTotals>, year: number): TargetShare {
  const usable = [...totals.entries()].filter(([y, t]) => y <= year && t.total > 0).sort((a, b) => b[0] - a[0]);
  if (usable.length === 0) return { share: 1, shareYear: null, shareSource: 'missing' };
  const [shareYear, t] = usable[0];
  return { share: t.scoped / t.total, shareYear, shareSource: shareYear === year ? 'current' : 'fallback' };
}

/** share(scope, year) = SUM(Target_Revenue in the scope, Year = year) / SUM(Target_Revenue, Year = year), from
 * Input/sales_targets.xlsx (v_sales_targets). The year has no targets -> the latest earlier year that has them
 * (shareSource 'fallback'); none at all -> 1 ('missing'). A failing query throws: callers decide how to degrade. Also
 * what Admin > Companies / Customer Groups show as "Share of FY target". */
export async function computeTargetShare(pool: Pool, filters: Filters, year: number): Promise<TargetShare> {
  return shareFromTotals(await loadTargetTotalsByYear(pool, filters), year);
}

/** The Daily Critical Number schedule: the value of any day, plus the share behind it. */
/* eslint-disable no-unused-vars -- parameter names of call / method signatures (the base rule misreads them) */
export interface CriticalNumberSchedule {
  (date: Date): number;
  /** The share used for `date`'s year (what the page shows next to the Daily Critical Number card). */
  shareFor(date: Date): TargetShare;
}
/* eslint-enable no-unused-vars */

/**
 * The Daily Critical Number of every day for the active filter selection:
 *
 *   Daily Critical Number(scope, D) = base(D) x share(scope, year of D)
 *
 * base(D) is the value active on D (criticalNumberHistory.ts, Admin > Critical Number); share is computeTargetShare's.
 * This is the single source computeDailyCounter/computeMonthlyCounter/computeYearlyCounter/computeMissingSummary/
 * computeMissingTrend all take their target from (see routes/criticalNumber.ts), so the scaled, dated figure flows
 * through to every Daily/Monthly/Yearly Counter, Missing Value/Days YTD and their variances -- not just the card.
 *
 * The targets of every year are read in one query when the schedule is built, and each year's share is resolved once
 * (memoised), so a YTD or full-year walk never queries per day. A failing query keeps the page up: logged loudly,
 * factor 1 (the base unchanged), shareSource 'error'.
 */
export async function computeDailyCriticalNumberSchedule(pool: Pool, filters: Filters): Promise<CriticalNumberSchedule> {
  const [history, totals] = await Promise.all([
    loadCriticalNumberHistory(pool),
    loadTargetTotalsByYear(pool, filters).catch((err) => {
      console.error(
        `[criticalNumber] v_sales_targets share query failed for filters=${JSON.stringify(filters)}; ` +
          'using factor 1 (the unscaled base) rather than failing the whole Critical Number page.',
        err,
      );
      return null;
    }),
  ]);
  const base = criticalNumberLookup(history);
  const byYear = new Map<number, TargetShare>();
  const shareForYear = (year: number): TargetShare => {
    let s = byYear.get(year);
    if (!s) {
      s = totals === null ? { share: 1, shareYear: null, shareSource: 'error' } : shareFromTotals(totals, year);
      if (s.shareSource === 'fallback') {
        console.warn(`[criticalNumber] sales_targets.xlsx has no targets for ${year}; using the ${s.shareYear} shares.`);
      } else if (s.shareSource === 'missing') {
        console.warn(`[criticalNumber] sales_targets.xlsx has no targets for ${year} or earlier; using factor 1.`);
      }
      byYear.set(year, s);
    }
    return s;
  };
  const schedule = ((date: Date) => base(date) * shareForYear(date.getUTCFullYear()).share) as CriticalNumberSchedule;
  schedule.shareFor = (date: Date) => shareForYear(date.getUTCFullYear());
  return schedule;
}

/** The scope's Daily Critical Number on `anchor` -- what the Daily Critical Number card shows. */
export async function computeDailyCriticalNumber(
  pool: Pool,
  anchor: Date,
  filters: Filters,
  // eslint-disable-next-line no-unused-vars -- kept for the callers' signature
  _companyNamesByKey: Map<number, string>,
): Promise<number> {
  return (await computeDailyCriticalNumberSchedule(pool, filters))(anchor);
}

// ---------------------------------------------------------------------------
// Counters
// ---------------------------------------------------------------------------

export interface DailyCounter {
  actual: number;
  target: number | null;
  status: TargetStatus;
  variancePct: number | null;
}

export async function computeDailyCounter(pool: Pool, anchor: Date, filters: Filters, dailyCriticalNumber: number): Promise<DailyCounter> {
  const vv = await fetchValueVolume(pool, { start: anchor, end: anchor }, filters);
  const target = dailyCriticalNumber > 0 ? dailyCriticalNumber : null;
  return {
    actual: vv.value,
    target,
    status: classifyVsTarget(vv.value, target),
    variancePct: variancePct(vv.value, target),
  };
}

export interface PeriodCounter {
  workingDaysElapsed: number;
  workingDaysTotal: number;
  achievementPct: number | null;
  status: TargetStatus;
  /** Cumulative actual value so far in the period (MTD/YTD), same figure the status/achievementPct
   * above are derived from -- exposed directly so the frontend can render the value gap without
   * re-deriving it from achievementPct (which loses precision once rounded for display). */
  actualValue: number;
  /** Sum of the Daily Critical Number over the elapsed working days, each day at the value active on it -- what the
   * pace-based target says should have been achieved by now. */
  expectedValue: number;
  /** actualValue - expectedValue: negative = behind pace, positive = ahead of pace. */
  gapValue: number;
  /** Sum of the Daily Critical Number over every working day of the month/year -- the FULL target (not just the
   * elapsed-to-date pace target above). Used by the frontend's donut chart to show
   * Achieved-vs-Remaining against the whole period, distinct from expectedValue/gapValue which
   * stay elapsed-based for the pace/status badge. */
  periodTarget: number;
}

async function computePeriodCounter(
  pool: Pool,
  elapsedWindow: DateWindow,
  fullWindow: DateWindow,
  filters: Filters,
  companyNamesByKey: Map<number, string>,
  dailyCriticalNumber: DailyTarget,
): Promise<PeriodCounter> {
  const [workingDaysElapsed, workingDaysTotal, elapsedDays, fullDays, actualVv] = await Promise.all([
    computeWorkingDays(pool, elapsedWindow, filters, companyNamesByKey),
    computeWorkingDays(pool, fullWindow, filters, companyNamesByKey),
    listWorkingDays(pool, elapsedWindow, filters, companyNamesByKey),
    listWorkingDays(pool, fullWindow, filters, companyNamesByKey),
    fetchValueVolume(pool, elapsedWindow, filters),
  ]);
  const expectedToDate = sumTarget(elapsedDays, dailyCriticalNumber);
  return {
    workingDaysElapsed,
    workingDaysTotal,
    achievementPct: expectedToDate > 0 ? actualVv.value / expectedToDate : null,
    status: classifyVsTarget(actualVv.value, expectedToDate > 0 ? expectedToDate : null),
    actualValue: actualVv.value,
    expectedValue: expectedToDate,
    gapValue: actualVv.value - expectedToDate,
    periodTarget: sumTarget(fullDays, dailyCriticalNumber),
  };
}

export async function computeMonthlyCounter(
  pool: Pool,
  anchor: Date,
  filters: Filters,
  companyNamesByKey: Map<number, string>,
  dailyCriticalNumber: DailyTarget,
): Promise<PeriodCounter> {
  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth() + 1;
  return computePeriodCounter(
    pool,
    mtdWindow(anchor),
    monthWindowFull(year, month),
    filters,
    companyNamesByKey,
    dailyCriticalNumber,
  );
}

export async function computeYearlyCounter(
  pool: Pool,
  anchor: Date,
  filters: Filters,
  companyNamesByKey: Map<number, string>,
  dailyCriticalNumber: DailyTarget,
): Promise<PeriodCounter> {
  const year = anchor.getUTCFullYear();
  return computePeriodCounter(pool, ytdWindow(anchor), yearWindow(year), filters, companyNamesByKey, dailyCriticalNumber);
}

// ---------------------------------------------------------------------------
// Working Days / Weekly Rest / Official Holidays / Forced Closures YTD cards
// ---------------------------------------------------------------------------

export interface WorkingDaysCard {
  value: number;
  lastYear: number;
  variancePct: number | null;
}

export async function computeWorkingDaysYtd(
  pool: Pool,
  anchor: Date,
  filters: Filters,
  companyNamesByKey: Map<number, string>,
): Promise<WorkingDaysCard> {
  const ytd = ytdWindow(anchor);
  const [value, lastYear] = await Promise.all([
    computeWorkingDays(pool, ytd, filters, companyNamesByKey),
    computeWorkingDays(pool, shiftYearBack(ytd), filters, companyNamesByKey),
  ]);
  return { value, lastYear, variancePct: variancePct(value, lastYear) };
}

export function weeklyRestDaysYtd(anchor: Date): number {
  return countWeeklyRestDays(ytdWindow(anchor));
}

export interface OffDayItem {
  date: string;
  company: string | null;
  branch: string | null;
  /** HR-maintained holiday name (e.g. "Eid al-Fitr") from Fact_OffDays.HolidayName -- null when HR
   * hasn't filled it in for that row yet, in which case the frontend falls back to a generic label. */
  holidayName: string | null;
}

export interface OfficialHolidaysCard {
  value: number;
  items: OffDayItem[];
}

export async function computeOfficialHolidaysYtd(
  pool: Pool,
  anchor: Date,
  filters: Filters,
  companyNamesByKey: Map<number, string>,
): Promise<OfficialHolidaysCard> {
  const rows = (await fetchOffDayRows(pool, 'official', ytdWindow(anchor))).filter((r) =>
    offDayMatchesScope(r, filters, companyNamesByKey),
  );
  return {
    value: rows.length,
    items: rows
      .map((r) => ({ date: toDateOnlyString(r.date), company: r.company, branch: r.branch, holidayName: r.holidayName }))
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/** One individual closure day within a branch's group -- the hover/tap detail the frontend shows
 * per row, since a branch can be closed on different dates for different reasons (e.g. a storm one
 * week, a road closure another). */
export interface ForcedClosureOccurrence {
  date: string;
  reason: string | null;
}

export interface ForcedClosureBranchSummary {
  branch: string;
  /** Human-readable branch/team name from dim_sales_team (e.g. "Factory Outlet") -- falls back to
   * the branch code itself if the code doesn't resolve (shouldn't happen for real data, but a
   * closure record referencing a retired/renamed team shouldn't disappear from the list). */
  branchName: string;
  company: string | null;
  days: number;
  /** Every individual closure day for this branch, most recent first -- the reason text moved here
   * (out of an always-visible line) since a branch repeating in the list once per distinct reason
   * read as noisy/repetitive; the frontend now shows one row per branch and surfaces this list in a
   * hover/tap tooltip instead. */
  occurrences: ForcedClosureOccurrence[];
}

export interface ForcedClosuresCard {
  value: number;
  branches: ForcedClosureBranchSummary[];
}

/** sales_team_key -> sales_team_name, for labeling Fact_OffDays' branch codes (Fact_OffDays.Branch
 * carries the raw dim_sales_team key, e.g. 'TK-BEN-BC-03', not a display name -- see this file's
 * header note on Fact_OffDays' Branch column). Same table/columns routes/filters.ts's /branches
 * endpoint already reads for the Branch filter dropdown. */
async function fetchBranchNamesByKey(pool: Pool): Promise<Map<string, string>> {
  // "key" is a reserved word in MySQL and can't be used bare as a column alias.
  const [rows] = await pool.query('SELECT SalesTeamKey AS branchKey, SalesTeam AS branchName FROM dim_sales_team');
  const map = new Map<string, string>();
  for (const r of rows as any[]) map.set(String(r.branchKey), String(r.branchName));
  return map;
}

export async function computeForcedClosuresYtd(
  pool: Pool,
  anchor: Date,
  filters: Filters,
  companyNamesByKey: Map<number, string>,
): Promise<ForcedClosuresCard> {
  const [rowsRaw, branchNamesByKey] = await Promise.all([
    fetchOffDayRows(pool, 'unexpected', ytdWindow(anchor)),
    fetchBranchNamesByKey(pool),
  ]);
  const rows = rowsRaw.filter((r) => offDayMatchesScope(r, filters, companyNamesByKey));
  // Grouped by branch alone (one row per branch, not per branch+reason) -- every individual
  // closure day (with its own date + reason) is collected into `occurrences` for that branch, so
  // the summary list doesn't repeat the same branch once per distinct reason.
  const byBranch = new Map<string, ForcedClosureBranchSummary & { occurrenceObjs: { date: Date; reason: string | null }[] }>();
  for (const r of rows) {
    const branch = r.branch ?? 'Unassigned';
    const existing = byBranch.get(branch);
    if (existing) {
      existing.days += 1;
      existing.occurrenceObjs.push({ date: r.date, reason: r.reason ?? null });
    } else {
      byBranch.set(branch, {
        branch,
        branchName: branchNamesByKey.get(branch) ?? branch,
        company: r.company,
        days: 1,
        occurrences: [],
        occurrenceObjs: [{ date: r.date, reason: r.reason ?? null }],
      });
    }
  }
  const branches = Array.from(byBranch.values())
    .sort((a, b) => b.days - a.days)
    .map(({ occurrenceObjs, ...summary }) => ({
      ...summary,
      occurrences: occurrenceObjs
        .sort((a, b) => b.date.getTime() - a.date.getTime())
        .map((o) => ({ date: toDateOnlyString(o.date), reason: o.reason })),
    }));
  return { value: rows.length, branches };
}

// ---------------------------------------------------------------------------
// Missing Days YTD / Missing Value YTD
// ---------------------------------------------------------------------------

/** DateKey (YYYYMMDD) -> actual value, for every day with at least one sale in the window. */
async function fetchDailyActuals(pool: Pool, window: DateWindow, filters: Filters): Promise<Map<number, number>> {
  const { clause, params } = buildWhereClause(filters, 'fsl', true, { monthExpr: SCOPE_MONTH.dateKey('fsl') });
  const sql = `
    SELECT fsl.DateKey AS dateKey, COALESCE(SUM(fsl.Value), 0) AS value
    FROM v_sales_lines fsl
    WHERE fsl.DateKey BETWEEN ? AND ?
      AND ${clause}
    GROUP BY fsl.DateKey
  `;
  const startKey = Number(toDateOnlyString(window.start).replace(/-/g, ''));
  const endKey = Number(toDateOnlyString(window.end).replace(/-/g, ''));
  const [rows] = await pool.query(sql, [startKey, endKey, ...params]);
  const map = new Map<number, number>();
  for (const r of rows as any[]) map.set(Number(r.dateKey), Number(r.value));
  return map;
}

function dateKeyOf(d: Date): number {
  return Number(toDateOnlyString(d).replace(/-/g, ''));
}

export interface MissingDaysCard {
  value: number;
  trendValues: number[];
  trendPct: number | null;
  /** Working Days YTD (cumWorkingDays as of the anchor date) -- the "expected days consumed"
   * figure this row's day-equivalent gap is measured against, replacing the old 'On pace' string
   * placeholder in the Performance Details table's Target column. */
  expectedValue: number;
}

export interface MissingValueCard {
  value: number;
  trendValues: number[];
  trendPct: number | null;
  /** Sum of the Daily Critical Number over the working days YTD (each day at its own value), as of the anchor date --
   * same pace-adjusted
   * "expected value as of today" methodology as PeriodCounter.expectedValue (see that field's
   * docstring), replacing the old 'On pace' string placeholder in the Performance Details table's
   * Target column. */
  expectedValue: number;
}

function trendPctFromHalves(series: number[]): number | null {
  if (series.length < 2) return null;
  const mid = Math.floor(series.length / 2);
  const first = series.slice(0, mid);
  const second = series.slice(mid);
  const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / (arr.length || 1);
  const firstAvg = avg(first);
  const secondAvg = avg(second);
  if (firstAvg === 0) return null;
  return (secondAvg - firstAvg) / firstAvg;
}

export interface MissingSummary {
  missingDays: MissingDaysCard;
  missingValue: MissingValueCard;
}

/** One calendar day of the YTD pace walk shared by computeMissingSummary and
 * computeMissingTrend: whether it counts as a working day (not a Friday, not a scope-matched
 * official holiday -- same rule as computeWorkingDays) and that day's own actual sales value. */
export interface PaceDay {
  date: Date;
  isWorkingDay: boolean;
  actual: number;
}

async function fetchYtdPaceDays(
  pool: Pool,
  anchor: Date,
  filters: Filters,
  companyNamesByKey: Map<number, string>,
): Promise<PaceDay[]> {
  const ytd = ytdWindow(anchor);
  const [dailyActuals, officialRows] = await Promise.all([
    fetchDailyActuals(pool, ytd, filters),
    fetchOffDayRows(pool, 'official', ytd),
  ]);
  const scopedHolidayDateKeys = new Set(
    officialRows.filter((r) => offDayMatchesScope(r, filters, companyNamesByKey)).map((r) => dateKeyOf(r.date)),
  );
  const days: PaceDay[] = [];
  for (let cur = ytd.start; cur.getTime() <= ytd.end.getTime(); cur = addDaysUTC(cur, 1)) {
    const key = dateKeyOf(cur);
    days.push({
      date: cur,
      isWorkingDay: !isFriday(cur) && !scopedHolidayDateKeys.has(key),
      actual: dailyActuals.get(key) ?? 0,
    });
  }
  return days;
}

/**
 * Net-aggregate gap against the flat Daily Critical Number (dashboard revision pass -- replaces an
 * earlier unnetted per-day-shortfall sum, which read as far worse than actual YTD performance
 * because it never let surplus days offset shortfall days):
 *
 *   Total Expected YTD = sum of the Daily Critical Number over the working days YTD (each day at the value active on
 *                        it -- Working Days YTD x Daily Critical Number while the value never changed)
 *   Missing Value YTD  = Total Expected YTD - Actual YTD Value
 *   Missing Days YTD   = Missing Value YTD / Daily Critical Number on the anchor date
 *
 * Signed, not floored at zero (2026-09 revision): a positive value means behind pace (shortfall),
 * a negative value means ahead of pace (surplus) -- previously both were clamped to
 * max(0, ...), which made overperformance invisible (always read "0 missing" instead of showing
 * the surplus). The frontend displays the sign flipped (Actual - Target, so ahead reads positive/
 * green) to match PeriodCounterCard's gapValue convention.
 *
 * Actual YTD Value is the full-window actual (every calendar day, matching the Yearly Counter's
 * own actualValue) -- pace is measured cumulatively, not day by day, so a big sales day fully
 * offsets a slow one instead of being invisible to this metric.
 *
 * Trend series are the running value of this same net formula evaluated as of each earlier
 * point (last 30 calendar days for Missing Days, each month-end for Missing Value) -- a
 * cumulative-so-far reading, not that single day/month's own isolated result.
 *
 * In-progress day (2026-09 round 2 fix): when `inProgressDate` is the anchor (i.e. the anchor is
 * the current business day), that day is walked for the headline figures -- unchanged, so they
 * still agree with the Yearly Counter's gapValue -- but left OUT of both trend series. A day still
 * being traded contributes its full Daily Critical Number to the expected side while only a
 * partial (often zero, before the first ETL load) actual, so plotting it made every sparkline end
 * in a spurious ~1-day plunge.
 */
export async function computeMissingSummary(
  pool: Pool,
  anchor: Date,
  filters: Filters,
  companyNamesByKey: Map<number, string>,
  dailyCriticalNumber: DailyTarget,
  inProgressDate: Date | null = null,
): Promise<MissingSummary> {
  const days = await fetchYtdPaceDays(pool, anchor, filters, companyNamesByKey);

  let cumWorkingDays = 0;
  const cumTarget = new TargetSum();
  let cumActual = 0;
  const dailyRunningMissingDays: number[] = [];
  const monthlyRunningMissingValue = new Map<string, number>(); // 'YYYY-MM' -> running value as of that month's last walked day

  for (const day of days) {
    cumActual += day.actual;
    if (day.isWorkingDay) {
      cumWorkingDays += 1;
      cumTarget.add(dailyTargetOn(dailyCriticalNumber, day.date));
    }
    if (inProgressDate && day.date.getTime() >= inProgressDate.getTime()) continue;

    const dayValue = dailyTargetOn(dailyCriticalNumber, day.date);
    const runningMissingValue = dayValue > 0 ? cumTarget.total - cumActual : 0;
    const runningMissingDays = dayValue > 0 ? runningMissingValue / dayValue : 0;

    dailyRunningMissingDays.push(runningMissingDays);
    const cur = day.date;
    const monthKey = `${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, '0')}`;
    monthlyRunningMissingValue.set(monthKey, runningMissingValue);
  }

  const anchorValue = dailyTargetOn(dailyCriticalNumber, anchor);
  const expectedValueToDate = cumTarget.total;
  const missingValue = anchorValue > 0 ? expectedValueToDate - cumActual : 0;
  const missingDays = anchorValue > 0 ? Math.round(missingValue / anchorValue) : 0;

  const last30 = dailyRunningMissingDays.slice(-30);
  const monthlySeries = Array.from(monthlyRunningMissingValue.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, v]) => v);

  return {
    missingDays: {
      value: missingDays,
      trendValues: last30,
      trendPct: trendPctFromHalves(last30),
      expectedValue: cumWorkingDays,
    },
    missingValue: {
      value: missingValue,
      trendValues: monthlySeries,
      trendPct: trendPctFromHalves(monthlySeries),
      expectedValue: expectedValueToDate,
    },
  };
}

// ---------------------------------------------------------------------------
// Missing Value / Missing Days -- expanded-view breakdown (Daily / Weekly / Monthly)
// ---------------------------------------------------------------------------

export type MissingTrendGranularity = 'daily' | 'weekly' | 'monthly';

/**
 * One row of the expanded Missing Value / Missing Days view. Gap sign follows what the page
 * DISPLAYS (Actual - Target: negative = behind pace, positive = ahead), not computeMissingSummary's
 * raw Target - Actual, so the chart/table read the same way as the card's headline figure.
 */
export interface MissingTrendPeriod {
  /** Stable id: the period's first date (YYYY-MM-DD). */
  key: string;
  /** First / last calendar date the period covers, clipped to the YTD window (YYYY-MM-DD). */
  start: string;
  end: string;
  workingDays: number;
  /** Sum of the Daily Critical Number over the period's working days (each day at its own value) -- the pace target
   * for this period alone. */
  target: number;
  actual: number;
  /** actual - target for this period alone. */
  gapValue: number;
  /** gapValue / Daily Critical Number on the period's last day. */
  gapDays: number;
  /** Running totals from Jan 1 through this period's end -- the values the trend chart plots. */
  cumulativeTarget: number;
  cumulativeActual: number;
  cumulativeGap: number;
  cumulativeGapDays: number;
  /** True when the period contains the in-progress (current, still-trading) day: its actual is
   * partial, so the frontend marks it rather than presenting it as a finished result. */
  inProgress: boolean;
}

function periodKeyOf(date: Date, granularity: MissingTrendGranularity): string {
  if (granularity === 'daily') return toDateOnlyString(date);
  if (granularity === 'monthly') return toDateOnlyString(date).slice(0, 7);
  // Weekly: Saturday-to-Friday business weeks (Friday is the weekly rest day), keyed by the
  // Saturday that starts the week.
  const daysSinceSaturday = (date.getUTCDay() + 1) % 7;
  return toDateOnlyString(addDaysUTC(date, -daysSinceSaturday));
}

/**
 * Buckets the YTD pace walk into daily / weekly / monthly periods. Pure (no DB access), so the
 * aggregation is unit-tested directly -- see criticalNumber.test.ts.
 */
export function bucketPaceDays(
  days: PaceDay[],
  dailyCriticalNumber: DailyTarget,
  granularity: MissingTrendGranularity,
  inProgressDate: Date | null,
): MissingTrendPeriod[] {
  const periods: MissingTrendPeriod[] = [];
  const byKey = new Map<string, MissingTrendPeriod>();
  let cumTarget = 0;
  let cumActual = 0;
  for (const day of days) {
    const key = periodKeyOf(day.date, granularity);
    let period = byKey.get(key);
    if (!period) {
      period = {
        key: toDateOnlyString(day.date),
        start: toDateOnlyString(day.date),
        end: toDateOnlyString(day.date),
        workingDays: 0,
        target: 0,
        actual: 0,
        gapValue: 0,
        gapDays: 0,
        cumulativeTarget: 0,
        cumulativeActual: 0,
        cumulativeGap: 0,
        cumulativeGapDays: 0,
        inProgress: false,
      };
      byKey.set(key, period);
      periods.push(period);
    }
    const dayTarget = day.isWorkingDay ? dailyTargetOn(dailyCriticalNumber, day.date) : 0;
    cumTarget += dayTarget;
    cumActual += day.actual;
    period.end = toDateOnlyString(day.date);
    if (day.isWorkingDay) period.workingDays += 1;
    period.target += dayTarget;
    period.actual += day.actual;
    period.cumulativeTarget = cumTarget;
    period.cumulativeActual = cumActual;
    if (inProgressDate && day.date.getTime() === inProgressDate.getTime()) period.inProgress = true;
  }
  for (const p of periods) {
    const endValue = dailyTargetOn(dailyCriticalNumber, new Date(`${p.end}T00:00:00Z`));
    p.gapValue = p.actual - p.target;
    p.cumulativeGap = p.cumulativeActual - p.cumulativeTarget;
    p.gapDays = endValue > 0 ? p.gapValue / endValue : 0;
    p.cumulativeGapDays = endValue > 0 ? p.cumulativeGap / endValue : 0;
  }
  return periods;
}

export interface MissingTrend {
  daily: MissingTrendPeriod[];
  weekly: MissingTrendPeriod[];
  monthly: MissingTrendPeriod[];
}

export async function computeMissingTrend(
  pool: Pool,
  anchor: Date,
  filters: Filters,
  companyNamesByKey: Map<number, string>,
  dailyCriticalNumber: DailyTarget,
  inProgressDate: Date | null,
): Promise<MissingTrend> {
  const days = await fetchYtdPaceDays(pool, anchor, filters, companyNamesByKey);
  return {
    daily: bucketPaceDays(days, dailyCriticalNumber, 'daily', inProgressDate),
    weekly: bucketPaceDays(days, dailyCriticalNumber, 'weekly', inProgressDate),
    monthly: bucketPaceDays(days, dailyCriticalNumber, 'monthly', inProgressDate),
  };
}

export { fetchCompanyNamesByKey };
