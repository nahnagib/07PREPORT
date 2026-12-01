import { apiRequest, type TachometerFilters } from './api';
import type { PeopleStatus } from './salesPeoplePerformance';

/**
 * Team-based hierarchy views of the Salesforce Performance page (2026-11-29): Salesperson -> Team Leader -> Manager ->
 * Director (backend GET /sales-people-performance/hierarchy, docs/sales-targets-hierarchy-model.md).
 * A person who holds a role sees their scope ("As Manager"): the Salesperson targets and sales of every team they own,
 * point in time. Their own quota is part of the scope: Scope = Own quota + Team excl. own.
 */

export type RoleLevel = 'Team Leader' | 'Manager' | 'Director';
export const ROLE_LEVELS: readonly RoleLevel[] = ['Team Leader', 'Manager', 'Director'];
/** ?view= values: personal, scope (every role, each team once: the People table's main row, 2026-12-01), or one per
 * role level. */
export type HierarchyView = 'personal' | 'scope' | 'team_leader' | 'manager' | 'director';
export const VIEW_OF_LEVEL: Record<RoleLevel, Exclude<HierarchyView, 'personal'>> = {
  'Team Leader': 'team_leader', Manager: 'manager', Director: 'director',
};
const LEVEL_OF_VIEW: Record<Exclude<HierarchyView, 'personal' | 'scope'>, RoleLevel> = {
  team_leader: 'Team Leader', manager: 'Manager', director: 'Director',
};

export interface ScopeFigures {
  actual: number; target: number | null; achievement: number | null; variance: number | null; variancePct: number | null;
  status: PeopleStatus | 'no_target'; fullYearTarget?: number;
}
export interface HierarchyMember extends ScopeFigures {
  key: number; name: string; personStatus: string | null; leftMonth: string | null;
}
export interface HierarchyTeam extends ScopeFigures {
  teamKey: string; teamName: string; isDirect: boolean;
  leaderKey: number | null; leaderName: string | null; managerKey: number | null; managerName: string | null;
  directorKey: number | null; directorName: string | null;
  own: ScopeFigures; members: HierarchyMember[];
}
export interface HierarchyLevelView {
  level: RoleLevel | 'Any'; teamCount: number;
  scope: ScopeFigures; own: ScopeFigures; teamExclOwn: ScopeFigures;
  months: { month: string; actual: number; target: number }[];
  teams: HierarchyTeam[];
}
export interface HierarchyRole {
  key: number; name: string; personStatus: string | null; leftMonth: string | null;
  levels: HierarchyLevelView[]; any: HierarchyLevelView;
}
export interface OrgTeam {
  teamKey: string; teamName: string; leaderKey: number | null; managerKey: number | null; directorKey: number | null;
  reportsToKey: number | null;
}
export interface SalesHierarchy {
  /** false: the caller may see only some salespeople (or is a salesperson): Personal views only. */
  available: boolean; anchorDate: string; roles: HierarchyRole[]; teams: OrgTeam[];
}

export function fetchSalesHierarchy(token: string, anchorDate: string, filters: TachometerFilters, signal?: AbortSignal) {
  const query = new URLSearchParams({ anchorDate });
  Object.entries(filters).forEach(([key, values]) => values?.forEach((v: string | number) => query.append(key, String(v))));
  return apiRequest<SalesHierarchy>(`/sales-people-performance/hierarchy?${query}`, token, { signal });
}

export function parseView(v: string | null | undefined): HierarchyView | null {
  return v === 'personal' || v === 'scope' || v === 'team_leader' || v === 'manager' || v === 'director' ? v : null;
}

export function parsePerson(v: string | null | undefined): number | null {
  const n = v == null || v.trim() === '' ? NaN : Number(v);
  return Number.isInteger(n) ? n : null;
}

/** Keys 9001+ are vacant seats: counted in a scope target (0 sales), never listed as a person. */
export const isVacantKey = (key: number) => key >= 9001;

export function roleOf(hierarchy: SalesHierarchy | null | undefined, key: number | null): HierarchyRole | null {
  if (!hierarchy?.available || key == null) return null;
  return hierarchy.roles.find((r) => r.key === key) ?? null;
}

/** The role view a view asks for, or null (Personal, or a level the person does not hold). 'scope' = every team the
 * person holds a role on, each team once (the 'Any' view): with one level, the same as that level. */
export function levelView(role: HierarchyRole | null, view: HierarchyView | null): HierarchyLevelView | null {
  if (!role || !view || view === 'personal' || !role.levels.length) return null;
  if (view === 'scope') return role.levels.length === 1 ? role.levels[0] : role.any;
  return role.levels.find((l) => l.level === LEVEL_OF_VIEW[view]) ?? null;
}

