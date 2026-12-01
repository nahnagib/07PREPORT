import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'mysql2/promise';
import { applyTargetOverrides, buildHierarchy, computeSalesHierarchy, type AmountRow, type OrgMonthRow } from '../salesHierarchy';
import { roleRows, scopePersonRow } from '../salesPeoplePerformance';

// Mirrors the real org: 63 leads MJ-BEN-BC-01 and sells in it, 34 manages two teams, TK-EST-BB changes manager in July
// (37 -> 38), MJ-DR-BC-01 has no leader or manager (rolls straight to 42), 53 is leader and manager of MJ-EST-BB,
// 9002 is a vacant seat, 25 left in August.
const ANCHOR = new Date('2026-03-15T00:00:00Z'); // Jan + Feb in full, March by 15/31
const months = Array.from({ length: 12 }, (_, i) => i + 1);
const ym = (m: number) => `2026-${String(m).padStart(2, '0')}`;
function team(teamKey: string, roles: { leaderKey?: number; managerKey?: number; directorKey: number }, only: number[] = months): OrgMonthRow[] {
  const { leaderKey = null, managerKey = null, directorKey } = roles;
  return only.map((m) => ({ yearMonth: ym(m), teamKey, leaderKey, managerKey, directorKey, reportsToKey: leaderKey ?? managerKey ?? directorKey }));
}
const ORG: OrgMonthRow[] = [
  ...team('MJ-BEN-BC-01', { leaderKey: 63, directorKey: 42 }),
  ...team('MJ-DR-BC-01', { directorKey: 42 }),
  ...team('TK-BEN-BC-05', { directorKey: 42 }),
  ...team('TK-WST-BB', { managerKey: 34, directorKey: 54 }),
  ...team('TK-CNT-BB', { managerKey: 34, directorKey: 54 }),
  ...team('TK-EST-BB', { managerKey: 37, directorKey: 54 }, [1, 2, 3, 4, 5, 6]),
  ...team('TK-EST-BB', { managerKey: 38, directorKey: 54 }, [7, 8, 9, 10, 11, 12]),
  ...team('MJ-EST-BB', { leaderKey: 53, managerKey: 53, directorKey: 54 }),
];
const SELLERS: [number, string, number, number[]][] = [
  [63, 'MJ-BEN-BC-01', 100, months], [19, 'MJ-BEN-BC-01', 200, months], [35, 'MJ-DR-BC-01', 800, months],
  [9002, 'TK-BEN-BC-05', 50, months], [34, 'TK-WST-BB', 300, months], [33, 'TK-WST-BB', 400, months], [71, 'TK-CNT-BB', 500, months],
  [37, 'TK-EST-BB', 600, months], [25, 'TK-EST-BB', 700, [1, 2, 3, 4, 5, 6, 7, 8]], [53, 'MJ-EST-BB', 900, months],
  [3, 'MJ-EST-BB', 1000, months],
];
const TARGETS: AmountRow[] = SELLERS.flatMap(([personKey, teamKey, amount, ms]) => ms.map((month) => ({ month, teamKey, personKey, amount })));
// YTD sales: everyone sold their monthly target in Jan and Feb, nothing yet in March; 63 also sold 10 outside her team
const ACTUALS: AmountRow[] = [
  ...TARGETS.filter((t) => t.month <= 2),
  { month: 2, teamKey: 'TK-WST-BB', personKey: 63, amount: 10 },
];
const PEOPLE = new Map([63, 19, 35, 9002, 34, 33, 71, 37, 38, 25, 53, 3, 42, 54].map((k) => [k,
  { name: `P${k}`, status: k === 25 ? 'Left' : 'Active', leftMonth: k === 25 ? '2026-08' : null }]));
const build = (anchor = ANCHOR) => buildHierarchy(anchor, ORG, TARGETS, ACTUALS, PEOPLE, new Map());
const role = (h: ReturnType<typeof build>, key: number, level: string) => {
  const r = h.roles.find((x) => x.key === key)!;
  return level === 'Any' ? r.any : r.levels.find((l) => l.level === level)!;
};
const share = 15 / 31;

