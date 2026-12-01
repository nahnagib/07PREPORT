/**
 * Tachometer filter model, date-window logic, and the Salesperson RBAC lock.
 *
 * Ported 1:1 from data/warehouse/measures/filters.py (the validated Python reference).
 *
 * Filter -> warehouse dimension mapping (confirmed against the real SalesModel_OneOutput.xlsx
 * export and the loaded schema, not assumed from names):
 *
 *   Business Unit / Company   -> dim_company.company_key        (Tika, Majaal)
 *   Customer Group            -> dim_segment.segment_key        (NOT a "customer" table -- see
 *                                                                  note below)
 *   Distribution Channel      -> dim_distribution_channel.channel_key
 *   Branch                    -> dim_sales_team.sales_team_key  (see note below)
 *   Sales Person              -> dim_salesperson.salesperson_key
 *   POS                       -> NOT WIRED. Confirmed unused in the real data -- see note below.
 *
 * Customer Group -> dim_segment, not dim_customer.CustomerSegment
 * ------------------------------------------------------------------
 * dim_customer.CustomerSegment only ever takes 'B2B'/'B2C'/'Unknown' in the real export (12,094 /
 * 1,843 / 80 of 14,017 customers) -- no 'Corporate' or 'Internal Company' value exists there. The
 * manual's four groups are backed by dim_segment/segment_key instead: B2B (1), B2C (2), Backoffice
 * (3), Inter Company (4), Unknown (5) -- "Backoffice"/"Inter Company" are the same two groups the
 * manual labels "Corporate"/"Internal Company" under different internal names. segment_key is
 * what every fact table's filter column actually uses; the label mapping belongs at the
 * presentation layer.
 *
 * Branch -> dim_sales_team, not a separate Branch/Location dimension
 * ----------------------------------------------------------------------
 * There is no standalone Branch/Location table anywhere in the export. dim_sales_team already
 * carries one row per physical team/branch combination (28 rows, each with a city).
 *
 * POS -> confirmed inactive, not wired
 * ----------------------------------------
 * Searched every column header across all 28 sheets in the real export; nothing POS-related
 * exists. Matches the manual's own "Inactive (not used)" note. No POS filter is implemented.
 */

// Multi-select: each field is an array of selected keys. An empty/undefined array means "no
// restriction on this dimension" (matches the old null/undefined single-value behavior). Multiple
// values within one field are OR'd together (IN (...)); different fields are AND'd together.
export interface Filters {
  companyKeys?: number[]; // Business Unit / Company
  segmentKeys?: number[]; // Customer Group (see module docstring)
  channelKeys?: number[]; // Distribution Channel
  salesTeamKeys?: string[]; // Branch
  salespersonKeys?: number[]; // Sales Person
  /** Customer -- only honored by queries that opt in via buildWhereClause's `supportsCustomer`
   * (v_sales_lines-grain sales measures); v_sales_targets and the CRM facts have no CustomerKey. */
  customerKeys?: number[];
  /** Role scope (2026-12-01): the SalespersonKeys of Team Leaders / Managers / Directors picked in the Salesperson filter
   * as their whole scope -- every row of the teams they hold a role on, point in time (fact_org_month), the same rule
   * as the Salesforce Performance hierarchy (measures/salesHierarchy.ts). OR-ed with salespersonKeys (a pick list). */
  scopeKeys?: number[];
}

export const EMPTY_FILTERS: Filters = {};

// Column name each Filters field maps to on v_sales_lines / v_sales_orders / v_sales_targets --
// all these tables use identical column names for these five, so one clause-builder works for all.
const FILTER_COLUMNS: Record<Exclude<keyof Filters, 'scopeKeys'>, string> = {
  companyKeys: 'CompanyKey',
  segmentKeys: 'SegmentKey',
  channelKeys: 'ChannelKey',
  salesTeamKeys: 'SalesTeamKey',
  salespersonKeys: 'SalespersonKey',
  customerKeys: 'CustomerKey',
};