/** Anyone with a role opens on their whole scope (2026-12-01: the People table's main row); plain salespeople on
 * Personal. A ?view= the person cannot have falls back to that default. */
export function effectiveView(role: HierarchyRole | null, requested: HierarchyView | null): HierarchyView {
  if (!role || !role.levels.length) return 'personal';
  if (requested === 'personal' || (requested && levelView(role, requested))) return requested;
  return 'scope';
}

/** The toggle options: Personal, then the scope ("As Manager"; with several levels "All roles" and one per level). */
export function viewOptions(role: HierarchyRole | null): { value: HierarchyView; label: string }[] {
  if (!role || !role.levels.length) return [];
  if (role.levels.length === 1) return [{ value: 'personal', label: 'Personal' }, { value: 'scope', label: `As ${role.levels[0].level}` }];
  return [{ value: 'personal', label: 'Personal' }, { value: 'scope', label: 'All roles' },
    ...role.levels.map((l) => ({ value: VIEW_OF_LEVEL[l.level as RoleLevel], label: `As ${l.level}` }))];
}

/** The level a view stands for in the breadcrumb: a level, or (scope / 'Any') the person's highest level. */
export function viewLevel(role: HierarchyRole, view: HierarchyLevelView): RoleLevel {
  return (view.level === 'Any' ? role.levels[role.levels.length - 1].level : view.level) as RoleLevel;
}

const teamsLabel = (n: number) => `${n} ${n === 1 ? 'team' : 'teams'}`;

/** "Manager · 2 teams" (the badge next to the name); several levels: "Manager · 2 teams, Team Leader · 1 team". */
export function roleBadge(role: HierarchyRole | null, view?: HierarchyView): string | null {
  if (!role || !role.levels.length) return null;
  const shown = view ? levelView(role, view) : null;
  const levels = shown && shown.level !== 'Any' ? [shown] : [...role.levels].reverse();
  return levels.map((l) => `${l.level} · ${teamsLabel(l.teamCount)}`).join(', ');
}

/** The months a person worked in the selected year: a leaver (left_month) is shown in periods up to that month only. */
export function workedInPeriod(leftMonth: string | null, anchorDate: string): boolean {
  return !leftMonth || leftMonth >= `${anchorDate.slice(0, 4)}-01`;
}

/** Still on the team at the anchor month: leavers are left out of current lists after their LeftMonth. */
export function isCurrent(leftMonth: string | null, anchorDate: string): boolean {
  return !leftMonth || leftMonth >= anchorDate.slice(0, 7);
}

/** A team's salespeople as listed: no vacant seats (their target stays in the team's figures), leavers only when the
 * period includes months they worked. */
export function visibleMembers(team: HierarchyTeam, anchorDate: string): HierarchyMember[] {
  return team.members.filter((m) => !isVacantKey(m.key) && workedInPeriod(m.leftMonth, anchorDate));
}

/** Everyone in a level view's teams (the scope of the Team tiers and Top people sections). */
export function scopePersonKeys(view: HierarchyLevelView, anchorDate: string): Set<number> {
  return new Set(view.teams.flatMap((t) => visibleMembers(t, anchorDate).map((m) => m.key)));
}

/** Search by name, or by role: "manager" finds every manager, "director" every director. */
export function matchesRoleSearch(role: HierarchyRole | null, search: string): boolean {
  const q = search.trim().toLocaleLowerCase();
  return !!q && !!role && role.levels.some((l) => l.level.toLocaleLowerCase().includes(q));
}

export type CrumbKind = 'Director' | 'Manager' | 'Team Leader' | 'Team' | 'Salesperson';
export interface Crumb { kind: CrumbKind; label: string; personKey?: number; teamKey?: string }

/**
 * Director -> Manager -> Team Leader -> Team -> Salesperson for what is on screen: a role view (person + level), a
 * team, or a salesperson. The path follows the team's org at the anchor month; a level with nobody (a team with no
 * leader) is skipped. A person with several teams shows the levels above them only when all their teams share them.
 */
