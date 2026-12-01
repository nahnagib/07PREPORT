import type { Pool } from 'mysql2/promise';
import { buildWhereClause, lytdWindow, monthElapsedFraction, PEOPLE_TARGETS, SCOPE_MONTH, type Filters } from './filters';
import { performanceFigures } from './salesPeoplePerformance';

/**
 * Team-based sales hierarchy (2026-11-29): Salesperson -> Team Leader -> Manager -> Director, from fact_org_month (the
 * ETL's org_month: the Team Leader / Manager / Director of every team in every month, Sales_Target_Structure.xlsx).
 * docs/sales-targets-hierarchy-model.md.
 *
 *   Scope target   a person's teams at a level, month by month (point in time: a team that changes manager in July is
 *                  the old manager's Jan-Jun and the new one's Jul-Dec): the Salesperson rows of v_sales_targets only
 *                  (PEOPLE_TARGETS) -- never the hand-entered Director rows -- with the page's filters, prorated like the
 *                  Tachometer (completed months in full, the anchor month by its elapsed days).
 *   Scope actual   the sales of those teams in those months. A sale counts for the team of its seller's target rows that
 *                  month (fact_salesperson_team_month), else the document's own team.
 *   Own quota      the person's own Salesperson rows inside the scope (part of it, never on top): Scope = Own + Team excl. own.
 *   'Any'          every team the person holds any role on, each team once (a manager who also leads one of the teams).
 */

export const ROLE_LEVELS = ['Team Leader', 'Manager', 'Director'] as const;
export type RoleLevel = (typeof ROLE_LEVELS)[number];
const ROLE_COLUMN: Record<RoleLevel, 'leaderKey' | 'managerKey' | 'directorKey'> = {
  'Team Leader': 'leaderKey', Manager: 'managerKey', Director: 'directorKey',
};

export interface OrgMonthRow {
  yearMonth: string; teamKey: string; leaderKey: number | null; managerKey: number | null; directorKey: number | null;
  reportsToKey: number | null;
}
/** One amount per month (1-12), team and seller. */
export interface AmountRow { month: number; teamKey: string; personKey: number; amount: number }
export interface PersonInfo { name: string; status: string | null; leftMonth: string | null }

/** lastYear = the same period last year (1 Jan to the anchor's day), lastDecember = last December in full (January's MoM
 * baseline); both through LAST year's org (point in time). */
type Sum = { actual: number; target: number; fullYear: number; lastYear: number; lastDecember: number };
type Field = keyof Sum;
const zero = (): Sum => ({ actual: 0, target: 0, fullYear: 0, lastYear: 0, lastDecember: 0 });

function figures(s: Pick<Sum, 'actual' | 'target' | 'fullYear'>) {
  return { ...performanceFigures(s.actual, s.target), fullYearTarget: s.fullYear };
}

/** How much of month m's target is due by the anchor: 1 before the anchor month, the elapsed share in it, 0 after. */
function dueShare(month: number, anchor: Date) {
  const current = anchor.getUTCMonth() + 1;
  return month < current ? 1 : month === current ? monthElapsedFraction(anchor) : 0;
}

/** Last year's sales of the scope (2026-12-01, the People table's LY column): through last year's org, month by month. */
export interface LastYearInput {
  /** Last year's org months (fact_org_month). */
  orgMonths: OrgMonthRow[];
  /** Last year's sales from 1 Jan to the anchor's day last year, by month (1-12 of last year). */
  ytd: AmountRow[];
  /** Last December's sales in full (month = 12). */
  december: AmountRow[];
}

/**
 * The hierarchy of the anchor's year from already-fetched rows (pure: the unit tests call it directly).
 * `orgMonths` covers the year; `targets` and `actuals` are the year's Salesperson targets and YTD sales (actuals already
 * attributed to their team).
 */