/**
 * Admin-override reclassification (Reports/Dashboards Honor Admin Salesperson Overrides,
 * 2026-09) -- salesperson_admin_profile.segment_key_override/channel_key_override/
 * sales_team_key_override let an admin reassign a salesperson's segment/channel/sales-team.
 * Reversed a previously-documented "annotations only, never feeds a measure" invariant on
 * explicit request: these three expressions make EVERY filter/GROUP BY on segmentKeys/
 * channelKeys/salesTeamKeys (via buildWhereClause/buildCrmWhereClause below) resolve each row's
 * *effective* value through that row's own SalespersonKey first, falling back to the row's real
 * column -- so a salesperson's revenue/target moves into their overridden bucket everywhere it's
 * aggregated (team/segment/company totals included), without any per-measure-file change: SQL
 * aggregation already sums from the row level up, so there is no separate org-chart traversal to
 * build. CompanyKey is deliberately NOT given an effective-expression -- no override column exists
 * for it (accepted, confirmed gap, not a missing phase), so Company totals keep using each row's
 * real CompanyKey unconditionally.
 *
 * A correlated subquery (not a JOIN) is used deliberately so no caller's FROM/JOIN clause needs to
 * change -- salesperson_admin_profile is PK-keyed on salesperson_key and small (one row per
 * salesperson), so this is a cheap indexed point lookup per distinct SalespersonKey value.
 */
export function effectiveSegmentExpr(tableAlias = ''): string {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  return `COALESCE(
    (SELECT sap.segment_key_override FROM salesperson_admin_profile sap WHERE sap.salesperson_key = ${prefix}SalespersonKey),
    ${prefix}SegmentKey
  )`;
}

export function effectiveSalesTeamExpr(tableAlias = ''): string {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  return `COALESCE(
    (SELECT sap.sales_team_key_override FROM salesperson_admin_profile sap WHERE sap.salesperson_key = ${prefix}SalespersonKey),
    ${prefix}SalesTeamKey
  )`;
}

/**
 * Distribution Channel inference for ChannelKey=-1 ("Unknown"; code 1 before the 2026-10 rebuild) rows -- BI Report Enhancement
 * Brief Tasks #3/#4 ("Unknown Sales" allocation), confirmed against the live warehouse rather
 * than assumed:
 *
 *   - ChannelKey=1 covers 19,748 of 67,294 v_sales_documents rows -- 24.3% of all revenue ($122.4M).
 *   - CustomerKey is NULL on every one of them, so per-customer purchase history (the most
 *     reliable real-world signal) can't be used.
 *   - SegmentKey (Customer Group) IS populated on 98.9% of them, and cross-tabbing the rows
 *     that already have both a known Channel and a known Segment gives a clear majority-vote
 *     correlation:
 *
 *       Segment          Retail   Projects   Wholesales   Majority
 *       B2C (2)           79.1%      9.5%       11.3%     Retail (3)
 *       Backoffice (3)    87.1%      0.0%       12.9%     Retail (3)
 *       B2B (1)            1.4%     87.1%       11.5%     Projects (2)
 *       Inter Company (4)  0.0%     89.3%       10.7%     Projects (2)
 *
 * Rows where Segment is ALSO Unknown (SegmentKey -1, formerly 5; ~221 of the 19,748) have no signal at all
 * -- forcing a guess there would be fabricating data, so they're left at ChannelKey=-1 rather
 * than defaulted into any bucket.
 *
 * This is a majority-vote approximation, not a certainty (e.g. ~21% of B2C's Unknown-channel
 * rows are not actually Retail) -- confirmed acceptable with the business as a query-time
 * inference rather than a warehouse rewrite specifically so it stays reversible: it never
 * touches the stored ChannelKey/SegmentKey values, only how a channelKeys filter selects rows,
 * so the rule can be revised or dropped by editing this one expression.
 *
 * An explicit admin channel_key_override wins outright over all of the above (COALESCE short-
 * circuits before the CASE ever runs). The Unknown-channel inference itself falls back to the
 * row's *effective* segment (effectiveSegmentExpr), not the raw one -- otherwise a salesperson
 * reclassified into a different segment would show Unknown-channel rows inferred from their OLD
 * segment, visibly disagreeing with their own segment-grouped total in the same UI.
 */
export function effectiveChannelExpr(tableAlias = ''): string {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  return `COALESCE(
    (SELECT sap.channel_key_override FROM salesperson_admin_profile sap WHERE sap.salesperson_key = ${prefix}SalespersonKey),
    CASE
      WHEN ${prefix}ChannelKey <> -1 THEN ${prefix}ChannelKey
      WHEN ${effectiveSegmentExpr(tableAlias)} IN (2, 3) THEN 3
      WHEN ${effectiveSegmentExpr(tableAlias)} IN (1, 4) THEN 2
      ELSE -1
    END
  )`;
}

/**
 * Build a parametrized SQL WHERE fragment (without the leading 'WHERE') and its params.
 *
 * Returns ("1=1", []) if no filters are set, so callers can always do
 * `WHERE ${dateClause} AND ${filterClause}` without special-casing "no filters".
 */
