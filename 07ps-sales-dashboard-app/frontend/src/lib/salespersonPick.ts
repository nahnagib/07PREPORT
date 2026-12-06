import type { DimOption, RoleHolderOption, TachometerFilters } from './api';

/**
 * The Salesperson filter (2026-12-06, docs/sales-targets-hierarchy-model.md): one entry per person.
 *   "Ibrahim Garguom · Manager"   value `scope:34`  -> filters.scopeKeys: a Team Leader / Manager / Director = their whole
 *                                                     scope (every team they hold a role on, point in time), on every page;
 *   "Nour"                        value `33`        -> filters.salespersonKeys: a plain salesperson.
 * A role holder's own figures are only the Personal row of the People table (the "Name (Personal)" entry is gone).
 */
export const SCOPE_PREFIX = 'scope:';

/** "Manager" (several levels: the highest first, "Manager, Team Leader"). The team count stays on the People table's
 * badge, which counts the teams with targets or sales in the period. */
export function roleLabel(role: Pick<RoleHolderOption, 'levels'>): string {
  return [...role.levels].reverse().map((l) => l.level).join(', ');
}

/** The Salesperson filter's options in name order: a role holder once, by their role; everyone else by name. */
export function salespersonOptions(salespersons: DimOption[], roles: RoleHolderOption[]): { value: string; label: string }[] {
  const roleOf = new Map(roles.map((r) => [r.salesperson_key, r]));
  const out = roles.map((r) => ({ value: `${SCOPE_PREFIX}${r.salesperson_key}`, label: `${r.salesperson_name} · ${roleLabel(r)}` }));
  for (const o of salespersons) {
    const key = Number(o.salesperson_key);
    if (!roleOf.has(key)) out.push({ value: String(key), label: String(o.salesperson_name) });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

/** Older state that picked a role holder by their own key (the removed "Name (Personal)" entry) becomes their scope
 * entry; null = nothing to change. */
export function foldRolePicks<T extends Pick<TachometerFilters, 'salespersonKeys' | 'scopeKeys'>>(filters: T, roles: RoleHolderOption[]): T | null {
  const roleKeys = new Set(roles.map((r) => r.salesperson_key));
  const moved = (filters.salespersonKeys ?? []).filter((k) => roleKeys.has(k));
  if (!moved.length) return null;
  return {
    ...filters,
    salespersonKeys: (filters.salespersonKeys ?? []).filter((k) => !roleKeys.has(k)),
    scopeKeys: [...new Set([...(filters.scopeKeys ?? []), ...moved])],
  };
}

/** The Select's value for the current filters. */
export function pickValues(filters: Pick<TachometerFilters, 'salespersonKeys' | 'scopeKeys'>): string[] {
  return [...(filters.scopeKeys ?? []).map((k) => `${SCOPE_PREFIX}${k}`), ...(filters.salespersonKeys ?? []).map(String)];
}

/** The filters after the Select changed. */
export function applyPick<T extends TachometerFilters>(filters: T, values: string[]): T & { salespersonKeys: number[]; scopeKeys: number[] } {
  const scopeKeys = values.filter((v) => v.startsWith(SCOPE_PREFIX)).map((v) => Number(v.slice(SCOPE_PREFIX.length)));
  const salespersonKeys = values.filter((v) => !v.startsWith(SCOPE_PREFIX)).map(Number);
  return { ...filters, salespersonKeys, scopeKeys };
}

/** How many entries are picked (the filter bar's active count). */
export const pickCount = (filters: Pick<TachometerFilters, 'salespersonKeys' | 'scopeKeys'>) =>
  (filters.salespersonKeys?.length ?? 0) + (filters.scopeKeys?.length ?? 0);

/** The picked entries' labels (filter chips, PDF / Excel export headers). */
export function pickLabels(filters: Pick<TachometerFilters, 'salespersonKeys' | 'scopeKeys'>, salespersons: DimOption[] | null | undefined,
  roles: RoleHolderOption[]): string[] {
  const options = salespersonOptions(salespersons ?? [], roles);
  return pickValues(filters).map((v) => options.find((o) => o.value === v)?.label ?? (v.startsWith(SCOPE_PREFIX)
    ? `Salesperson ${v.slice(SCOPE_PREFIX.length)} (scope)` : `Salesperson ${v}`));
}