export function buildHierarchy(anchor: Date, orgMonths: OrgMonthRow[], targets: AmountRow[], actuals: AmountRow[],
  people: Map<number, PersonInfo>, teamNames: Map<string, string>, lastYear?: LastYearInput,
  /** The full-year targets when they differ from `targets` (admin overrides: applyTargetOverrides). */
  fullYearTargets: AmountRow[] = targets) {
  const year = anchor.getUTCFullYear();
  const anchorMonth = `${year}-${String(anchor.getUTCMonth() + 1).padStart(2, '0')}`;
  const ymOf = (y: number, m: number) => `${y}-${String(m).padStart(2, '0')}`;
  const ym = (m: number) => ymOf(year, m);
  const org = new Map([...(lastYear?.orgMonths ?? []), ...orgMonths].map((o) => [`${o.yearMonth}|${o.teamKey}`, o]));
  const name = (k: number | null) => (k == null ? null : people.get(k)?.name ?? `Salesperson ${k}`);

  type TeamAcc = { teamKey: string; scope: Sum; own: Sum; isDirect: boolean; members: Map<number, Sum> };
  type LevelAcc = { months: Map<number, Sum>; teams: Map<string, TeamAcc>; scope: Sum; own: Sum };
  const acc = new Map<string, LevelAcc>(); // `${person}|${level}`
  const level = (person: number, lv: string) => {
    const id = `${person}|${lv}`;
    let a = acc.get(id);
    if (!a) { a = { months: new Map(), teams: new Map(), scope: zero(), own: zero() }; acc.set(id, a); }
    return a;
  };
  /** The people who own team `teamKey` in month `yearMonth`, with their levels (a person with two roles on the team gets
   * 'Any' once). */
  const owners = (yearMonth: string, teamKey: string) => {
    const o = org.get(`${yearMonth}|${teamKey}`);
    if (!o) return [];
    const out = new Map<number, { levels: RoleLevel[]; direct: boolean }>();
    for (const lv of ROLE_LEVELS) {
      const k = o[ROLE_COLUMN[lv]];
      if (k == null) continue;
      const e = out.get(k) ?? { levels: [], direct: o.reportsToKey === k };
      e.levels.push(lv);
      out.set(k, e);
    }
    return [...out].map(([person, e]) => ({ person, levels: [...e.levels, 'Any'], direct: e.direct }));
  };

  const add = (row: AmountRow, field: Field, amount: number) => {
    if (!amount) return;
    // last year's amounts roll up through last year's org; they are never a month of this year
    const lastYearField = field === 'lastYear' || field === 'lastDecember';
    for (const { person, levels, direct } of owners(lastYearField ? ymOf(year - 1, row.month) : ym(row.month), row.teamKey)) {
      for (const lv of levels) {
        // a role held only last year is no role this year: the person is listed for this year's roles only
        if (lastYearField && !acc.has(`${person}|${lv}`)) continue;
        const a = level(person, lv);
        if (!lastYearField) {
          const month = a.months.get(row.month) ?? zero();
          month[field] += amount; a.months.set(row.month, month);
        }
        a.scope[field] += amount;
        const team = a.teams.get(row.teamKey) ?? { teamKey: row.teamKey, scope: zero(), own: zero(), isDirect: false, members: new Map() };
        team.scope[field] += amount;
        // direct = the team reports straight to this person (no lower role in between) in the latest month it is theirs
        if (field === 'target' || field === 'fullYear') team.isDirect = direct;
        // last year is a scope total only: no member, own quota or month of this year comes from it
        if (!lastYearField) {
          const member = team.members.get(row.personKey) ?? zero();
          member[field] += amount; team.members.set(row.personKey, member);
          if (row.personKey === person) { a.own[field] += amount; team.own[field] += amount; }
        }
        a.teams.set(row.teamKey, team);
      }
    }
  };
  for (const t of [...fullYearTargets].sort((x, y) => x.month - y.month)) add(t, 'fullYear', t.amount);
  for (const t of [...targets].sort((x, y) => x.month - y.month)) add(t, 'target', t.amount * dueShare(t.month, anchor));
  for (const a of actuals) add(a, 'actual', a.amount);
  for (const a of lastYear?.ytd ?? []) add(a, 'lastYear', a.amount);
  for (const a of lastYear?.december ?? []) add(a, 'lastDecember', a.amount);

  // The team rows at the anchor month (else the team's latest month of the year): leader / manager / director names.
  const latestOrg = (teamKey: string) => org.get(`${anchorMonth}|${teamKey}`)
    ?? [...orgMonths].filter((o) => o.teamKey === teamKey && o.yearMonth <= `${year}-12`).sort((a, b) => b.yearMonth.localeCompare(a.yearMonth))[0];
  const roleHolders = new Map<number, string[]>();
  for (const id of acc.keys()) {
    const [person, lv] = id.split('|');
    if (lv !== 'Any') roleHolders.set(Number(person), [...(roleHolders.get(Number(person)) ?? []), lv]);
  }
  const roles = [...roleHolders].map(([person, levels]) => {
    const info = people.get(person);
    const levelView = (lv: string) => {
      const a = acc.get(`${person}|${lv}`)!;
      const teamExclOwn = { actual: a.scope.actual - a.own.actual, target: a.scope.target - a.own.target, fullYear: a.scope.fullYear - a.own.fullYear };
      return {
        level: lv,
        // this year's teams only (a team of last year's org that is not theirs this year adds its LY sales, not a team)
        teamCount: [...a.teams.values()].filter((t) => t.scope.fullYear || t.scope.target || t.scope.actual).length,
        lastYear: a.scope.lastYear, lastDecember: a.scope.lastDecember,
        scope: figures(a.scope), own: figures(a.own), teamExclOwn: figures(teamExclOwn),
        months: Array.from({ length: 12 }, (_, i) => i + 1).filter((m) => a.months.has(m)).map((m) => {
          const s = a.months.get(m)!;
          return { month: ym(m), actual: s.actual, target: s.fullYear };
        }),
        teams: [...a.teams.values()].filter((t) => t.scope.fullYear || t.scope.target || t.scope.actual).map((t) => {
          const o = latestOrg(t.teamKey);
          return {
            teamKey: t.teamKey, teamName: teamNames.get(t.teamKey) ?? t.teamKey, isDirect: t.isDirect,
            leaderKey: o?.leaderKey ?? null, leaderName: name(o?.leaderKey ?? null),
            managerKey: o?.managerKey ?? null, managerName: name(o?.managerKey ?? null),
            directorKey: o?.directorKey ?? null, directorName: name(o?.directorKey ?? null),
            ...figures(t.scope), own: figures(t.own),
            members: [...t.members].map(([k, s]) => ({ key: k, name: name(k)!, personStatus: people.get(k)?.status ?? null,
              leftMonth: people.get(k)?.leftMonth ?? null, ...figures(s) })).sort((x, y) => y.actual - x.actual || x.name.localeCompare(y.name)),
          };
        }).sort((x, y) => y.actual - x.actual || x.teamName.localeCompare(y.teamName)),
      };
    };
    const ordered = ROLE_LEVELS.filter((lv) => levels.includes(lv));
    return { key: person, name: name(person)!, personStatus: info?.status ?? null, leftMonth: info?.leftMonth ?? null,
      levels: ordered.map(levelView), any: levelView('Any') };
  }).sort((a, b) => ROLE_LEVELS.indexOf(b.levels.at(-1)!.level as RoleLevel) - ROLE_LEVELS.indexOf(a.levels.at(-1)!.level as RoleLevel)
    || a.name.localeCompare(b.name));

  // The org at the anchor month, for the Director -> Manager -> Team Leader -> Team breadcrumb.
  const teams = [...new Set(orgMonths.map((o) => o.teamKey))].map((k) => latestOrg(k)).filter((o): o is OrgMonthRow => !!o)
    .map((o) => ({ teamKey: o.teamKey, teamName: teamNames.get(o.teamKey) ?? o.teamKey, leaderKey: o.leaderKey, managerKey: o.managerKey,
      directorKey: o.directorKey, reportsToKey: o.reportsToKey }));
  return { anchorDate: anchor.toISOString().slice(0, 10), roles, teams };
}