// Fields whose raw column is replaced by an admin-override-aware expression (see the three
// effective*Expr functions above) -- companyKeys/salespersonKeys have no override concept and
// always resolve to their plain column.
// eslint-disable-next-line no-unused-vars -- parameter names of a function type (the base rule misreads them)
const OVERRIDE_EXPR: Partial<Record<keyof Filters, (alias: string) => string>> = {
  segmentKeys: effectiveSegmentExpr,
  channelKeys: effectiveChannelExpr,
  salesTeamKeys: effectiveSalesTeamExpr,
};

/**
 * Target rows by level (2026-11-17). sales_targets.xlsx rows are TargetLevel = Salesperson, one per salesperson; a
 * `TargetLevel = Director` row is a B2B / B2C Director's own target (the director's SalespersonKey, SalesSegment B2B /
 * B2C, = the sum of that segment's Salesperson rows). Every company, segment, company-unit and team total -- and every
 * person's own target -- sums PEOPLE_TARGETS (Salesperson rows ONLY), so the company target never counts a director;
 * only the director people of Salesforce Performance read DIRECTOR_TARGETS.
 */
export const PEOPLE_TARGETS = (alias: string) => `LOWER(TRIM(COALESCE(${alias}.TargetLevel, ''))) = 'salesperson'`;
export const DIRECTOR_TARGETS = (alias: string) => `LOWER(TRIM(COALESCE(${alias}.TargetLevel, ''))) = 'director'`;

export function buildWhereClause(
  filters: Filters,
  tableAlias = '',
  supportsCustomer = false,
  options: { monthExpr?: string } = {},
): { clause: string; params: Array<string | number> } {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  const scope = filters.scopeKeys?.length ? scopeClause(filters.scopeKeys, tableAlias, options.monthExpr) : null;
  (Object.keys(FILTER_COLUMNS) as Array<Exclude<keyof Filters, 'scopeKeys'>>).forEach((field) => {
    if (field === 'customerKeys' && !supportsCustomer) return;
    if (field === 'salespersonKeys' && scope) {
      // the Salesperson filter is one pick list: picked people OR picked scopes
      const picked = filters.salespersonKeys ?? [];
      clauses.push(picked.length ? `(${prefix}SalespersonKey IN (${picked.map(() => '?').join(', ')}) OR ${scope.clause})` : scope.clause);
      params.push(...picked, ...scope.params);
      return;
    }
    const values = filters[field];
    if (values && values.length > 0) {
      const placeholders = values.map(() => '?').join(', ');
      // segmentKeys/channelKeys/salesTeamKeys filter against the effective (override-aware) value,
      // not the raw column, so a reclassified salesperson's revenue matches the bucket they were
      // moved into rather than their original ETL value. See OVERRIDE_EXPR/effective*Expr above.
      const overrideFn = OVERRIDE_EXPR[field];
      const column = overrideFn ? overrideFn(tableAlias) : `${prefix}${FILTER_COLUMNS[field]}`;
      clauses.push(`${column} IN (${placeholders})`);
      params.push(...values);
    }
  });

  if (clauses.length === 0) {
    return { clause: '1=1', params: [] };
  }
  return { clause: clauses.join(' AND '), params };
}

/** 'YYYY-MM' of a fact row, for the point-in-time role scope: from a YYYYMMDD DateKey, or from Year + Month. */
export const SCOPE_MONTH = {
  dateKey: (alias: string) => `CONCAT(LEFT(${alias}.DateKey, 4), '-', SUBSTRING(${alias}.DateKey, 5, 2))`,
  yearMonth: (alias: string) => `CONCAT(${alias}.Year, '-', LPAD(${alias}.Month, 2, '0'))`,
};

/**
 * The rows of the teams a role holder owns (2026-12-01): a row counts when, in its month, its team is led / managed /
 * directed by one of `keys` (fact_org_month). The row's team is its seller's team that month
 * (fact_salesperson_team_month), else the document's own team -- the same attribution as the Salesforce Performance
 * hierarchy, so a Manager picked in the Salesperson filter shows the figures of their People row. `monthExpr` = the row's
 * 'YYYY-MM' (SCOPE_MONTH); without it (facts with other date columns: CRM, NPS, ...) a row counts when its team is in
 * the scope in any month of the org history.
 */
export function scopeClause(keys: number[], tableAlias = '', monthExpr?: string): { clause: string; params: number[] } {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  const list = keys.map(() => '?').join(', ');
  const clause = `EXISTS (SELECT 1 FROM fact_org_month som
    WHERE (som.TeamLeaderKey IN (${list}) OR som.ManagerKey IN (${list}) OR som.DirectorKey IN (${list}))
      ${monthExpr ? `AND som.YearMonth = ${monthExpr}` : ''}
      AND som.SalesTeamKey = COALESCE((SELECT sstm.SalesTeamKey FROM fact_salesperson_team_month sstm
        WHERE sstm.SalespersonKey = ${prefix}SalespersonKey AND sstm.YearMonth = som.YearMonth), ${prefix}SalesTeamKey))`;
  return { clause, params: [...keys, ...keys, ...keys] };
}

