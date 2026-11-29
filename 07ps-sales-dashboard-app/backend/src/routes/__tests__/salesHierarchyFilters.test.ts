import { describe, expect, it, vi } from 'vitest';
import { hierarchyFiltersFor } from '../salesPeoplePerformance';

vi.mock('../../db/pool', () => ({ pool: {} })); // hoisted above the import

describe('hierarchyFiltersFor (Salesforce Performance role views)', () => {
  it('drops the page Salesperson pick and keeps the other filters', () => {
    expect(hierarchyFiltersFor({ companyKeys: [3], salespersonKeys: [34] }, { roleCode: 'ADMIN' }))
      .toEqual({ companyKeys: [3], salespersonKeys: undefined });
  });

  it('keeps the caller role scope', () => {
    const f = hierarchyFiltersFor({}, { roleCode: 'MANAGER', dataScopeRules: [{ dimension: 'segmentKeys', value: '1' }] });
    expect(f?.segmentKeys).toEqual([1]);
  });

  it('gives no hierarchy to a salesperson or to a caller limited to some salespeople', () => {
    expect(hierarchyFiltersFor({}, { roleCode: 'SALESPERSON', salespersonKey: 34 })).toBeNull();
    expect(hierarchyFiltersFor({}, { roleCode: 'MANAGER', dataScopeRules: [{ dimension: 'salespersonKeys', value: '34' }] })).toBeNull();
  });
});