export type SalesHierarchy = ReturnType<typeof buildHierarchy>;

const num = (v: unknown) => (v == null ? null : Number(v));

/**
 * Admin target overrides (salesperson_admin_profile.target_override_amount, an annual figure), exactly as the Tachometer
 * applies them (measures/tachometer.ts fetchMonthlyOverrideAmounts / monthCountForOpts): its target-to-date at a month
 * `current` = the completed months (override / 12 for EACH of them when the person has a target row in any of them) +
 * the current month (override / 12 only when they have a row in it). Each month goes to the team of their rows that
 * month (split like the rows), else of their nearest earlier month with rows, else the next one. Called once for the
 * anchor month (the YTD target) and once for December (the full-year target), so a role holder's scope row and the
 * Salesperson filter's scope pick (the Tachometer) show the same target.
 */
export function applyTargetOverrides(rows: AmountRow[], monthlyOverride: Map<number, number>, current = 12): AmountRow[] {
  const byPerson = new Map<number, AmountRow[]>();
  const out: AmountRow[] = [];
  for (const r of rows) {
    if (!monthlyOverride.has(r.personKey)) { out.push(r); continue; }
    byPerson.set(r.personKey, [...(byPerson.get(r.personKey) ?? []), r]);
  }
  for (const [personKey, own] of byPerson) {
    const monthly = monthlyOverride.get(personKey)!;
    const withRows = [...new Set(own.map((r) => r.month))].sort((a, b) => a - b);
    const completedWithRows = withRows.some((m) => m < current);
    for (let m = 1; m <= 12; m += 1) {
      // completed months: all of them as soon as one has a row; the current month and later: only a month with a row
      if (!(withRows.includes(m) || (m < current && completedWithRows))) continue;
      const source = withRows.includes(m) ? m : [...withRows].reverse().find((x) => x < m) ?? withRows.find((x) => x > m)!;
      const monthRows = own.filter((r) => r.month === source);
      const sum = monthRows.reduce((t, r) => t + r.amount, 0);
      for (const r of monthRows) out.push({ month: m, teamKey: r.teamKey, personKey, amount: monthly * (sum ? r.amount / sum : 1 / monthRows.length) });
    }
  }
  return out;
}