/**
 * Same as buildWhereClause, but omits channelKeys -- v_sales_leads/v_sales_opportunities/v_sales_deliveries (the
 * CRM/pipeline facts) have no ChannelKey column at all (CRM records aren't tied to a distribution
 * channel in Odoo, confirmed via SHOW COLUMNS against the live warehouse). Using the regular
 * buildWhereClause against those tables would emit a `ChannelKey IN (...)` clause that fails with
 * an unknown-column error. v_sales_documents (the quotation/order funnel fact) DOES carry ChannelKey, so
 * it keeps using buildWhereClause unchanged -- only the pure Lead/Opportunity/Delivery-grain
 * queries in measures/pipelineHealth.ts, pipelineTrend.ts and activityMomentum.ts use this.
 */
export function buildCrmWhereClause(
  filters: Filters,
  tableAlias = '',
): { clause: string; params: Array<string | number> } {
  // eslint-disable-next-line no-unused-vars -- channelKeys is dropped on purpose (the CRM facts have no ChannelKey)
  const { channelKeys, ...crmFilters } = filters;
  return buildWhereClause(crmFilters, tableAlias);
}

/**
 * Opportunity STATUS -- the outcome (OpportunityStatus, migration 0063), never the kanban stage:
 *   Pending  open / in progress (Odoo won_status 'pending', active), whatever its stage
 *   Won      Odoo Won button (won_status 'won')
 *   Lost     Odoo Lost button (won_status 'lost': archived, probability 0) -- it KEEPS its old stage
 *   Archived archived without being marked Lost -- no outcome, left out of every figure
 * Derived by the ETL (data/etl/src/sales_pipeline/crm/crm_status_classifier.py); stage names are never read, so the
 * custom "Won" / "Lost" stages can be removed in Odoo. IsWon / IsLost / IsOpen are the same status as flags.
 */
export const OPPORTUNITY_STATUSES = ['Won', 'Lost', 'Pending'] as const;
export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number];

/** Open pipeline only (status Pending). Every stage-based visual uses this: a lost deal leaves its old stage. */
export function openOpportunityClause(alias: string): string {
  const prefix = alias ? `${alias}.` : '';
  return `${prefix}OpportunityStatus = 'Pending'`;
}

/** Every opportunity with an outcome or still open (Pending / Won / Lost): Archived-but-not-lost records are dropped. */
export function notArchivedClause(alias: string): string {
  const prefix = alias ? `${alias}.` : '';
  return `${prefix}OpportunityStatus IN ('Pending', 'Won', 'Lost')`;
}

/**
 * Pending + Won (neither Lost nor Archived) -- for widgets that are not about the outcome, such as the opportunity-creation
 * trend. Do NOT apply it to widgets that ARE about lost deals (#Lost, Lost Deals Ratio, Lost by Reason).
 */
export function excludeLostClause(alias: string): string {
  const prefix = alias ? `${alias}.` : '';
  return `${prefix}OpportunityStatus IN ('Pending', 'Won')`;
}

/**
 * v_sales_documents counterpart of excludeLostClause: a cancelled document (Odoo sale.order state 'cancel') is not
 * pipeline, so it is left out of the pipeline quotation/sales-order series, values and funnel lists (decision of
 * 2026-10-04; it deliberately changes the legacy figure -- see docs/regression_report_2026-10-04.md, section 9).
 * NOT applied to the Quotation Rate KPIs: "lost" IS a cancelled real quotation there, so they need those rows.
 */
export function excludeCancelledDocumentsClause(alias: string): string {
  const prefix = alias ? `${alias}.` : '';
  return `COALESCE(${prefix}OrderState, '') <> 'cancel'`;
}

// ---------------------------------------------------------------------------
// Salesperson RBAC lock (role_tier = 'SALESPERSON')
// ---------------------------------------------------------------------------

export interface UserContext {
  roleCode: string;
  salespersonKey?: number | null;
  /** Business role id (roles.role_id) and its role_data_scope rules -- optional so existing
   * UserContext literals across the test suite keep compiling/behaving unchanged; absent/empty
   * means "no role-level data scope restriction," same as today. */
  roleId?: number | null;
  dataScopeRules?: DataScopeRule[];
}

export class SalespersonLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SalespersonLockError';
  }
}

