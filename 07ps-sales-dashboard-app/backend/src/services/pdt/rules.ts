import { BUSINESS_TIME_ZONE } from '../../measures/debtCollections';

/**
 * Product Development Plan tracker (docs/product-development-standalone.md): the business rules, as pure functions over
 * already-loaded rows so they can be tested without a database. Dates are 'YYYY-MM-DD' strings in the business time
 * zone (Africa/Tripoli); "today" always comes from the caller.
 *
 * Round 2 (migration 0081): the real Xtreme pipeline from Product_Development_Input.xlsx. Health, priority, owner and
 * readiness may be "not set" (null) -- the file leaves them blank until the business fills them -- and the gaps are
 * shown (KPI "Health not set", flags) rather than refused.
 */

/** The built-in stages (migration 0080; LAUNCH_READY is labelled "Pre launch activities" since 0084). Admins add,
 * rename, reorder and deactivate stages (2026-12-01): the live list is pdt_dropdown_value 'stage' (StageConfig). */
export const STAGES = ['IDEA', 'RESEARCH', 'DEVELOPMENT', 'TESTING', 'LAUNCH_READY', 'LAUNCHED'] as const;
export type StageCode = string;
/** The built-in statuses (0084; "Health" before): On Track / At Risk come from the automatic rule (autoStatus), Blocked
 * and Cancelled are set by hand only. Admins may add manual-only statuses (their own codes). */
export const HEALTHS = ['ON_TRACK', 'AT_RISK', 'BLOCKED', 'CANCELLED'] as const;
export const BUILTIN_STATUSES = HEALTHS;
export type HealthCode = string;
export const AUTO_STATUSES = ['ON_TRACK', 'AT_RISK'] as const;
export const CANCELLED = 'CANCELLED';
/** A product's status when it has no automatic status: no start date or no target launch. */
export const STATUS_NOT_SET = 'NOT_SET';
/** A launched product has no risk status ("—"). */
export const STATUS_LAUNCHED = 'LAUNCHED';

/** The live stage list: active stages in order, the last one the Launched stage (is_launch_stage). */
export interface StageConfig {
  codes: string[];
  launch: string;
}
export const DEFAULT_STAGE_CONFIG: StageConfig = { codes: [...STAGES], launch: 'LAUNCHED' };

/** 1-based position of a stage (an inactive stage a product still sits in counts as the first stage). */
export const stageIndexOf = (stage: string, cfg: StageConfig): number => Math.max(1, cfg.codes.indexOf(stage) + 1);
export const PRIORITIES = ['HIGH', 'MEDIUM', 'LOW'] as const;
export type PriorityCode = (typeof PRIORITIES)[number];
export const PROJECT_TYPES = ['PLANNED', 'UNPLANNED', 'INNOVATION', 'REFORMULATION'] as const;
export type ProjectTypeCode = (typeof PROJECT_TYPES)[number];
export const BLOCKER_KINDS = ['BLOCKER', 'DECISION'] as const;
export type BlockerKind = (typeof BLOCKER_KINDS)[number];
export const BLOCKER_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CANCELLED'] as const;
export type BlockerStatus = (typeof BLOCKER_STATUSES)[number];

/** The filter value for "not set" (health / priority / owner left blank). */
export const NOT_SET = 'NONE';

/** Brand of a product whose Excel "Brand" cell is blank (or whose file has no Brand column). */
export const UNASSIGNED_BRAND = 'Unassigned';

/** Readiness may be 100% in the last two stages (Pre launch activities and Launched); a target launch date is needed in
 * every stage but the first (an Idea may not have one yet) and the Launched stage (it has its actual date). */
export const fullReadinessAllowed = (stage: string, cfg: StageConfig): boolean => stageIndexOf(stage, cfg) >= cfg.codes.length - 1;
export const targetRequired = (stage: string, cfg: StageConfig): boolean => stage !== cfg.launch && stageIndexOf(stage, cfg) > 1;

export interface Settings {
  staleDays: number;
  roadmapMonths: number;
  upcomingWindowDays: number;
  followupDueSoonDays: number;
  launchSoonDays: number;
  launchSoonMinReadiness: number;
}

export const DEFAULT_SETTINGS: Settings = {
  staleDays: 14,
  roadmapMonths: 4,
  upcomingWindowDays: 90,
  followupDueSoonDays: 7,
  launchSoonDays: 30,
  launchSoonMinReadiness: 80,
};

/** pdt_setting.setting_key for each setting. */
export const SETTING_KEYS: Record<keyof Settings, string> = {
  staleDays: 'stale_days',
  roadmapMonths: 'roadmap_months',
  upcomingWindowDays: 'upcoming_window_days',
  followupDueSoonDays: 'followup_due_soon_days',
  launchSoonDays: 'launch_soon_days',
  launchSoonMinReadiness: 'launch_soon_min_readiness',
};