/** The hierarchy with the page's filters (the caller's role scope already applied; a Salesperson pick removed). */
export async function computeSalesHierarchy(pool: Pool, anchor: Date, filters: Filters): Promise<SalesHierarchy> {
  const year = anchor.getUTCFullYear();
  // the hierarchy is every role's scope: never narrowed to one pick (hierarchyFiltersFor drops the Salesperson filter)
  const targetWhere = buildWhereClause(filters, 'f', false, { monthExpr: SCOPE_MONTH.yearMonth('f') });
  const actualWhere = buildWhereClause(filters, 'f', true, { monthExpr: SCOPE_MONTH.dateKey('f') });
  const actualsSql = `SELECT MONTH(dd.Date) AS month, COALESCE(stm.SalesTeamKey, f.SalesTeamKey) AS teamKey, f.SalespersonKey AS personKey,
        SUM(f.value) AS amount
      FROM v_sales_lines f
      JOIN dim_date dd ON dd.DateKey = f.DateKey
      LEFT JOIN fact_salesperson_team_month stm ON stm.SalespersonKey = f.SalespersonKey AND stm.YearMonth = DATE_FORMAT(dd.Date, '%Y-%m')
      WHERE dd.Date BETWEEN ? AND ? AND ${actualWhere.clause}
      GROUP BY MONTH(dd.Date), COALESCE(stm.SalesTeamKey, f.SalesTeamKey), f.SalespersonKey`;
  const lyAnchor = lytdWindow(anchor).end.toISOString().slice(0, 10);
  const [[org], [targets], [actuals], [people], [teams], [lyYtd], [lyDecember], [overrides]] = await Promise.all([
    pool.query(`SELECT YearMonth AS yearMonth, SalesTeamKey AS teamKey, TeamLeaderKey AS leaderKey, ManagerKey AS managerKey,
        DirectorKey AS directorKey, ReportsToKey AS reportsToKey
      FROM fact_org_month WHERE YearMonth BETWEEN ? AND ?`, [`${year - 1}-01`, `${year}-12`]),
    pool.query(`SELECT f.Month AS month, f.SalesTeamKey AS teamKey, f.SalespersonKey AS personKey, SUM(f.Target_Revenue) AS amount
      FROM v_sales_targets f
      WHERE f.Year = ? AND f.Month BETWEEN 1 AND 12 AND ${PEOPLE_TARGETS('f')} AND ${targetWhere.clause}
      GROUP BY f.Month, f.SalesTeamKey, f.SalespersonKey`, [year, ...targetWhere.params]),
    pool.query(actualsSql, [`${year}-01-01`, anchor.toISOString().slice(0, 10), ...actualWhere.params]),
    pool.query(`SELECT ds.SalespersonKey AS personKey, COALESCE(sap.admin_name_override, ds.salesperson) AS name, ds.status,
        ds.left_month AS leftMonth
      FROM dim_salesperson ds LEFT JOIN salesperson_admin_profile sap ON sap.salesperson_key = ds.SalespersonKey`),
    pool.query(`SELECT dst.SalesTeamKey AS teamKey, COALESCE(stap.team_name_override, dst.SalesTeam) AS name
      FROM dim_sales_team dst LEFT JOIN sales_team_admin_profile stap ON stap.sales_team_key = dst.SalesTeamKey`),
    pool.query(actualsSql, [`${year - 1}-01-01`, lyAnchor, ...actualWhere.params]),
    pool.query(actualsSql, [`${year - 1}-12-01`, `${year - 1}-12-31`, ...actualWhere.params]),
    pool.query(`SELECT salesperson_key AS personKey, target_override_amount AS amount FROM salesperson_admin_profile
      WHERE target_override_amount IS NOT NULL`),
  ]);
  const amounts = (rows: unknown) => (rows as Record<string, unknown>[]).map((r) => ({
    month: Number(r.month), teamKey: String(r.teamKey ?? '-1'), personKey: Number(r.personKey), amount: Number(r.amount) }));
  const monthlyOverride = new Map((overrides as Record<string, unknown>[]).map((o) => [Number(o.personKey), Number(o.amount) / 12]));
  const orgRows = (org as Record<string, unknown>[]).map((o) => ({ yearMonth: String(o.yearMonth), teamKey: String(o.teamKey),
    leaderKey: num(o.leaderKey), managerKey: num(o.managerKey), directorKey: num(o.directorKey), reportsToKey: num(o.reportsToKey) }));
  return buildHierarchy(anchor,
    orgRows.filter((o) => o.yearMonth >= `${year}-01`),
    applyTargetOverrides(amounts(targets), monthlyOverride, anchor.getUTCMonth() + 1),
    amounts(actuals),
    new Map((people as Record<string, unknown>[]).map((p) => [Number(p.personKey),
      { name: String(p.name), status: p.status == null ? null : String(p.status), leftMonth: p.leftMonth == null ? null : String(p.leftMonth) }])),
    new Map((teams as Record<string, unknown>[]).map((t) => [String(t.teamKey), String(t.name)])),
    { orgMonths: orgRows.filter((o) => o.yearMonth < `${year}-01`), ytd: amounts(lyYtd), december: amounts(lyDecember) },
    // the full-year target: every month of the year (the Tachometer's fullPeriodTarget), so current = 13
    applyTargetOverrides(amounts(targets), monthlyOverride, 13));
}