/**
 * Enforce the manual's rule: "For sales users, all filters are locked except the assigned
 * salesperson. Each salesperson sees only their own data."
 *
 * Behavior for a SALESPERSON-tier user:
 *   - companyKeys/segmentKeys/channelKeys/salesTeamKeys are forced to empty (unlocked filters are
 *     meaningless once salespersonKeys pins the result to one person's own records; forcing them
 *     off rather than silently intersecting them avoids a UI bug where a stale Company selection
 *     makes a salesperson's own dashboard show zero rows).
 *   - salespersonKeys is forced to [the user's own dim_salesperson key] from app_user, regardless
 *     of whatever was passed in. If the caller explicitly passed a *different* salespersonKey, that
 *     is treated as a bug/attempted scope escape and throws rather than silently overriding it.
 *
 * Any other roleCode is returned unchanged -- this function only ever restricts, never expands, a
 * caller's filters.
 */
export function applySalespersonLock(filters: Filters, user: UserContext): Filters {
  if (user.roleCode !== 'SALESPERSON') {
    return filters;
  }

  if (user.salespersonKey === null || user.salespersonKey === undefined) {
    throw new SalespersonLockError(
      'User has SALESPERSON role but no salespersonKey on app_user -- cannot scope any query. ' +
        'This is a data setup problem (app_user row is missing salesperson_key), not something ' +
        'to default around.',
    );
  }

  const requestedOtherKey = (filters.salespersonKeys ?? []).find((k) => k !== user.salespersonKey);
  if (requestedOtherKey !== undefined) {
    throw new SalespersonLockError(
      `SALESPERSON-tier user (salespersonKey=${user.salespersonKey}) requested data for a ` +
        `different salespersonKey=${requestedOtherKey}. Refusing rather than silently ` +
        `redirecting or silently honoring it.`,
    );
  }

  return {
    companyKeys: [],
    segmentKeys: [],
    channelKeys: [],
    salesTeamKeys: [],
    salespersonKeys: [user.salespersonKey],
    customerKeys: filters.customerKeys,
  };
}

// ---------------------------------------------------------------------------
// Generic role-based data scope (role_data_scope table)
// ---------------------------------------------------------------------------

/** One RESOLVED allowed (dimension, value) pair: what applyRoleDataScope and the filter-option lists enforce. `value`
 * is always the stringified filter key -- e.g. `{ dimension: 'segmentKeys', value: '1' }` for Customer Group = B2B.
 * Built per request from the role's stored rules by resolveRoleScope below. */
export interface DataScopeRule {
  dimension: keyof Filters;
  value: string;
}

export class DataScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DataScopeError';
  }
}

/**
 * Role data scope as an admin defines it (2026-10-15; several rules per dimension since 2026-10-21, migration 0056),
 * stored in role_data_scope: one row per value, the rows of one rule sharing (role, dimension, rule_no) and operator.
 *   in      "is any of"  -- the role sees ONLY these values;
 *   not_in  "is none of" -- the role sees everything EXCEPT these values.
 * Every rule applies (AND) -- rules on different dimensions and rules on the same dimension alike; within one rule
 * the values are OR'd. A dimension without a rule is unrestricted.
 */
export type ScopeOperator = 'in' | 'not_in';
export const SCOPE_OPERATORS: readonly ScopeOperator[] = ['in', 'not_in'];
export type ScopeDimension = Exclude<keyof Filters, 'customerKeys' | 'scopeKeys'>;
export const SCOPE_DIMENSIONS: readonly ScopeDimension[] = ['companyKeys', 'segmentKeys', 'channelKeys', 'salesTeamKeys', 'salespersonKeys'];

export interface RoleScopeRule {
  dimension: ScopeDimension;
  /** Numbers the rules of one role + dimension (1, 2, ...); rows from before migration 0056 are all rule 1. */
  ruleNo: number;
  operator: ScopeOperator;
  values: string[];
}

/**
 * A value no dimension key can have: the allowed set of a rule that leaves nothing (e.g. "is none of" every current
 * value). Without it an empty allowed set would read as "no rule" -- unrestricted -- the opposite of what the admin
 * asked for; with it every query matches nothing and every filter dropdown is empty.
 */
export function scopeNoMatchValue(dimension: keyof Filters): string {
  return dimension === 'salesTeamKeys' ? '__no_scope_match__' : '-2147483648';
}

/** The stored role_data_scope rows of one role grouped into rules: one rule per (dimension, rule_no), its values in row
 * order, rules ordered by dimension (first appearance) then rule_no. Rows from before migration 0044 have no operator
 * ("in"), rows from before 0056 no rule_no (rule 1) -- exactly the old one-rule-per-dimension reading. */
