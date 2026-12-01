import { describe, expect, it } from 'vitest';
import {
  breadcrumb, children, effectiveView, isCurrent, levelView, matchesRoleSearch, parsePerson, parseView, roleBadge, roleOf,
  scopePersonKeys, viewOptions, visibleMembers, workedInPeriod,
  type HierarchyLevelView, type HierarchyMember, type HierarchyRole, type HierarchyTeam, type SalesHierarchy, type ScopeFigures,
} from '../salesHierarchy';

const fig = (actual: number, target: number): ScopeFigures => ({
  actual, target, achievement: actual / target, variance: actual - target, variancePct: (actual - target) / target,
  status: actual >= target ? 'on_target' : 'critical', fullYearTarget: target * 12,
});
const member = (key: number, name: string, leftMonth: string | null = null): HierarchyMember => ({
  key, name, personStatus: leftMonth ? 'Left' : 'Active', leftMonth, ...fig(10, 20),
});
const team = (teamKey: string, members: HierarchyMember[], o: Partial<HierarchyTeam> = {}): HierarchyTeam => ({
  teamKey, teamName: `Team ${teamKey}`, isDirect: true, leaderKey: null, leaderName: null, managerKey: null, managerName: null,
  directorKey: 54, directorName: 'Mustapha', own: fig(0, 0), members, ...fig(100, 200), ...o,
});
const level = (lv: HierarchyLevelView['level'], teams: HierarchyTeam[]): HierarchyLevelView => ({
  level: lv, teamCount: teams.length, scope: fig(100, 200), own: fig(40, 50), teamExclOwn: fig(60, 150), months: [], teams,
});

// Ibrahim (34) manages TK-WST-BB and TK-CNT-BB and sells in TK-WST-BB; Samar (63) leads and sells in MJ-BEN-BC-01;
// 54 directs all three. Firas (25) left in Aug 2026; Old (15) left in Dec 2025; 9002 is a vacant seat.
const wst = team('TK-WST-BB', [member(34, 'Ibrahim'), member(25, 'Firas', '2026-08'), member(9002, 'Vacant seat')],
  { managerKey: 34, managerName: 'Ibrahim' });
const cnt = team('TK-CNT-BB', [member(33, 'Nour'), member(15, 'Old', '2025-12')], { managerKey: 34, managerName: 'Ibrahim' });
const ben = team('MJ-BEN-BC-01', [member(63, 'Samar'), member(70, 'Huda')], { leaderKey: 63, leaderName: 'Samar' });
const roles: HierarchyRole[] = [
  { key: 54, name: 'Mustapha', personStatus: 'Active', leftMonth: null, levels: [level('Director', [wst, cnt, ben])], any: level('Any', [wst, cnt, ben]) },
  { key: 34, name: 'Ibrahim', personStatus: 'Active', leftMonth: null, levels: [level('Manager', [wst, cnt])], any: level('Any', [wst, cnt]) },
  { key: 63, name: 'Samar', personStatus: 'Active', leftMonth: null, levels: [level('Team Leader', [ben])], any: level('Any', [ben]) },
  { key: 53, name: 'Mohaned', personStatus: 'Active', leftMonth: null,
    levels: [level('Team Leader', [ben]), level('Manager', [wst])], any: level('Any', [ben, wst]) },
];
const hierarchy: SalesHierarchy = {
  available: true, anchorDate: '2026-11-28', roles,
  teams: [
    { teamKey: 'TK-WST-BB', teamName: 'Team TK-WST-BB', leaderKey: null, managerKey: 34, directorKey: 54, reportsToKey: 34 },
    { teamKey: 'TK-CNT-BB', teamName: 'Team TK-CNT-BB', leaderKey: null, managerKey: 34, directorKey: 54, reportsToKey: 34 },
    { teamKey: 'MJ-BEN-BC-01', teamName: 'Team MJ-BEN-BC-01', leaderKey: 63, managerKey: null, directorKey: 54, reportsToKey: 63 },
  ],
};
const ANCHOR = '2026-11-28';