/** Allowed range of each setting (the admin screen refuses anything outside). */
export const SETTING_RANGES: Record<keyof Settings, [number, number]> = {
  staleDays: [1, 365],
  roadmapMonths: [1, 12],
  upcomingWindowDays: [1, 730],
  followupDueSoonDays: [0, 90],
  launchSoonDays: [1, 365],
  launchSoonMinReadiness: [1, 100],
};

export interface Product {
  productId: number;
  code: string;
  name: string;
  familyId: number | null;
  family: string | null;
  subfamily: string | null;
  /** Never empty: UNASSIGNED_BRAND when the file leaves it blank. */
  brand: string;
  ownerUserId: number | null;
  ownerName: string | null;
  priority: PriorityCode | null;
  stage: StageCode;
  /** In the Launched stage (StageConfig.launch). */
  launched: boolean;
  /** 1-based position of the stage, and the number of stages (N of the status rule). */
  stageIndex: number;
  stageCount: number;
  /** The effective status (2026-12-01): the manual override, else the automatic one; STATUS_LAUNCHED for a launched
   * product, STATUS_NOT_SET without a start date or target launch. */
  health: HealthCode | null;
  /** The automatic status (autoStatus), whatever the override. */
  autoStatus: string;
  /** Manual status (Admin / Data editor), null = automatic. */
  statusOverride: string | null;
  overrideBy: string | null;
  overrideAt: string | null;
  overrideReason: string | null;
  /** Cancelled (2026-12-06): the reason picked from the admin list (pdt_dropdown_value 'cancel_reason') and an optional
   * note. Kept on the product, so a deactivated reason still shows on the products that have it. */
  cancelReasonId?: number | null;
  cancelReason?: string | null;
  cancelNote?: string | null;
  startDate: string | null;
  readinessPct: number | null;
  targetLaunch: string | null;
  actualLaunch: string | null;
  projectType: ProjectTypeCode | null;
  nextStep: string | null;
  nextStepDue: string | null;
  healthReviewRequired: boolean;
  stageSince: string;
  /** Latest status update date, or null when none was posted. */
  lastUpdateAt: string | null;
  /** Creation date: the start of the stale clock when no update was ever posted. */
  createdOn: string;
}

export interface Blocker {
  blockerId: number;
  externalId: string | null;
  productId: number;
  kind: BlockerKind;
  title: string;
  requiredAction: string;
  ownerName: string | null;
  dueDate: string;
  status: BlockerStatus;
}

export interface OpenNextStep {
  updateId: number | null;
  productId: number;
  nextStep: string;
  nextStepDue: string;
  ownerName: string | null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------------------------------------

/** Today in the business time zone, 'YYYY-MM-DD'. */
export function businessToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const toUtc = (iso: string): number => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));

export function addDays(iso: string, days: number): string {
  return new Date(toUtc(iso) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The same day `months` calendar months later (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(iso: string, months: number): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1 + months;
  const ty = y + Math.floor(m / 12);
  const tm = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ty, tm, Math.min(Number(iso.slice(8, 10)), last))).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / 86_400_000);
}

export function isValidIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  return new Date(toUtc(v)).toISOString().slice(0, 10) === v;
}

// ---------------------------------------------------------------------------------------------------------------------
// Status of one product / item
// ---------------------------------------------------------------------------------------------------------------------

/** Not launched = every stage before Launched (the KPI "Active" is narrower: see portfolioBucket). */
export const isActive = (p: Pick<Product, 'launched'>): boolean => !p.launched;
/** Cancelled by hand: out of In Progress / Planned, the funnel's in-progress number and the launches. */
export const isCancelled = (p: Pick<Product, 'health'>): boolean => p.health === CANCELLED;
/** Not launched and not cancelled: the products still being developed. */
export const isLive = (p: Pick<Product, 'launched' | 'health'>): boolean => isActive(p) && !isCancelled(p);

// ---------------------------------------------------------------------------------------------------------------------
// Status (2026-12-01): automatic On Track / At Risk from the start date, the target launch and the stage
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The automatic status. N = the number of stages (read from the live list, never fixed). The planned duration start ->
 * target launch is cut into N equal slices; the expected stage today = min(N, floor((today - start) / slice) + 1).
 *   Launched stage                                   -> STATUS_LAUNCHED (no risk status)
 *   no start date or no target launch                -> STATUS_NOT_SET
 *   target launch passed (not launched)              -> AT_RISK
 *   current stage >= expected stage                  -> ON_TRACK, else AT_RISK
 * Before the start date the expected stage is the first. A target on or before the start: every stage is due at once.
 */