describe('buildHierarchy', () => {
  it('directors own their segments: the scopes add up to every Salesperson row, nothing added', () => {
    const h = build();
    const b2c = 100 + 200 + 800 + 50;
    const b2b = (m: number) => 300 + 400 + 500 + 600 + (m <= 8 ? 700 : 0) + 900 + 1000;
    expect(role(h, 42, 'Director').scope.fullYearTarget).toBe(12 * b2c);
    expect(role(h, 54, 'Director').scope.fullYearTarget).toBe(months.reduce((t, m) => t + b2b(m), 0));
    expect(role(h, 54, 'Director').scope.fullYearTarget! + role(h, 42, 'Director').scope.fullYearTarget!)
      .toBe(TARGETS.reduce((t, r) => t + r.amount, 0));
    expect(role(h, 42, 'Director').scope.target).toBeCloseTo(b2c * (2 + share)); // prorated like the Tachometer
    expect(role(h, 42, 'Director').scope.actual).toBe(2 * b2c);
  });

  it('own quota + team excluding own = scope for every dual-role person', () => {
    const h = build();
    for (const [key, lv] of [[63, 'Team Leader'], [34, 'Manager'], [37, 'Manager'], [53, 'Manager'], [53, 'Team Leader']] as const) {
      const l = role(h, key, lv);
      expect(l.own.target! + l.teamExclOwn.target!).toBeCloseTo(l.scope.target!);
      expect(l.own.actual + l.teamExclOwn.actual).toBeCloseTo(l.scope.actual);
      expect(l.own.fullYearTarget! + l.teamExclOwn.fullYearTarget!).toBeCloseTo(l.scope.fullYearTarget!);
    }
    const samar = role(h, 63, 'Team Leader');
    expect([samar.own.fullYearTarget, samar.scope.fullYearTarget]).toEqual([1200, 3600]); // personal inside, never on top
    expect(samar.own.actual).toBe(200); // her sale outside her team (TK-WST-BB) is not in her scope
  });

  it('a manager with two teams, both reporting straight to him', () => {
    const m = role(build(), 34, 'Manager');
    expect(m.teamCount).toBe(2);
    expect(m.teams.map((t) => [t.teamKey, t.isDirect])).toEqual([['TK-WST-BB', true], ['TK-CNT-BB', true]]);
    expect(m.scope.fullYearTarget).toBe(12 * 1200);
  });

  it('a team with no leader and no manager rolls straight to the director; a led team does not', () => {
    const d = role(build(), 42, 'Director');
    expect(Object.fromEntries(d.teams.map((t) => [t.teamKey, t.isDirect])))
      .toEqual({ 'MJ-BEN-BC-01': false, 'MJ-DR-BC-01': true, 'TK-BEN-BC-05': true });
    expect(d.teams.find((t) => t.teamKey === 'MJ-BEN-BC-01')!.leaderName).toBe('P63');
  });

  it('a manager change in July splits the year (point in time)', () => {
    const h = build(new Date('2026-12-31T00:00:00Z'));
    expect(role(h, 37, 'Manager').scope.fullYearTarget).toBe(6 * 1300);
    expect(role(h, 38, 'Manager').scope.fullYearTarget).toBe(2 * 1300 + 4 * 600);
    expect(role(h, 38, 'Manager').own.fullYearTarget).toBe(0);
    expect(role(h, 37, 'Manager').months.map((m) => m.month)).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
  });

  it('two roles on one team: each level has the team, Any counts it once', () => {
    const h = build();
    for (const lv of ['Team Leader', 'Manager', 'Any']) expect(role(h, 53, lv).scope.fullYearTarget).toBe(12 * 1900);
    expect(h.roles.find((r) => r.key === 53)!.levels.map((l) => l.level)).toEqual(['Team Leader', 'Manager']);
  });

  it('a vacant seat counts in the scope target with no sales; a leaver keeps their months', () => {
    const d = role(build(), 42, 'Director').teams.find((t) => t.teamKey === 'TK-BEN-BC-05')!;
    expect(d.members).toMatchObject([{ key: 9002, fullYearTarget: 600 }]);
    const est = role(build(), 54, 'Director').teams.find((t) => t.teamKey === 'TK-EST-BB')!;
    expect(est.members.find((m) => m.key === 25)).toMatchObject({ personStatus: 'Left', leftMonth: '2026-08', fullYearTarget: 8 * 700, actual: 1400 });
  });

  it('lists the org of the anchor month for the breadcrumb, directors first', () => {
    const h = build(new Date('2026-08-10T00:00:00Z'));
    expect(h.teams.find((t) => t.teamKey === 'TK-EST-BB')).toMatchObject({ managerKey: 38, directorKey: 54, reportsToKey: 38 });
    expect(h.roles.map((r) => r.key).slice(0, 2).sort()).toEqual([42, 54]);
  });
});

it('computeSalesHierarchy sums Salesperson rows only, attributes sales by the seller-team month and keeps the filters', async () => {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM fact_org_month')) return [ORG.filter((o) => o.teamKey === 'TK-WST-BB')];
    if (sql.includes('FROM v_sales_targets')) return [[{ month: 1, teamKey: 'TK-WST-BB', personKey: 34, amount: '300' }]];
    if (sql.includes('FROM v_sales_lines')) return [[{ month: 1, teamKey: 'TK-WST-BB', personKey: 33, amount: '50' }]];
    if (sql.includes('FROM dim_salesperson')) return [[{ personKey: 34, name: 'Ibrahim', status: 'Active', leftMonth: null }]];
    return [[{ teamKey: 'TK-WST-BB', name: 'Tripoli B2B' }]];
  });
  const h = await computeSalesHierarchy({ query } as unknown as Pool, new Date('2026-02-01T00:00:00Z'), { companyKeys: [3] });
  const sql = query.mock.calls.map((c) => String(c[0])).join('\n');
  expect(sql).toContain("LOWER(TRIM(COALESCE(f.TargetLevel, ''))) = 'salesperson'");
  expect(sql).toContain('COALESCE(stm.SalesTeamKey, f.SalesTeamKey)');
  expect((query.mock.calls.find((c) => String(c[0]).includes('v_sales_targets')) as unknown[])[1]).toEqual([2026, 3]);
  expect(h.roles.map((r) => r.key)).toEqual([54, 34]); // the team's director and its manager
  expect(h.roles[1]).toMatchObject({ key: 34, name: 'Ibrahim', levels: [{ level: 'Manager', teamCount: 1,
    scope: { actual: 50, target: 300, fullYearTarget: 300 }, teams: [{ teamName: 'Tripoli B2B' }] }] });
  expect(h.roles[0].name).toBe('Salesperson 54'); // not in dim_salesperson: a placeholder name, never a crash
});