describe('views', () => {
  it('a role holder opens on their whole scope (2026-12-01); a plain salesperson on Personal; a bad ?view= falls back', () => {
    expect(effectiveView(roleOf(hierarchy, 34), null)).toBe('scope');
    expect(effectiveView(roleOf(hierarchy, 53), null)).toBe('scope'); // Team Leader + Manager: every team once
    expect(effectiveView(roleOf(hierarchy, 53), 'team_leader')).toBe('team_leader');
    expect(effectiveView(roleOf(hierarchy, 34), 'personal')).toBe('personal');
    expect(effectiveView(roleOf(hierarchy, 34), 'director')).toBe('scope'); // 34 is no director
    expect(effectiveView(roleOf(hierarchy, 70), 'manager')).toBe('personal'); // Huda holds no role
  });

  it('the scope view is the one level, or every team once for several levels', () => {
    expect(levelView(roleOf(hierarchy, 34), 'scope')?.level).toBe('Manager');
    expect(levelView(roleOf(hierarchy, 53), 'scope')?.level).toBe('Any');
    expect(levelView(roleOf(hierarchy, 70), 'scope')).toBeNull();
  });

  it('toggle: Personal, the scope, and one option per level only for several levels', () => {
    expect(viewOptions(roleOf(hierarchy, 53)).map((o) => o.label)).toEqual(['Personal', 'All roles', 'As Team Leader', 'As Manager']);
    expect(viewOptions(roleOf(hierarchy, 54)).map((o) => [o.value, o.label])).toEqual([['personal', 'Personal'], ['scope', 'As Director']]);
    expect(viewOptions(null)).toEqual([]);
  });

  it('the role badge names the role and the number of teams', () => {
    expect(roleBadge(roleOf(hierarchy, 34))).toBe('Manager · 2 teams');
    expect(roleBadge(roleOf(hierarchy, 63), 'team_leader')).toBe('Team Leader · 1 team');
    expect(roleBadge(roleOf(hierarchy, 53))).toBe('Manager · 1 team, Team Leader · 1 team');
    expect(roleBadge(null)).toBeNull();
  });

  it('no hierarchy (available: false) means no roles at all', () => {
    expect(roleOf({ ...hierarchy, available: false }, 34)).toBeNull();
    expect(levelView(roleOf(hierarchy, 34), 'personal')).toBeNull();
    expect(levelView(roleOf(hierarchy, 34), 'manager')?.teamCount).toBe(2);
  });

  it('parses the URL state', () => {
    expect([parseView('manager'), parseView('boss'), parseView(null)]).toEqual(['manager', null, null]);
    expect([parsePerson('34'), parsePerson('x'), parsePerson(''), parsePerson(null)]).toEqual([34, null, null, null]);
  });
});

describe('who is listed', () => {
  it('vacant seats are never listed; a leaver only in periods they worked', () => {
    expect(visibleMembers(wst, ANCHOR).map((m) => m.key)).toEqual([34, 25]); // 9002 hidden, Firas worked Jan-Aug
    expect(visibleMembers(cnt, ANCHOR).map((m) => m.key)).toEqual([33]); // Old left in 2025
    expect(workedInPeriod('2025-12', '2026-03-01')).toBe(false);
    expect(workedInPeriod('2026-08', '2026-03-01')).toBe(true);
  });

  it('a leaver is not current after their LeftMonth', () => {
    expect(isCurrent('2026-08', '2026-08-31')).toBe(true);
    expect(isCurrent('2026-08', '2026-09-01')).toBe(false);
    expect(isCurrent(null, '2026-09-01')).toBe(true);
  });

  it('the scope of a role view: everyone listed in its teams, the manager included once', () => {
    expect([...scopePersonKeys(levelView(roleOf(hierarchy, 34), 'manager')!, ANCHOR)]).toEqual([34, 25, 33]);
  });

  it('search finds people by role', () => {
    expect(matchesRoleSearch(roleOf(hierarchy, 34), 'manag')).toBe(true);
    expect(matchesRoleSearch(roleOf(hierarchy, 63), 'Director')).toBe(false);
    expect(matchesRoleSearch(roleOf(hierarchy, 54), 'director')).toBe(true);
    expect(matchesRoleSearch(roleOf(hierarchy, 34), '')).toBe(false);
  });
});

describe('breadcrumb Director -> Manager -> Team Leader -> Team -> Salesperson', () => {
  it('a manager: their director, then them', () => {
    expect(breadcrumb(hierarchy, { personKey: 34, level: 'Manager' }).map((c) => `${c.kind} ${c.label}`))
      .toEqual(['Director Mustapha', 'Manager Ibrahim']);
  });

  it('a team with a leader and no manager skips the manager', () => {
    expect(breadcrumb(hierarchy, { teamKey: 'MJ-BEN-BC-01', salesperson: { key: 70, name: 'Huda' } }).map((c) => c.kind))
      .toEqual(['Director', 'Team Leader', 'Team', 'Salesperson']);
  });

  it('a plain salesperson: the path to their team', () => {
    expect(breadcrumb(hierarchy, { salesperson: { key: 33, name: 'Nour' } }).map((c) => c.label))
      .toEqual(['Mustapha', 'Ibrahim', 'Team TK-CNT-BB', 'Nour']);
  });

  it('the next level down: directors, then their managers / leaders, then teams, then current salespeople', () => {
    expect(children(hierarchy, null, ANCHOR).map((c) => c.label)).toEqual(['Mustapha']);
    const director = breadcrumb(hierarchy, { personKey: 54, level: 'Director' }).at(-1)!;
    expect(children(hierarchy, director, ANCHOR).map((c) => `${c.kind} ${c.label}`)).toEqual(['Manager Ibrahim', 'Team Leader Samar']);
    const manager = breadcrumb(hierarchy, { personKey: 34, level: 'Manager' }).at(-1)!;
    expect(children(hierarchy, manager, ANCHOR).map((c) => c.label)).toEqual(['Team TK-CNT-BB', 'Team TK-WST-BB']);
    const wstCrumb = { kind: 'Team' as const, label: 'Team TK-WST-BB', teamKey: 'TK-WST-BB' };
    expect(children(hierarchy, wstCrumb, ANCHOR).map((c) => c.label)).toEqual(['Ibrahim']); // Firas left in Aug, 9002 vacant
    expect(children(hierarchy, wstCrumb, '2026-05-01').map((c) => c.label)).toEqual(['Ibrahim', 'Firas']);
  });
});