export function autoStatus(p: { startDate: string | null; targetLaunch: string | null; stageIndex: number; stageCount: number; launched: boolean }, today: string): string {
  if (p.launched) return STATUS_LAUNCHED;
  if (!p.startDate || !p.targetLaunch) return STATUS_NOT_SET;
  if (p.targetLaunch < today) return 'AT_RISK';
  return p.stageIndex >= expectedStageIndex(p.startDate, p.targetLaunch, p.stageCount, today) ? 'ON_TRACK' : 'AT_RISK';
}

/** The stage a product should at least be in today (1-based). */
export function expectedStageIndex(startDate: string, targetLaunch: string, stageCount: number, today: string): number {
  const n = Math.max(1, stageCount);
  const duration = daysBetween(startDate, targetLaunch);
  if (duration <= 0) return n;
  const elapsed = daysBetween(startDate, today);
  if (elapsed < 0) return 1;
  return Math.min(n, Math.floor(elapsed / (duration / n)) + 1);
}

/** Override if set, else the automatic status; a launched product never shows a risk status. */
export function effectiveStatus(auto: string, override: string | null, launched: boolean): string {
  if (launched) return STATUS_LAUNCHED;
  return override ?? auto;
}

/** Unresolved = Open or In progress; the dashboard's "open" items. */
export const isUnresolved = (b: Pick<Blocker, 'status'>): boolean => b.status === 'OPEN' || b.status === 'IN_PROGRESS';

/** Overdue = due before today and still unresolved (an item due today is not overdue yet). */
export const isOverdue = (b: Pick<Blocker, 'status' | 'dueDate'>, today: string): boolean => isUnresolved(b) && b.dueDate < today;

/** Days since the last status update (or since creation when there is none). */
export function daysSinceUpdate(p: Pick<Product, 'lastUpdateAt' | 'createdOn'>, today: string): number {
  return daysBetween(p.lastUpdateAt ?? p.createdOn, today);
}

/** Stale = a live product with no status update in the last `staleDays` days ("No update" marker). */
export function isStale(p: Pick<Product, 'launched' | 'health' | 'lastUpdateAt' | 'createdOn'>, today: string, staleDays: number): boolean {
  return isLive(p) && daysSinceUpdate(p, today) >= staleDays;
}

/** A live product whose target launch is already past. */
export const isTargetPassed = (p: Pick<Product, 'launched' | 'health' | 'targetLaunch'>, today: string): boolean => isLive(p) && p.targetLaunch !== null && p.targetLaunch < today;

export type FlagCode = 'OPEN_BLOCKER' | 'TARGET_PASSED' | 'HEALTH_NOT_SET' | 'LAUNCH_SOON_LOW_READINESS';

export const FLAG_LABEL: Record<FlagCode, string> = {
  OPEN_BLOCKER: 'Open blocker',
  TARGET_PASSED: 'Target date passed',
  HEALTH_NOT_SET: 'Status not set',
  LAUNCH_SOON_LOW_READINESS: 'Launch soon, low readiness',
};

/**
 * The tracker's Flag column, in the Excel file's order (Products!Flag): the first that applies, none for a launched product.
 * Open blocker -> target date passed -> health not set -> launching within `launchSoonDays` below `launchSoonMinReadiness`.
 */
