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
/** A role view (2026-12-06: the scope only; the Personal toggle is gone): 'scope' = every team the person holds a role on,
 * each team once (the People table's role row), or one role level. */
export type HierarchyView = 'scope' | 'team_leader' | 'manager' | 'director';
const LEVEL_OF_VIEW: Record<Exclude<HierarchyView, 'scope'>, RoleLevel> = {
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

/** The role view a view asks for, or null (a level the person does not hold). 'scope' = every team the person holds a
 * role on, each team once (the 'Any' view): with one level, the same as that level. */
export function levelView(role: HierarchyRole | null, view: HierarchyView | null): HierarchyLevelView | null {
  if (!role || !view || !role.levels.length) return null;
  if (view === 'scope') return role.levels.length === 1 ? role.levels[0] : role.any;
  return role.levels.find((l) => l.level === LEVEL_OF_VIEW[view]) ?? null;
}

/** "Director"; several levels: the highest first ("Manager, Team Leader"). The People table's Team column of a role row. */
export function roleLevelsLabel(role: Pick<HierarchyRole, 'levels'>): string {
  return [...role.levels].reverse().map((l) => l.level).join(', ');
}

/** How a team in a role holder's scope reaches them: "Directly", or through the next role below theirs ("via Manager
 * Ibrahim Garguom", "via Team Leader ..."), the team's org at the anchor month. */
export function viaLabel(team: Pick<HierarchyTeam, 'isDirect' | 'leaderKey' | 'leaderName' | 'managerKey' | 'managerName'>,
  role: Pick<HierarchyRole, 'key' | 'levels'>): string {
  if (team.isDirect) return 'Directly';
  const top = role.levels[role.levels.length - 1]?.level;
  const steps: [number | null, string | null, RoleLevel][] = top === 'Director'
    ? [[team.managerKey, team.managerName, 'Manager'], [team.leaderKey, team.leaderName, 'Team Leader']]
    : [[team.leaderKey, team.leaderName, 'Team Leader']];
  const via = steps.find(([key]) => key != null && key !== role.key);
  return via ? `via ${via[2]} ${via[1] ?? `Salesperson ${via[0]}`}` : 'Directly';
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