describe('role rows (2026-12-01)', () => {
  it('last year rolls up through last year\'s org, as a scope total only', () => {
    const lastYearOrg = team('TK-WST-BB', { managerKey: 34, directorKey: 54 }).map((o) => ({ ...o, yearMonth: o.yearMonth.replace('2026', '2025') }));
    const h = buildHierarchy(ANCHOR, ORG, TARGETS, ACTUALS, PEOPLE, new Map(), {
      orgMonths: lastYearOrg,
      ytd: [{ month: 1, teamKey: 'TK-WST-BB', personKey: 33, amount: 70 }, { month: 2, teamKey: 'TK-CNT-BB', personKey: 71, amount: 5 }],
      december: [{ month: 12, teamKey: 'TK-WST-BB', personKey: 33, amount: 9 }],
    });
    const m = role(h, 34, 'Any');
    expect([m.lastYear, m.lastDecember]).toEqual([70, 9]); // TK-CNT-BB was not his last year
    expect(m.teams.find((t) => t.teamKey === 'TK-WST-BB')!.members.map((x) => x.key).sort()).toEqual([33, 34, 63]); // last year adds no member
  });

  it('admin target overrides follow the Tachometer: completed months filled, the current month only with a row', () => {
    const rows: AmountRow[] = [1, 2, 3].map((month) => ({ month, teamKey: 'A', personKey: 2, amount: 100 }));
    const ytd = applyTargetOverrides([...rows, { month: 1, teamKey: 'A', personKey: 7, amount: 5 }], new Map([[2, 60]]), 6);
    expect(ytd.filter((r) => r.personKey === 2).map((r) => r.month)).toEqual([1, 2, 3, 4, 5]); // June has no row
    expect(ytd.filter((r) => r.personKey === 2).every((r) => r.amount === 60 && r.teamKey === 'A')).toBe(true);
    expect(ytd.find((r) => r.personKey === 7)!.amount).toBe(5);
    expect(applyTargetOverrides(rows, new Map([[2, 60]]), 13)).toHaveLength(12);
    const split = applyTargetOverrides([{ month: 1, teamKey: 'A', personKey: 2, amount: 30 }, { month: 1, teamKey: 'B', personKey: 2, amount: 10 }],
      new Map([[2, 40]]), 2);
    expect(split.map((r) => [r.teamKey, r.amount])).toEqual([['A', 30], ['B', 10]]);
  });

  it('a role holder is one scope row; their own row is a Personal row, never in the list', () => {
    const h = build();
    const own = [{ key: 34, status: 'on_target' }, { key: 33, status: 'on_target' }, { key: 63, status: 'critical' }];
    const r = roleRows(h, own, ANCHOR, { salespersonKeys: [], scopeKeys: [] });
    expect(r.personalRows.map((p) => p.key).sort()).toEqual([34, 63]);
    expect(r.listed.map((p) => p.key).sort((a, b) => a - b)).toEqual([33, 34, 37, 42, 53, 54, 63]); // 38 manages from July: no YTD target in March, not listed
    const row = r.listed.find((p) => p.key === 34)!;
    expect(row).toMatchObject({ target: role(h, 34, 'Any').scope.target, actual: role(h, 34, 'Any').scope.actual });
    expect(r.views[34]).toBe('scope');
    // picked as Personal: their own row only
    const personal = roleRows(h, own.filter((p) => p.key === 34), ANCHOR, { salespersonKeys: [34], scopeKeys: [] });
    expect([personal.listed, personal.personalRows, personal.views]).toEqual([[own[0]], [], { 34: 'personal' }]);
    // picked as a scope: their scope row + the role holders listed through it
    const scope = roleRows(h, own.filter((p) => p.key !== 63), ANCHOR, { salespersonKeys: [], scopeKeys: [54] });
    expect(scope.listed.map((p) => p.key).sort((a, b) => a - b)).toEqual([33, 34, 54]);
  });

  it('a scope row has the people-row shape: prorated months and January against last December', () => {
    const h = build();
    const row = scopePersonRow(h.roles.find((r) => r.key === 34)!, ANCHOR);
    expect(row.months.map((m) => m.month)).toEqual(['2026-01', '2026-02', '2026-03']);
    expect(row.months[2].target).toBeCloseTo(1200 * share);
    expect(row.months[0].previousActual).toBe(0);
    expect(row.fullYearTarget).toBe(12 * 1200);
  });
});