export function groupScopeRows(rows: { dimension: string; rule_no?: number | string | null; operator?: string | null; value: string }[]): RoleScopeRule[] {
  const byRule = new Map<string, RoleScopeRule>();
  const dimensionOrder: ScopeDimension[] = [];
  for (const r of rows) {
    const dimension = r.dimension as ScopeDimension;
    if (!SCOPE_DIMENSIONS.includes(dimension)) continue;
    const ruleNo = Number(r.rule_no ?? 1) || 1;
    const operator: ScopeOperator = r.operator === 'not_in' ? 'not_in' : 'in';
    const key = `${dimension}:${ruleNo}`;
    const rule = byRule.get(key);
    if (!dimensionOrder.includes(dimension)) dimensionOrder.push(dimension);
    if (!rule) byRule.set(key, { dimension, ruleNo, operator, values: [String(r.value)] });
    else {
      // mixed operators within one rule cannot be saved (a rule is always replaced whole); if they ever exist, the
      // exclusion wins -- the stricter reading for "not_in", and an "in" row still restricts below
      if (operator === 'not_in') rule.operator = 'not_in';
      if (!rule.values.includes(String(r.value))) rule.values.push(String(r.value));
    }
  }
  return [...byRule.values()].sort(
    (a, b) => dimensionOrder.indexOf(a.dimension) - dimensionOrder.indexOf(b.dimension) || a.ruleNo - b.ruleNo,
  );
}

/**
 * The values one dimension's rules allow together (AND): the values every "in" rule lists, minus every value a
 * "not_in" rule excludes. With no "in" rule the starting set is `domain` -- every CURRENT key of the dimension (its
 * dim_* table, the -1 Unknown / Unassigned member included). `domain` is only read when the dimension has no "in"
 * rule. A single rule resolves exactly as before 0056. Pure.
 */
export function combineDimensionRules(rules: Pick<RoleScopeRule, 'operator' | 'values'>[], domain: string[] | undefined): string[] {
  const inRules = rules.filter((r) => r.operator === 'in');
  const excluded = new Set(rules.filter((r) => r.operator === 'not_in').flatMap((r) => r.values.map(String)));
  let allowed: string[];
  if (inRules.length > 0) {
    allowed = [...new Set(inRules[0].values.map(String))];
    for (const rule of inRules.slice(1)) {
      const these = new Set(rule.values.map(String));
      allowed = allowed.filter((v) => these.has(v));
    }
  } else {
    allowed = [...new Set((domain ?? []).map(String))];
  }
  return allowed.filter((v) => !excluded.has(v));
}

/** The dimensions whose rules need `domain` to resolve: at least one rule, none of them "in". */
export function dimensionsNeedingDomain(rules: RoleScopeRule[]): ScopeDimension[] {
  const out: ScopeDimension[] = [];
  for (const d of SCOPE_DIMENSIONS) {
    const own = rules.filter((r) => r.dimension === d);
    if (own.length > 0 && own.every((r) => r.operator === 'not_in')) out.push(d);
  }
  return out;
}

/**
 * The allowed values per dimension, resolved from the role's rules (combineDimensionRules: every rule of a dimension
 * applies) against `domain` (see dimensionsNeedingDomain). Resolved on every request, never at save time, so a value
 * added later (a new company) is visible under "is none of" automatically. Unassigned rows carry the -1 member in
 * every fact (no NULL keys: checked on the warehouse 2026-10-15), so they stay visible under "is none of" unless -1
 * itself is excluded. A dimension whose rules leave nothing resolves to the no-match value, never to "unrestricted".
 */
export function resolveRoleScope(rules: RoleScopeRule[], domain: Partial<Record<ScopeDimension, string[]>>): DataScopeRule[] {
  const out: DataScopeRule[] = [];
  const dimensions = [...new Set(rules.map((r) => r.dimension))];
  for (const dimension of dimensions) {
    let allowed = combineDimensionRules(rules.filter((r) => r.dimension === dimension), domain[dimension]);
    if (allowed.length === 0) allowed = [scopeNoMatchValue(dimension)];
    for (const value of allowed) out.push({ dimension, value });
  }
  return out;
}

/** salesTeamKeys is the one Filters field that's string-typed; every other field is numeric. */
function castScopeValue(dimension: keyof Filters, value: string): string | number {
  return dimension === 'salesTeamKeys' ? value : Number(value);
}

