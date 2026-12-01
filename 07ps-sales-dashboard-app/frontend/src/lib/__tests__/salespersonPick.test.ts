import { describe, expect, it } from 'vitest';
import { applyPick, pickCount, pickLabels, pickValues, roleLabel, salespersonOptions, SCOPE_PREFIX } from '../salespersonPick';

const PEOPLE = [
  { salesperson_key: 34, salesperson_name: 'Ibrahim Garguom' },
  { salesperson_key: 12, salesperson_name: 'Huda Ali' },
];
const ROLES = [
  { salesperson_key: 34, salesperson_name: 'Ibrahim Garguom', levels: [{ level: 'Manager' as const, teamCount: 2 }] },
  { salesperson_key: 54, salesperson_name: 'Mustapha Shaddad', levels: [{ level: 'Director' as const, teamCount: 5 }] },
];

describe('Salesperson filter: scope and Personal entries (2026-12-01)', () => {
  it('a role holder gets their scope entry and a "(Personal)" entry side by side; others one entry', () => {
    expect(salespersonOptions(PEOPLE, ROLES)).toEqual([
      { value: '12', label: 'Huda Ali' },
      { value: `${SCOPE_PREFIX}34`, label: 'Ibrahim Garguom · Manager' },
      { value: '34', label: 'Ibrahim Garguom (Personal)' },
      { value: `${SCOPE_PREFIX}54`, label: 'Mustapha Shaddad · Director' },
    ]);
    // both of a role holder's entries are found by their name
    expect(salespersonOptions(PEOPLE, ROLES).filter((o) => o.label.includes('Ibrahim'))).toHaveLength(2);
    expect(salespersonOptions(PEOPLE, [])).toEqual([{ value: '12', label: 'Huda Ali' }, { value: '34', label: 'Ibrahim Garguom' }]);
  });

  it('round-trips scope picks to scopeKeys and Personal picks to salespersonKeys', () => {
    const f = applyPick({ companyKeys: [1] }, [`${SCOPE_PREFIX}34`, '34', '12']);
    expect(f).toEqual({ companyKeys: [1], scopeKeys: [34], salespersonKeys: [34, 12] });
    expect(pickValues(f)).toEqual([`${SCOPE_PREFIX}34`, '34', '12']);
    expect(pickCount(f)).toBe(3);
    expect(pickLabels(f, PEOPLE, ROLES)).toEqual(['Ibrahim Garguom · Manager', 'Ibrahim Garguom (Personal)', 'Huda Ali']);
  });

  it('several levels: the highest first', () => {
    expect(roleLabel({ levels: [{ level: 'Team Leader', teamCount: 1 }, { level: 'Manager', teamCount: 1 }] })).toBe('Manager, Team Leader');
  });
});