export function breadcrumb(hierarchy: SalesHierarchy | null | undefined, focus: {
  personKey?: number | null; level?: RoleLevel | null; teamKey?: string | null; salesperson?: { key: number; name: string } | null;
}): Crumb[] {
  if (!hierarchy?.available) return [];
  const name = (k: number) => hierarchy.roles.find((r) => r.key === k)?.name ?? `Salesperson ${k}`;
  const shared = (teams: OrgTeam[], col: 'directorKey' | 'managerKey' | 'leaderKey') => {
    const keys = new Set(teams.map((t) => t[col]));
    return keys.size === 1 ? [...keys][0] : null;
  };
  const chain = (teams: OrgTeam[], upTo: RoleLevel | 'Team') => {
    const out: Crumb[] = [];
    const steps: ['directorKey' | 'managerKey' | 'leaderKey', RoleLevel][] =
      [['directorKey', 'Director'], ['managerKey', 'Manager'], ['leaderKey', 'Team Leader']];
    for (const [col, kind] of steps) {
      if (kind === upTo) break;
      const k = shared(teams, col);
      if (k != null && !out.some((c) => c.personKey === k)) out.push({ kind, label: name(k), personKey: k });
    }
    return out;
  };
  const teamOf = (key: string | null | undefined) => hierarchy.teams.find((t) => t.teamKey === key) ?? null;

  if (focus.teamKey) {
    const team = teamOf(focus.teamKey);
    if (!team) return [];
    const out = [...chain([team], 'Team'), { kind: 'Team' as const, label: team.teamName, teamKey: team.teamKey }];
    if (focus.salesperson) out.push({ kind: 'Salesperson', label: focus.salesperson.name, personKey: focus.salesperson.key });
    return out;
  }
  if (focus.personKey != null && focus.level) {
    const col = focus.level === 'Director' ? 'directorKey' : focus.level === 'Manager' ? 'managerKey' : 'leaderKey';
    const teams = hierarchy.teams.filter((t) => t[col] === focus.personKey);
    return [...chain(teams, focus.level), { kind: focus.level, label: name(focus.personKey), personKey: focus.personKey }];
  }
  if (focus.salesperson) {
    const role = roleOf(hierarchy, focus.salesperson.key);
    const home = role ? null : hierarchy.roles.flatMap((r) => r.any.teams)
      .find((t) => t.members.some((m) => m.key === focus.salesperson!.key));
    const team = teamOf(home?.teamKey);
    return [...(team ? [...chain([team], 'Team'), { kind: 'Team' as const, label: team.teamName, teamKey: team.teamKey }] : []),
      { kind: 'Salesperson', label: focus.salesperson.name, personKey: focus.salesperson.key }];
  }
  return [];
}

/** The next level down from a crumb: the people / teams one click away (current people only). */
export function children(hierarchy: SalesHierarchy | null | undefined, crumb: Crumb | null, anchorDate: string): Crumb[] {
  if (!hierarchy?.available) return [];
  const name = (k: number) => hierarchy.roles.find((r) => r.key === k)?.name ?? `Salesperson ${k}`;
  const current = (k: number) => isCurrent(hierarchy.roles.find((r) => r.key === k)?.leftMonth ?? null, anchorDate);
  const uniq = (items: Crumb[]) => items.filter((c, i) => items.findIndex((x) => x.kind === c.kind && x.personKey === c.personKey
    && x.teamKey === c.teamKey) === i);
  if (!crumb) {
    const directors = [...new Set(hierarchy.teams.map((t) => t.directorKey).filter((k): k is number => k != null))];
    return directors.filter(current).map((k) => ({ kind: 'Director' as const, label: name(k), personKey: k }));
  }
  if (crumb.kind === 'Team') {
    const team = hierarchy.roles.flatMap((r) => r.any.teams).find((t) => t.teamKey === crumb.teamKey);
    return (team ? visibleMembers(team, anchorDate) : []).filter((m) => isCurrent(m.leftMonth, anchorDate))
      .map((m) => ({ kind: 'Salesperson' as const, label: m.name, personKey: m.key }));
  }
  if (crumb.kind === 'Salesperson' || crumb.personKey == null) return [];
  const col = crumb.kind === 'Director' ? 'directorKey' : crumb.kind === 'Manager' ? 'managerKey' : 'leaderKey';
  const teams = hierarchy.teams.filter((t) => t[col] === crumb.personKey);
  const below: Crumb[] = [];
  for (const t of teams) {
    if (crumb.kind === 'Director' && t.managerKey != null && t.managerKey !== crumb.personKey) {
      below.push({ kind: 'Manager', label: name(t.managerKey), personKey: t.managerKey });
    } else if (crumb.kind !== 'Team Leader' && t.leaderKey != null && t.leaderKey !== crumb.personKey) {
      below.push({ kind: 'Team Leader', label: name(t.leaderKey), personKey: t.leaderKey });
    } else {
      below.push({ kind: 'Team', label: t.teamName, teamKey: t.teamKey });
    }
  }
  const rank: Record<CrumbKind, number> = { Director: 0, Manager: 1, 'Team Leader': 2, Team: 3, Salesperson: 4 };
  return uniq(below).filter((c) => c.personKey == null || current(c.personKey))
    .sort((a, b) => rank[a.kind] - rank[b.kind] || a.label.localeCompare(b.label));
}