/**
 * Generalized version of applySalespersonLock: `rules` are the role's RESOLVED allowed values (resolveRoleScope --
 * however many rules a dimension has, they arrive here already combined into one allowed set), grouped here into an
 * "allowed set" per dimension. For each
 * dimension that has rules:
 *   - if the caller didn't request that dimension at all, force it to the allowed set (same "force
 *     rather than leave unrestricted" behavior as the salesperson lock);
 *   - if the caller did request specific values, intersect with the allowed set -- a caller may
 *     narrow further (e.g. a B2B Director filtering down to one branch within B2B), but requesting
 *     a value entirely outside the allowed set is a scope-escape attempt and throws, exactly like
 *     applySalespersonLock does for a mismatched salespersonKey, rather than silently dropping it.
 *
 * A dimension with no rules for this role passes through untouched. No rules at all (the common
 * case today) returns filters unchanged. This only ever restricts, never expands, a caller's
 * filters -- same contract as applySalespersonLock.
 */
export function applyRoleDataScope(filters: Filters, rules: DataScopeRule[]): Filters {
  if (!rules || rules.length === 0) {
    return filters;
  }

  const allowedByDimension = new Map<keyof Filters, DataScopeRule[]>();
  for (const rule of rules) {
    const existing = allowedByDimension.get(rule.dimension);
    if (existing) existing.push(rule);
    else allowedByDimension.set(rule.dimension, [rule]);
  }

  const result: Filters = { ...filters };

  for (const [dimension, dimensionRules] of allowedByDimension) {
    const allowed = dimensionRules.map((r) => castScopeValue(dimension, r.value));
    const requested = filters[dimension] as Array<string | number> | undefined;

    if (!requested || requested.length === 0) {
      (result[dimension] as Array<string | number>) = allowed;
      continue;
    }

    const intersected = requested.filter((v) => allowed.includes(v));
    if (intersected.length === 0) {
      throw new DataScopeError(
        `Requested ${dimension}=[${requested.join(', ')}] is outside this role's permitted data scope ` +
          `(${dimension} restricted to [${allowed.join(', ')}]).`,
      );
    }
    (result[dimension] as Array<string | number>) = intersected;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Date windows: MTD / YTD / LMTD / LYTD / FLM / FLY
//
// All dates are represented as plain `Date` objects at UTC midnight to avoid timezone drift --
// callers should construct anchors via `dateOnlyUTC(y, m, d)` below rather than `new Date()`
// directly.
// ---------------------------------------------------------------------------

export interface DateWindow {
  start: Date;
  end: Date;
}

export function dateOnlyUTC(year: number, month1to12: number, day: number): Date {
  return new Date(Date.UTC(year, month1to12 - 1, day));
}

function daysInMonth(year: number, month1to12: number): number {
  // Day 0 of the next month = last day of this month.
  return new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
}

/** Month-to-Date: start of the selected month through the selected date (inclusive). */
export function mtdWindow(anchor: Date): DateWindow {
  const y = anchor.getUTCFullYear();
  const m = anchor.getUTCMonth() + 1;
  return { start: dateOnlyUTC(y, m, 1), end: anchor };
}

/** Today as a date-only UTC value. */
export function todayUTC(): Date {
  const now = new Date();
  return dateOnlyUTC(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate());
}

/**
 * Anchor for the Pipeline pages (Full Pipeline, Pipeline Trend, Activity Momentum), which are
 * strictly current-year YTD (Jan 1 of the CURRENT year through today). Any missing/invalid anchor,
 * any anchor from a previous year and any future anchor falls back to today, so a stale client or a
 * hand-built URL can never pull prior-year data. Computed from the clock on every call -- nothing
 * is hardcoded to a year, so it rolls over on Jan 1 by itself.
 */
export function parsePipelineAnchor(raw: unknown): Date {
  const today = todayUTC();
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return today;
  const [y, m, d] = raw.split('-').map(Number);
  const parsed = dateOnlyUTC(y, m, d);
  if (Number.isNaN(parsed.getTime()) || parsed.getUTCFullYear() !== today.getUTCFullYear() || parsed > today) return today;
  return parsed;
}

/** Year-to-Date: start of the selected year through the selected date (inclusive). */
/** The `anchorDate` query parameter (YYYY-MM-DD) as a UTC date; anything else = today. The Tachometer's own rule, shared
 * with every page that must show the Tachometer's YTD figures (Receivables' Debt to YTD Sales %, 2026-11-15). */
export function parseAnchorDate(raw: unknown): Date {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const now = new Date();
    return dateOnlyUTC(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate());
  }
  const [y, m, d] = raw.split('-').map(Number);
  return dateOnlyUTC(y, m, d);
}

export function ytdWindow(anchor: Date): DateWindow {
  const y = anchor.getUTCFullYear();
  return { start: dateOnlyUTC(y, 1, 1), end: anchor };
}

/**
 * Same month/day, prior year. Feb 29 on a non-leap prior year falls back to Feb 28 -- the only
 * case this can't map 1:1, and this is the conventional resolution.
 */
function shiftOneYearBack(anchor: Date): Date {
  const y = anchor.getUTCFullYear() - 1;
  const m = anchor.getUTCMonth() + 1;
  const d = anchor.getUTCDate();
  if (m === 2 && d === 29 && daysInMonth(y, 2) < 29) {
    return dateOnlyUTC(y, 2, 28);
  }
  return dateOnlyUTC(y, m, d);
}

/**
 * LMTD and LFM, from one shared helper so Value and Volume (and every page) use the same ranges. "Last month" here is
 * the SAME month LAST YEAR, not the previous month. Anchor 13 Oct 2026:
 *   LMTD = 01 Oct 2025 -> 13 Oct 2025 (29 Feb -> 28 Feb when last year has none)
 *   LFM  = 01 Oct 2025 -> 31 Oct 2025 (the month's real last day: 28/29/30/31)
 * Ends are dates; the queries use `Date BETWEEN start AND end` on a DATE column, so the end day counts in full.
 */
export function lastYearMonthWindows(anchor: Date): { lmtd: DateWindow; lfm: DateWindow } {
  const sameDay = shiftOneYearBack(anchor);
  const y = sameDay.getUTCFullYear();
  const m = sameDay.getUTCMonth() + 1;
  const start = dateOnlyUTC(y, m, 1);
  return { lmtd: { start, end: sameDay }, lfm: { start, end: dateOnlyUTC(y, m, daysInMonth(y, m)) } };
}

/** Last-year MTD: same day-of-month/month window, one calendar year earlier. */
export function lmtdWindow(anchor: Date): DateWindow {
  return lastYearMonthWindows(anchor).lmtd;
}

/** Last-year YTD: same year-to-date window, one calendar year earlier. */
export function lytdWindow(anchor: Date): DateWindow {
  return ytdWindow(shiftOneYearBack(anchor));
}

/** Full Last Year: the entire calendar year before the selected date's year. */
export function flyWindow(anchor: Date): DateWindow {
  const y = anchor.getUTCFullYear() - 1;
  return { start: dateOnlyUTC(y, 1, 1), end: dateOnlyUTC(y, 12, 31) };
}

/**
 * Full Last Month (LFM): the whole SAME month LAST YEAR (13 Oct 2026 -> 01-31 Oct 2025). Until 2026-10-13 this was the
 * previous calendar month (Sep 2026), which is not what the MTD card's LFM means.
 */
export function flmWindow(anchor: Date): DateWindow {
  return lastYearMonthWindows(anchor).lfm;
}

// ---------------------------------------------------------------------------
// FY/FM Target-to-date proration (simple calendar-day method, confirmed with the project owner;
// the vendored pipeline has no existing proration logic for this).
// ---------------------------------------------------------------------------

/**
 * Fraction of the selected month elapsed as of the selected date (day_of_month / days_in_month).
 * Used to prorate a Full-Month Target down to a Month-to-Date target-to-date figure:
 *   MTD Target-to-date = FM Target * monthElapsedFraction(anchor)
 */
export function monthElapsedFraction(anchor: Date): number {
  const y = anchor.getUTCFullYear();
  const m = anchor.getUTCMonth() + 1;
  const d = anchor.getUTCDate();
  return d / daysInMonth(y, m);
}

export function prorateMtdTarget(
  fmTarget: number | null | undefined,
  anchor: Date,
): number | null {
  if (fmTarget === null || fmTarget === undefined) {
    return null;
  }
  return fmTarget * monthElapsedFraction(anchor);
}

/**
 * YTD Target-to-date = sum of FULL targets for months fully completed before the selected month,
 * plus the current (partial) month's target prorated by day-of-month.
 *
 * This deliberately does NOT divide the Full-Year Target by 365/366 and multiply by day-of-year --
 * fact_target_plan's monthly target figures are not uniform month to month (real data ranges from
 * roughly LYD 60K to LYD 1.8M per team per month), so a flat annual-ratio approach would misstate
 * a to-date figure for a business with seasonal monthly targets.
 */
export function prorateYtdTarget(
  completedMonthsTargetSum: number | null | undefined,
  fmTargetCurrentMonth: number | null | undefined,
  anchor: Date,
): number | null {
  if (
    (completedMonthsTargetSum === null || completedMonthsTargetSum === undefined) &&
    (fmTargetCurrentMonth === null || fmTargetCurrentMonth === undefined)
  ) {
    return null;
  }
  const completed = completedMonthsTargetSum ?? 0;
  const currentProrated = prorateMtdTarget(fmTargetCurrentMonth, anchor) ?? 0;
  return completed + currentProrated;
}
