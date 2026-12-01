import type { DimOption, RoleHolderOption, TachometerFilters } from './api';

/**
 * The Salesperson filter's two kinds of entry (2026-12-01, docs/sales-targets-hierarchy-model.md):
 *   "Ibrahim Garguom · Manager"            value `scope:34`  -> filters.scopeKeys: their whole scope (every team they hold
 *                                                               a role on, point in time), on every page;
 *   "Ibrahim Garguom (Personal)"            value `34`        -> filters.salespersonKeys: their own figures only.
 * A plain salesperson keeps one entry (value = their key). Both entries of a role holder are found by their name.
 */
export const SCOPE_PREFIX = 'scope:';

/** "Manager" (several levels: the highest first, "Manager, Team Leader"). The team count stays on the People table's
 * badge, which counts the teams with targets or sales in the period. */
export function roleLabel(role: Pick<RoleHolderOption, 'levels'>): string {
  return [...role.levels].reverse().map((l) => l.level).join(', ');
}

/** The Salesperson filter's options: every role holder's scope entry, then everyone with "(Personal)" for role holders. */
export function salespersonOptions(salespersons: DimOption[], roles: RoleHolderOption[]): { value: string; label: string }[] {
  const roleOf = new Map(roles.map((r) => [r.salesperson_key, r]));
  const out: { value: string; label: string; sort: string }[] = [];
  for (const r of roles) {
    out.push({ value: `${SCOPE_PREFIX}${r.salesperson_key}`, label: `${r.salesperson_name} · ${roleLabel(r)}`, sort: `${r.salesperson_name}\u0000` });
  }
  for (const o of salespersons) {
    const key = Number(o.salesperson_key);
    const name = String(o.salesperson_name);
    out.push({ value: String(key), label: roleOf.has(key) ? `${name} (Personal)` : name, sort: `${name}\u0001` });
  }
  // a role holder's two entries side by side, in name order
  return out.sort((a, b) => a.sort.localeCompare(b.sort)).map(({ value, label }) => ({ value, label }));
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
