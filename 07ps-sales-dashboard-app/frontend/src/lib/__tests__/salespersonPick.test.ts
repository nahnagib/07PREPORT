import { describe, expect, it } from 'vitest';
import { applyPick, foldRolePicks, pickCount, pickLabels, pickValues, roleLabel, salespersonOptions, SCOPE_PREFIX } from '../salespersonPick';

const PEOPLE = [
  { salesperson_key: 34, salesperson_name: 'Ibrahim Garguom' },
  { salesperson_key: 12, salesperson_name: 'Huda Ali' },
];
const ROLES = [
  { salesperson_key: 34, salesperson_name: 'Ibrahim Garguom', levels: [{ level: 'Manager' as const, teamCount: 2 }] },
  { salesperson_key: 54, salesperson_name: 'Mustapha Shaddad', levels: [{ level: 'Director' as const, teamCount: 5 }] },
];

describe('Salesperson filter: one entry per person (2026-12-06)', () => {
  it('a role holder appears once, by their role; no "(Personal)" entry; others by name', () => {
    expect(salespersonOptions(PEOPLE, ROLES)).toEqual([
      { value: '12', label: 'Huda Ali' },
      { value: `${SCOPE_PREFIX}34`, label: 'Ibrahim Garguom · Manager' },
      { value: `${SCOPE_PREFIX}54`, label: 'Mustapha Shaddad · Director' },
    ]);
    expect(salespersonOptions(PEOPLE, ROLES).filter((o) => o.label.toLowerCase().includes('mus'))).toEqual([
      { value: `${SCOPE_PREFIX}54`, label: 'Mustapha Shaddad · Director' },
    ]);
    expect(salespersonOptions(PEOPLE, ROLES).some((o) => o.label.includes('(Personal)'))).toBe(false);
    expect(salespersonOptions(PEOPLE, [])).toEqual([{ value: '12', label: 'Huda Ali' }, { value: '34', label: 'Ibrahim Garguom' }]);
  });

  it('round-trips scope picks to scopeKeys and plain picks to salespersonKeys', () => {
    const f = applyPick({ companyKeys: [1] }, [`${SCOPE_PREFIX}34`, '12']);
    expect(f).toEqual({ companyKeys: [1], scopeKeys: [34], salespersonKeys: [12] });
    expect(pickValues(f)).toEqual([`${SCOPE_PREFIX}34`, '12']);
    expect(pickCount(f)).toBe(2);
    expect(pickLabels(f, PEOPLE, ROLES)).toEqual(['Ibrahim Garguom · Manager', 'Huda Ali']);
  });

  it('an older pick of a role holder by their own key becomes their scope', () => {
    expect(foldRolePicks({ salespersonKeys: [34, 12], scopeKeys: [] }, ROLES)).toEqual({ salespersonKeys: [12], scopeKeys: [34] });
    expect(foldRolePicks({ salespersonKeys: [34], scopeKeys: [34] }, ROLES)).toEqual({ salespersonKeys: [], scopeKeys: [34] });
    expect(foldRolePicks({ salespersonKeys: [12], scopeKeys: [] }, ROLES)).toBeNull();
  });

  it('several levels: the highest first', () => {
    expect(roleLabel({ levels: [{ level: 'Team Leader', teamCount: 1 }, { level: 'Manager', teamCount: 1 }] })).toBe('Manager, Team Leader');
  });
});