export function productFlag(p: Product, openBlockerCount: number, today: string, s: Pick<Settings, 'launchSoonDays' | 'launchSoonMinReadiness'>): FlagCode | null {
  if (!isLive(p)) return null;
  if (openBlockerCount > 0) return 'OPEN_BLOCKER';
  if (isTargetPassed(p, today)) return 'TARGET_PASSED';
  if (p.health === STATUS_NOT_SET) return 'HEALTH_NOT_SET';
  if (p.targetLaunch && daysBetween(today, p.targetLaunch) <= s.launchSoonDays && (p.readinessPct ?? 0) < s.launchSoonMinReadiness) return 'LAUNCH_SOON_LOW_READINESS';
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Validation of a product (the API turns each problem into a { code, field } error)
// ---------------------------------------------------------------------------------------------------------------------

export interface ProductProblem {
  code: string;
  field: string;
  message: string;
}

export function productProblems(p: { name: string; stage: StageCode; readinessPct: number | null; targetLaunch: string | null; actualLaunch: string | null; startDate?: string | null },
  cfg: StageConfig = DEFAULT_STAGE_CONFIG, labels: Record<string, string> = {}): ProductProblem[] {
  const label = (code: string) => labels[code] ?? code;
  const out: ProductProblem[] = [];
  if (!p.name.trim()) out.push({ code: 'product.nameRequired', field: 'name', message: 'Enter the product name.' });
  if (p.name.length > 150) out.push({ code: 'product.nameTooLong', field: 'name', message: 'The name can be at most 150 characters.' });
  if (p.readinessPct !== null) {
    if (!Number.isInteger(p.readinessPct) || p.readinessPct < 0 || p.readinessPct > 100) {
      out.push({ code: 'product.readinessRange', field: 'readinessPct', message: 'Readiness must be a whole number from 0 to 100.' });
    } else if (p.readinessPct === 100 && !fullReadinessAllowed(p.stage, cfg)) {
      out.push({ code: 'product.readinessFull', field: 'readinessPct', message: `Readiness can be 100% only in ${cfg.codes.slice(-2).map(label).join(' or ')}.` });
    }
  }
  if (targetRequired(p.stage, cfg) && !p.targetLaunch) {
    out.push({ code: 'product.targetRequired', field: 'targetLaunch', message: `Enter the target launch date (required from ${label(cfg.codes[1] ?? cfg.codes[0])} to ${label(cfg.codes[cfg.codes.length - 2] ?? cfg.launch)}).` });
  }
  if (p.startDate && p.targetLaunch && p.startDate > p.targetLaunch) {
    out.push({ code: 'product.startAfterTarget', field: 'startDate', message: 'The start date must be on or before the target launch date.' });
  }
  if (p.stage === cfg.launch && !p.actualLaunch) {
    out.push({ code: 'product.actualRequired', field: 'actualLaunch', message: 'Enter the actual launch date for a launched product.' });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Filters (every dashboard section uses the same filtered set)
// ---------------------------------------------------------------------------------------------------------------------

export interface Filters {
  familyIds: number[];
  subfamilies: string[];
  /** Brand names (UNASSIGNED_BRAND for a blank brand). */
  brands?: string[];
  stages: StageCode[];
  /** Status codes (effective status) and/or NOT_SET; LAUNCHED = launched products. */
  health: string[];
  /** Owner names and/or NOT_SET. */
  owners: string[];
  /** Priority codes and/or NOT_SET. */
  priorities: string[];
  launchFrom?: string;
  launchTo?: string;
  search?: string;
}

export const NO_FILTERS: Filters = { familyIds: [], subfamilies: [], stages: [], health: [], owners: [], priorities: [] };

const matches = (list: string[], v: string | null): boolean => list.length === 0 || list.includes(v ?? NOT_SET);

export function applyFilters(products: Product[], f: Filters): Product[] {
  const q = f.search?.trim().toLowerCase();
  const owners = f.owners.map((o) => (o === NOT_SET ? o : o.toLowerCase()));
  const subs = f.subfamilies.map((x) => x.toLowerCase());
  const brands = (f.brands ?? []).map((x) => x.toLowerCase());
  return products.filter(
    (p) =>
      (f.familyIds.length === 0 || (p.familyId !== null && f.familyIds.includes(p.familyId))) &&
      (subs.length === 0 || (p.subfamily !== null && subs.includes(p.subfamily.toLowerCase()))) &&
      (brands.length === 0 || brands.includes(p.brand.toLowerCase())) &&
      (f.stages.length === 0 || f.stages.includes(p.stage)) &&
      (f.health.length === 0 || f.health.includes(p.health === STATUS_NOT_SET ? NOT_SET : p.health ?? NOT_SET)) &&
      matches(owners, p.ownerName ? p.ownerName.toLowerCase() : null) &&
      matches(f.priorities, p.priority) &&
      // A date range keeps only products whose target launch falls inside it.
      (!f.launchFrom || (p.targetLaunch !== null && p.targetLaunch >= f.launchFrom)) &&
      (!f.launchTo || (p.targetLaunch !== null && p.targetLaunch <= f.launchTo)) &&
      (!q || p.name.toLowerCase().includes(q) || p.code.toLowerCase().includes(q)),
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------------------------------------------------

export interface Kpis {
  total: number;
  /** Cancelled products (in Total only: "incl. N cancelled"). */
  cancelled: number;
  /** Need attention split: At Risk / Blocked / other manual statuses that count in Need attention. */
  atRisk: number;
  blocked: number;
  /** Not launched, not cancelled, no start date (the "Start date not set" note). */
  startDateNotSet: number;
  /** Live products with a manual status that is neither On Track nor a Need attention status. */
  otherStatus: number;
  inMarket: number;
  active: number;
  planned: number;
  /** Planned split: no target date / target more than 12 months away / target date already passed. */
  plannedNoDate: number;
  plannedBeyond: number;
  plannedPassed: number;
  onTrack: number;
  needAttention: number;
  upcomingLaunches: number;
  healthNotSet: number;
  /** Not launched with the target date already past (= plannedPassed); kept for the export. */
  targetPassed: number;
}

export type KpiKey = 'total' | 'inMarket' | 'active' | 'planned' | 'onTrack' | 'needAttention' | 'cancelled' | 'upcomingLaunches' | 'healthNotSet' | 'startDateNotSet' | 'otherStatus';

/** Statuses that count in "Need attention" (pdt_dropdown_value.counts_need_attention): At Risk and Blocked by default. */
export const DEFAULT_NEED_ATTENTION: readonly string[] = ['AT_RISK', 'BLOCKED'];

/** Months ahead a target launch may be for the product to count as Active (otherwise it is Planned). */
export const ACTIVE_WINDOW_MONTHS = 12;

/** A product's place in the portfolio: in market, Active (not launched, target in [today, today + 12 months]) or Planned. */
export type PortfolioBucket = 'IN_MARKET' | 'ACTIVE' | 'PLANNED_NO_DATE' | 'PLANNED_BEYOND' | 'PLANNED_PASSED';

export function portfolioBucket(p: Pick<Product, 'launched' | 'targetLaunch'>, today: string): PortfolioBucket {
  if (!isActive(p)) return 'IN_MARKET';
  if (!p.targetLaunch) return 'PLANNED_NO_DATE';
  if (p.targetLaunch < today) return 'PLANNED_PASSED';
  if (p.targetLaunch > addMonths(today, ACTIVE_WINDOW_MONTHS)) return 'PLANNED_BEYOND';
  return 'ACTIVE';
}

/** Not launched, target launch from today to today + window days (both included): the KPI card. */
export function isUpcomingLaunch(p: Pick<Product, 'launched' | 'health' | 'targetLaunch'>, today: string, windowDays: number): boolean {
  return isLive(p) && p.targetLaunch !== null && p.targetLaunch >= today && p.targetLaunch <= addDays(today, windowDays);
}

/**
 * The products behind each KPI card (codes, in the order given). Row 1 adds up: total = inMarket + active + planned.
 * Row 2 is on the not-launched products (active + planned): on track, need attention (at risk or blocked), launches in
 * the next `upcomingWindowDays`; healthNotSet is the note under that row.
 */
export function kpiSets(products: Product[], today: string, s: Pick<Settings, 'upcomingWindowDays'>,
  needAttention: readonly string[] = DEFAULT_NEED_ATTENTION): Record<KpiKey, string[]> {
  const bucket = new Map(products.map((p) => [p.code, portfolioBucket(p, today)]));
  // eslint-disable-next-line no-unused-vars -- parameter name of a function type (the base rule misreads it)
  const codes = (f: (p: Product) => boolean) => products.filter(f).map((p) => p.code);
  // Row 2 adds up: On Track + Need attention + Launched + Cancelled + Not set (+ other manual statuses) = Total.
  const live = (p: Product) => isLive(p) && p.health !== STATUS_NOT_SET;
  return {
    total: codes(() => true),
    inMarket: codes((p) => bucket.get(p.code) === 'IN_MARKET'),
    // cancelled products leave In Progress / Planned (they stay in Total)
    active: codes((p) => !isCancelled(p) && bucket.get(p.code) === 'ACTIVE'),
    planned: codes((p) => !isCancelled(p) && bucket.get(p.code)!.startsWith('PLANNED')),
    onTrack: codes((p) => live(p) && p.health === 'ON_TRACK'),
    needAttention: codes((p) => live(p) && needAttention.includes(p.health ?? '')),
    cancelled: codes((p) => isActive(p) && isCancelled(p)),
    upcomingLaunches: codes((p) => isUpcomingLaunch(p, today, s.upcomingWindowDays)),
    healthNotSet: codes((p) => isLive(p) && p.health === STATUS_NOT_SET),
    startDateNotSet: codes((p) => isLive(p) && !p.startDate),
    otherStatus: codes((p) => live(p) && p.health !== 'ON_TRACK' && !needAttention.includes(p.health ?? '')),
  };
}

export function computeKpis(products: Product[], today: string, s: Pick<Settings, 'upcomingWindowDays'>,
  needAttention: readonly string[] = DEFAULT_NEED_ATTENTION): Kpis {
  const sets = kpiSets(products, today, s, needAttention);
  const buckets = products.filter((p) => !isCancelled(p)).map((p) => portfolioBucket(p, today));
  const n = (b: PortfolioBucket) => buckets.filter((x) => x === b).length;
  const inNeed = products.filter((p) => sets.needAttention.includes(p.code));
  return {
    total: sets.total.length,
    cancelled: sets.cancelled.length,
    atRisk: inNeed.filter((p) => p.health === 'AT_RISK').length,
    blocked: inNeed.filter((p) => p.health === 'BLOCKED').length,
    startDateNotSet: sets.startDateNotSet.length,
    otherStatus: sets.otherStatus.length,
    inMarket: sets.inMarket.length,
    active: sets.active.length,
    planned: sets.planned.length,
    plannedNoDate: n('PLANNED_NO_DATE'),
    plannedBeyond: n('PLANNED_BEYOND'),
    plannedPassed: n('PLANNED_PASSED'),
    onTrack: sets.onTrack.length,
    needAttention: sets.needAttention.length,
    upcomingLaunches: sets.upcomingLaunches.length,
    healthNotSet: sets.healthNotSet.length,
    targetPassed: n('PLANNED_PASSED'),
  };
}

export interface FamilyStageRow {
  familyId: number | null;
  family: string;
  counts: Record<StageCode, number>;
  total: number;
}

const zeroCounts = (stages: readonly string[]): Record<StageCode, number> => Object.fromEntries(stages.map((s) => [s, 0]));

/** "Where we stand": families (in list order, then any other family a product uses) x stages, with totals. */
export function familyStageMatrix(products: Product[], families: { familyId: number; family: string }[], stages: readonly string[] = STAGES): { rows: FamilyStageRow[]; totals: Record<StageCode, number>; total: number } {
  const rows = new Map<string, FamilyStageRow>();
  for (const f of families) rows.set(String(f.familyId), { familyId: f.familyId, family: f.family, counts: zeroCounts(stages), total: 0 });
  for (const p of products) {
    const key = p.familyId === null ? 'none' : String(p.familyId);
    if (!rows.has(key)) rows.set(key, { familyId: p.familyId, family: p.family ?? 'Family not set', counts: zeroCounts(stages), total: 0 });
    const r = rows.get(key)!;
    r.counts[p.stage] = (r.counts[p.stage] ?? 0) + 1;
    r.total += 1;
  }
  const totals = zeroCounts(stages);
  for (const r of rows.values()) for (const st of stages) totals[st] += r.counts[st] ?? 0;
  return { rows: [...rows.values()], totals, total: products.length };
}

export interface StageSummary {
  stage: StageCode;
  count: number;
  health: { onTrack: number; atRisk: number; blocked: number; notSet: number };
  /** Average of the readiness values that are set; null when none is. */
  avgReadiness: number | null;
  /** Earliest target launch in the stage (none for Launched). */
  nextTarget: string | null;
  nextTargetPassed: boolean;
  /** Products whose target date has passed. */
  overdue: number;
  blocked: number;
}

/**
 * The landing page's stage tiles: one per stage, in pipeline order, for the products given (the dashboard passes the
 * filtered set WITHOUT its stage filter, so every tile stays visible while one stage is open).
 */
export function stageSummary(products: Product[], today: string, cfg: StageConfig = DEFAULT_STAGE_CONFIG): StageSummary[] {
  // cancelled products are not "in progress": they leave the stage tiles (they stay in Total)
  const live = products.filter((p) => !isCancelled(p));
  return cfg.codes.map((stage) => {
    const ps = live.filter((p) => p.stage === stage);
    const ready = ps.map((p) => p.readinessPct).filter((r): r is number => r !== null);
    const targets = stage === cfg.launch ? [] : ps.map((p) => p.targetLaunch).filter((t): t is string => t !== null).sort();
    return {
      stage,
      count: ps.length,
      health: {
        onTrack: ps.filter((p) => p.health === 'ON_TRACK').length,
        atRisk: ps.filter((p) => p.health === 'AT_RISK').length,
        blocked: ps.filter((p) => p.health === 'BLOCKED').length,
        notSet: ps.filter((p) => p.health === STATUS_NOT_SET).length,
      },
      avgReadiness: ready.length ? Math.round(ready.reduce((a, b) => a + b, 0) / ready.length) : null,
      nextTarget: targets[0] ?? null,
      nextTargetPassed: targets.length > 0 && targets[0] < today,
      overdue: ps.filter((p) => isTargetPassed(p, today)).length,
      blocked: ps.filter((p) => p.health === 'BLOCKED').length,
    };
  });
}

export interface HeatmapCell {
  /** 1-12 */
  month: number;
  launched: string[];
  planned: string[];
  /** Planned with the target date already passed (not launched). */
  overdue: string[];
}

/**
 * The launch heatmap (2026-12-01, replaces "Launches by year"): one row per year from 2023 (or the first launch) to the
 * last planned year, one cell per month. Launched = actual launch date of a launched product; Planned = target launch of
 * a live product (not launched, not cancelled); overdue = planned with the target already passed. Cancelled products are
 * never in it. Total = launched + planned products of the filter that have a date.
 */
export function launchHeatmap(products: Product[], today: string, minYear = 2023): { years: { year: number; cells: HeatmapCell[] }[] } {
  const byYear = new Map<number, HeatmapCell[]>();
  const cell = (iso: string) => {
    const y = Number(iso.slice(0, 4));
    if (!byYear.has(y)) byYear.set(y, Array.from({ length: 12 }, (_, i) => ({ month: i + 1, launched: [], planned: [], overdue: [] })));
    return byYear.get(y)![Number(iso.slice(5, 7)) - 1];
  };
  for (const p of products) {
    if (isCancelled(p)) continue;
    if (!isActive(p) && p.actualLaunch) cell(p.actualLaunch).launched.push(p.code);
    else if (isActive(p) && p.targetLaunch) {
      const c = cell(p.targetLaunch);
      c.planned.push(p.code);
      if (p.targetLaunch < today) c.overdue.push(p.code);
    }
  }
  if (!byYear.size) return { years: [] };
  const lo = Math.min(minYear, ...byYear.keys());
  const hi = Math.max(...byYear.keys(), Number(today.slice(0, 4)));
  const years: { year: number; cells: HeatmapCell[] }[] = [];
  for (let y = lo; y <= hi; y += 1) {
    years.push({ year: y, cells: byYear.get(y) ?? Array.from({ length: 12 }, (_, i) => ({ month: i + 1, launched: [], planned: [], overdue: [] })) });
  }
  return { years };
}

/** Launched (actual launch year) vs planned (target year, not launched yet) per year; covers at least 2023-2028. */
export function launchesByYear(products: Product[], minYear = 2023, maxYear = 2028): { year: number; launched: number; planned: number }[] {
  const years = new Map<number, { launched: number; planned: number }>();
  const bump = (y: number, k: 'launched' | 'planned') => {
    if (!years.has(y)) years.set(y, { launched: 0, planned: 0 });
    years.get(y)![k] += 1;
  };
  for (const p of products) {
    if (isCancelled(p)) continue;
    if (!isActive(p) && p.actualLaunch) bump(Number(p.actualLaunch.slice(0, 4)), 'launched');
    else if (isActive(p) && p.targetLaunch) bump(Number(p.targetLaunch.slice(0, 4)), 'planned');
  }
  const lo = Math.min(minYear, ...years.keys());
  const hi = Math.max(maxYear, ...years.keys());
  const out: { year: number; launched: number; planned: number }[] = [];
  for (let y = lo; y <= hi; y += 1) out.push({ year: y, launched: years.get(y)?.launched ?? 0, planned: years.get(y)?.planned ?? 0 });
  return out;
}

/** One bar of "Cancelled by reason" (2026-12-06, replaces the launch roadmap). */
export interface CancelReasonBar {
  /** pdt_dropdown_value 'cancel_reason' value_id; null = a cancelled product with no reason recorded. */
  reasonId: number | null;
  label: string;
  count: number;
  codes: string[];
}

/**
 * The cancelled products (exactly the Cancelled card: kpiSets().cancelled) by the reason picked when they were cancelled,
 * the most first; reasons with no product are left out. A product with no reason (only before 0085 ran) is its own bar,
 * "No reason recorded", so the bars always add up to the card.
 */
export function cancelledByReason(products: Product[], reasons: { value_id: number; label: string; sort_order: number }[]): CancelReasonBar[] {
  const bars = new Map<number | null, CancelReasonBar>();
  for (const p of products) {
    if (!isActive(p) || !isCancelled(p)) continue;
    const id = p.cancelReasonId ?? null;
    const reason = id === null ? undefined : reasons.find((r) => r.value_id === id);
    const bar = bars.get(id) ?? { reasonId: id, label: id === null ? 'No reason recorded' : reason?.label ?? p.cancelReason ?? `Reason ${id}`, count: 0, codes: [] };
    bar.count += 1;
    bar.codes.push(p.code);
    bars.set(id, bar);
  }
  const order = (id: number | null) => (id === null ? Infinity : reasons.find((r) => r.value_id === id)?.sort_order ?? Infinity);
  return [...bars.values()].sort((x, y) => y.count - x.count || order(x.reasonId) - order(y.reasonId) || x.label.localeCompare(y.label));
}

/** Open (unresolved) items, overdue first, then by due date. */
export function openBlockers<T extends Blocker>(blockers: T[], today: string): (T & { overdue: boolean })[] {
  return blockers
    .filter(isUnresolved)
    .map((b) => ({ ...b, overdue: isOverdue(b, today) }))
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.dueDate.localeCompare(b.dueDate) || a.blockerId - b.blockerId);
}

// ---------------------------------------------------------------------------------------------------------------------
// Follow-up board
// ---------------------------------------------------------------------------------------------------------------------

export type FollowupKind = 'BLOCKER_OVERDUE' | 'BLOCKER_DUE_SOON' | 'NEXT_STEP_OVERDUE' | 'STALE' | 'LAUNCH_AT_RISK';

export interface FollowupItem {
  kind: FollowupKind;
  productId: number;
  productCode: string;
  productName: string;
  ownerName: string | null;
  title: string;
  /** The date the item is about (due date, next-step due, last update, target launch). */
  date: string | null;
  /** Positive = days late; negative = days left. */
  days: number;
  refId: number | null;
}

const KIND_ORDER: FollowupKind[] = ['BLOCKER_OVERDUE', 'NEXT_STEP_OVERDUE', 'BLOCKER_DUE_SOON', 'LAUNCH_AT_RISK', 'STALE'];

/**
 * Everything a manager has to act on, for the products given (already filtered):
 *   blockers/decisions overdue or due within `followupDueSoonDays`; next steps overdue and not done; stale products;
 *   active products launching within `launchSoonDays` with readiness below `launchSoonMinReadiness` (or not set).
 */
export function buildFollowup(products: Product[], blockers: Blocker[], nextSteps: OpenNextStep[], today: string, s: Settings): FollowupItem[] {
  const byId = new Map(products.map((p) => [p.productId, p]));
  const out: FollowupItem[] = [];
  const base = (p: Product) => ({ productId: p.productId, productCode: p.code, productName: p.name });
  const soon = addDays(today, s.followupDueSoonDays);
  for (const b of blockers) {
    const p = byId.get(b.productId);
    if (!p || !isUnresolved(b) || b.dueDate > soon) continue;
    const overdue = b.dueDate < today;
    out.push({ ...base(p), kind: overdue ? 'BLOCKER_OVERDUE' : 'BLOCKER_DUE_SOON', ownerName: b.ownerName, title: b.title, date: b.dueDate, days: daysBetween(b.dueDate, today), refId: b.blockerId });
  }
  for (const n of nextSteps) {
    const p = byId.get(n.productId);
    if (!p || !isActive(p) || n.nextStepDue >= today) continue;
    out.push({ ...base(p), kind: 'NEXT_STEP_OVERDUE', ownerName: n.ownerName, title: n.nextStep, date: n.nextStepDue, days: daysBetween(n.nextStepDue, today), refId: n.updateId });
  }
  const launchEnd = addDays(today, s.launchSoonDays);
  for (const p of products) {
    if (isStale(p, today, s.staleDays)) {
      out.push({ ...base(p), kind: 'STALE', ownerName: p.ownerName, title: 'No status update', date: p.lastUpdateAt, days: daysSinceUpdate(p, today), refId: null });
    }
    if (isActive(p) && p.targetLaunch && p.targetLaunch >= today && p.targetLaunch <= launchEnd && (p.readinessPct ?? 0) < s.launchSoonMinReadiness) {
      const ready = p.readinessPct === null ? 'readiness not set' : `${p.readinessPct}% readiness`;
      out.push({ ...base(p), kind: 'LAUNCH_AT_RISK', ownerName: p.ownerName, title: `Launch in ${daysBetween(today, p.targetLaunch)} days at ${ready}`, date: p.targetLaunch, days: daysBetween(p.targetLaunch, today), refId: null });
    }
  }
  return out.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || b.days - a.days || a.productCode.localeCompare(b.productCode));
}

// ---------------------------------------------------------------------------------------------------------------------
// Stage timeline
// ---------------------------------------------------------------------------------------------------------------------

export interface StageChange {
  historyId: number;
  fromStage: StageCode | null;
  toStage: StageCode;
  changedOn: string;
  changedAt: string | null;
  changedBy: string | null;
  comment: string;
}

/** History oldest first, each row with the days spent in its `toStage` (until the next change, or today). */
export function withDaysInStage(history: StageChange[], today: string): (StageChange & { days: number; current: boolean })[] {
  const sorted = [...history].sort((a, b) => a.changedOn.localeCompare(b.changedOn) || a.historyId - b.historyId);
  return sorted.map((h, i) => {
    const next = sorted[i + 1];
    return { ...h, days: Math.max(0, daysBetween(h.changedOn, next ? next.changedOn : today)), current: !next };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Codes
// ---------------------------------------------------------------------------------------------------------------------

/** The next code after the highest `PREFIX-###` in use: XT-055 -> XT-056 (3 digits, more when needed). */
export function nextCode(prefix: string, used: (string | null)[]): string {
  const re = new RegExp(`^${prefix}-(\\d+)$`, 'i');
  const max = used.reduce((m, c) => {
    const hit = c ? re.exec(c.trim()) : null;
    return hit ? Math.max(m, Number(hit[1])) : m;
  }, 0);
  return `${prefix}-${String(max + 1).padStart(3, '0')}`;
}

/** Excel readiness: 0-1 (a % cell) or 0-100 -> a whole 0-100, or null when blank. NaN when it is not a number. */
export function normaliseReadiness(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace('%', '').trim());
  if (!Number.isFinite(n)) return NaN;
  const pct = typeof v === 'string' && v.includes('%') ? n : n <= 1 ? n * 100 : n;
  return Math.round(pct);
}
