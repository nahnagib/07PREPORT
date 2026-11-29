'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDataVersion } from '../components/FilterProvider';
import {
  type NpsEndpoint,
  type NpsScope,
  fetchNpsScore,
  CriticalNumberMissingTrend,
  CriticalNumberOverview,
  CustomerGrowthOverview,
  CustomerGrowthScope,
  DimOption,
  InvoicesEngineOverview,
  InvoicesEngineScope,
  RefreshStatus,
  RevenueTrendOverview,
  TachometerFilters,
  TachometerOverview,
  TachometerTrend,
  fetchProductDashboard,
  fetchSkuTrend,
  fetchProductStatusList,
  type ProductStatusList,
  fetchDebtReport,
  type DebtReportEndpoint,
  type DebtReportScope,
  type ProductDashboardOverview,
  type ProductDashboardPage,
  type ProductDashboardScope,
  type SkuTrend,
  fetchBranches,
  fetchBusinessUnits,
  fetchCriticalNumberMissingTrend,
  fetchCriticalNumberOverview,
  fetchCustomerGroups,
  fetchCustomerGrowthOverview,
  fetchDistributionChannels,
  fetchInvoicesEngineOverview,
  fetchActivityMomentumOverview,
  fetchPipelineHealthOverview,
  fetchPipelineTrendAgingDetails,
  fetchPipelineTrendOverview,
  fetchRefreshStatus,
  fetchRevenueTrendOverview,
  fetchSalespersons,
  fetchTachometerOverview,
  fetchTachometerTrend,
  ActivityMomentumOverview,
  PipelineHealthOverview,
  PipelineTrendOverview,
  type AgingBucketKey,
  type AgingCategory,
  type AgingDetails,
  fetchPeriodTrend,
  type PeriodGranularity,
  type PeriodTrendPath,
} from './api';
import { fetchPeopleOverview, type PeopleOverview } from './salesPeoplePerformance';
import { fetchSalesHierarchy, type SalesHierarchy } from './salesHierarchy';

interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

/**
 * Eternal-skeleton bug fix (Standards Section 3.23): every hook below depends on a `token` from
 * DevAuthProvider. Previously, `load()` just did `if (!token) return;` -- fine while auth is still
 * in flight on first mount, but if the token mint itself fails (backend unreachable, CORS block,
 * ...), `token` stays null forever and `load()` keeps bailing out *without ever setting loading to
 * false or setting an error* -- so every card sat in its initial `{loading:true}` state
 * indefinitely, with nothing on screen to say why. DevAuthProvider does capture that failure in its
 * own `error`, but nothing downstream was reading it.
 *
 * Fix: every hook now also takes `authError` (DevAuthProvider's own error string) and `retryAuth`
 * (re-attempts the token mint). When token is missing *because auth failed* (authError is set),
 * the hook resolves its own state to that same error instead of freezing -- so the card renders
 * the normal ErrorState+Retry UI it already supports, not an infinite skeleton. Its `retry` also
 * calls `retryAuth()` instead of a no-op `load()` in that case, so clicking Retry on any card
 * actually re-attempts the thing that's really broken.
 */
function authGate<T>(
  token: string | null,
  authError: string | null,
  setState: (s: AsyncState<T>) => void,
): boolean {
  if (token) return false;
  if (authError) {
    setState({ data: null, loading: false, error: authError });
  }
  // else: auth is still in flight on first mount -- stay in the initial loading state, `load` will
  // re-run once `token` (or `authError`) changes.
  return true;
}

/** Guards against out-of-order responses: `begin()` returns a check that is true only while no newer
 * request has begun, so a slow stale response can never overwrite a newer one's state. */
function useLatestRequest() {
  const counter = useRef(0);
  return useMemo(
    () => ({
      begin() {
        const id = ++counter.current;
        return () => counter.current === id;
      },
    }),
    [],
  );
}

function makeRetry(token: string | null, retryAuth: () => void, load: () => void): () => void {
  return () => (token ? load() : retryAuth());
}

/** Stable, order-independent string key for an array of filter keys -- used below to decide
 * whether a cascading dependent fetch actually needs to re-run, without retriggering on an
 * unrelated filter field changing (e.g. salespersonKeys must never retrigger the Customer Group
 * fetch, which only depends on companyKeys). */
function keySig(values: Array<string | number> | undefined): string {
  return JSON.stringify([...(values ?? [])].map(String).sort());
}

/**
 * Filter value-lists for the Filters Panel (Standards Section 3.4/4).
 *
 * CASCADING (Company Link + Cascading Filter Bar, 2026-09): `filters` is the current Filter Bar
 * selection. Company (businessUnits) is the top of the cascade and never narrows -- fetched once,
 * same as before. Each of the other four re-fetches whenever its own upstream keys change (Customer
 * Group depends on companyKeys; Distribution Channel on companyKeys+segmentKeys; Branch on those
 * plus channelKeys; Salesperson on all four) -- narrowing, never disabling: at zero upstream
 * selections every endpoint's fast path returns the exact same unnarrowed list as before this
 * feature. Each dependent effect is keyed on a stable, sorted serialization of only its own
 * upstream fields (see keySig) so an unrelated filter change (e.g. salespersonKeys) never
 * retriggers it.
 */
export function useFilterOptions(
  token: string | null,
  authError: string | null,
  retryAuth: () => void,
  filters: TachometerFilters = {},
) {
  const [businessUnits, setBusinessUnits] = useState<AsyncState<DimOption[]>>({ data: null, loading: true, error: null });
  const [customerGroups, setCustomerGroups] = useState<AsyncState<DimOption[]>>({ data: null, loading: true, error: null });
  const [distributionChannels, setDistributionChannels] = useState<AsyncState<DimOption[]>>({ data: null, loading: true, error: null });
  const [branches, setBranches] = useState<AsyncState<DimOption[]>>({ data: null, loading: true, error: null });
  const [salespersons, setSalespersons] = useState<AsyncState<DimOption[]>>({ data: null, loading: true, error: null });

  const companyKeys = filters.companyKeys;
  const segmentKeys = filters.segmentKeys;
  const channelKeys = filters.channelKeys;
  const salesTeamKeys = filters.salesTeamKeys;

  const loadBusinessUnits = useCallback(() => {
    if (authGate(token, authError, setBusinessUnits)) return;
    setBusinessUnits((s) => ({ ...s, loading: true, error: null }));
    fetchBusinessUnits(token as string)
      .then((data) => setBusinessUnits({ data, loading: false, error: null }))
      .catch((err) => setBusinessUnits({ data: null, loading: false, error: err.message }));
  }, [token, authError]);

  const loadCustomerGroups = useCallback(() => {
    if (authGate(token, authError, setCustomerGroups)) return;
    setCustomerGroups((s) => ({ ...s, loading: true, error: null }));
    fetchCustomerGroups(token as string, { companyKeys })
      .then((data) => setCustomerGroups({ data, loading: false, error: null }))
      .catch((err) => setCustomerGroups({ data: null, loading: false, error: err.message }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, authError, keySig(companyKeys)]);

  const loadDistributionChannels = useCallback(() => {
    if (authGate(token, authError, setDistributionChannels)) return;
    setDistributionChannels((s) => ({ ...s, loading: true, error: null }));
    fetchDistributionChannels(token as string, { companyKeys, segmentKeys })
      .then((data) => setDistributionChannels({ data, loading: false, error: null }))
      .catch((err) => setDistributionChannels({ data: null, loading: false, error: err.message }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, authError, keySig(companyKeys), keySig(segmentKeys)]);

  const loadBranches = useCallback(() => {
    if (authGate(token, authError, setBranches)) return;
    setBranches((s) => ({ ...s, loading: true, error: null }));
    fetchBranches(token as string, { companyKeys, segmentKeys, channelKeys })
      .then((data) => setBranches({ data, loading: false, error: null }))
      .catch((err) => setBranches({ data: null, loading: false, error: err.message }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, authError, keySig(companyKeys), keySig(segmentKeys), keySig(channelKeys)]);

  const loadSalespersons = useCallback(() => {
    if (authGate(token, authError, setSalespersons)) return;
    setSalespersons((s) => ({ ...s, loading: true, error: null }));
    fetchSalespersons(token as string, { companyKeys, segmentKeys, channelKeys, salesTeamKeys })
      .then((data) => setSalespersons({ data, loading: false, error: null }))
      .catch((err) => setSalespersons({ data: null, loading: false, error: err.message }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, authError, keySig(companyKeys), keySig(segmentKeys), keySig(channelKeys), keySig(salesTeamKeys)]);

  useEffect(() => {
    loadBusinessUnits();
  }, [loadBusinessUnits]);
  useEffect(() => {
    loadCustomerGroups();
  }, [loadCustomerGroups]);
  useEffect(() => {
    loadDistributionChannels();
  }, [loadDistributionChannels]);
  useEffect(() => {
    loadBranches();
  }, [loadBranches]);
  useEffect(() => {
    loadSalespersons();
  }, [loadSalespersons]);

  const reload = useCallback(() => {
    if (token) {
      loadBusinessUnits();
      loadCustomerGroups();
      loadDistributionChannels();
      loadBranches();
      loadSalespersons();
    } else {
      retryAuth();
    }
  }, [token, retryAuth, loadBusinessUnits, loadCustomerGroups, loadDistributionChannels, loadBranches, loadSalespersons]);

  return { businessUnits, customerGroups, distributionChannels, branches, salespersons, reload };
}

/** Tachometer KPI overview (Part A's /tachometer/overview endpoint). */
export function useTachometerOverview(
  token: string | null,
  anchorDate: string,
  filters: TachometerFilters,
  authError: string | null,
  retryAuth: () => void,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<TachometerOverview>>({
    data: null,
    loading: true,
    error: null,
  });

  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchTachometerOverview(token as string, anchorDate, filters)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, anchorDate, JSON.stringify(filters)]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** Critical Number KPI overview (backend's /critical-number/overview endpoint). Same
 * authGate/makeRetry template as useTachometerOverview. */
export function useCriticalNumberOverview(
  token: string | null,
  anchorDate: string,
  filters: TachometerFilters,
  authError: string | null,
  retryAuth: () => void,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<CriticalNumberOverview>>({
    data: null,
    loading: true,
    error: null,
  });

  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchCriticalNumberOverview(token as string, anchorDate, filters)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, anchorDate, JSON.stringify(filters)]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** Salesforce Performance overview (backend's /sales-people-performance/overview). Same authGate/makeRetry
 * template as useCriticalNumberOverview; `enabled` = the viewer may open the page. */
export function useSalesPeopleOverview(
  token: string | null,
  anchorDate: string,
  filters: TachometerFilters,
  authError: string | null,
  retryAuth: () => void,
  enabled = true,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<PeopleOverview>>({ data: null, loading: true, error: null });

  const load = useCallback(() => {
    if (!enabled) return;
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchPeopleOverview(token as string, anchorDate, filters)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, dataVersion, token, authError, anchorDate, JSON.stringify(filters)]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** Salesforce Performance role views (backend's /sales-people-performance/hierarchy, 2026-11-29). Same template as
 * useSalesPeopleOverview. A failure only hides the role views: the page keeps its Personal figures. */
export function useSalesHierarchy(
  token: string | null,
  anchorDate: string,
  filters: TachometerFilters,
  authError: string | null,
  retryAuth: () => void,
  enabled = true,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<SalesHierarchy>>({ data: null, loading: true, error: null });

  const load = useCallback(() => {
    if (!enabled) return;
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchSalesHierarchy(token as string, anchorDate, filters)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, dataVersion, token, authError, anchorDate, JSON.stringify(filters)]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** Expanded Missing Value / Missing Days breakdown (backend's /critical-number/missing-trend).
 * Only fetches while `enabled` (i.e. while the expanded view is open), so the page's first load
 * isn't slowed by a view most visits never open. */
export function useCriticalNumberMissingTrend(
  token: string | null,
  anchorDate: string,
  filters: TachometerFilters,
  authError: string | null,
  retryAuth: () => void,
  enabled: boolean,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<CriticalNumberMissingTrend>>({
    data: null,
    loading: true,
    error: null,
  });

  const load = useCallback(() => {
    if (!enabled) return;
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchCriticalNumberMissingTrend(token as string, anchorDate, filters)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, dataVersion, token, authError, anchorDate, JSON.stringify(filters)]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** Last Update / Last Refresh Time + staleness (Standards Section 3.4/3.19/3.23). */
export function useRefreshStatus(token: string | null, authError: string | null, retryAuth: () => void) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<RefreshStatus>>({ data: null, loading: true, error: null });

  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchRefreshStatus(token as string)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `latest` is a stable ref (useLatestRequest)
  }, [dataVersion, token, authError]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}


/** Revenue Trend KPI overview (backend's /revenue-trend/overview endpoint). Same
 * authGate/makeRetry template as useCriticalNumberOverview. */
export function useRevenueTrendOverview(
  token: string | null,
  anchorDate: string,
  filters: TachometerFilters,
  authError: string | null,
  retryAuth: () => void,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<RevenueTrendOverview>>({
    data: null,
    loading: true,
    error: null,
  });

  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchRevenueTrendOverview(token as string, anchorDate, filters)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, anchorDate, JSON.stringify(filters)]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/**
 * The trend of a page's period selector (GET <path>/trend?granularity=, backend lib/periods.ts) -- ONE hook for every
 * trend page, so switching Daily / Weekly / Monthly / Yearly reloads only the trend charts, never the page's KPI cards.
 * `extra` carries a page's own selections (e.g. the Invoices Engine class / year page-filter).
 */
export function usePeriodTrend<T>(
  token: string | null,
  path: PeriodTrendPath,
  anchorDate: string,
  filters: TachometerFilters,
  granularity: PeriodGranularity,
  authError: string | null,
  retryAuth: () => void,
  extra: Record<string, string | number | null | undefined> = {},
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<T>>({ data: null, loading: true, error: null });

  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchPeriodTrend<T>(token as string, path, anchorDate, filters, granularity, extra)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, path, anchorDate, granularity, JSON.stringify(filters), JSON.stringify(extra)]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** Invoices Engine KPI overview (backend's /invoices-engine/overview endpoint). Same
 * authGate/makeRetry template as useRevenueTrendOverview, plus a `scope` param (the Sales Trend
 * year / Invoices Classification class page-filter selections) that re-fetches whenever it
 * changes -- these are real backend re-queries, not just a client-side re-render. */
export function useInvoicesEngineOverview(
  token: string | null,
  anchorDate: string,
  filters: TachometerFilters,
  scope: InvoicesEngineScope,
  authError: string | null,
  retryAuth: () => void,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<InvoicesEngineOverview>>({
    data: null,
    loading: true,
    error: null,
  });

  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchInvoicesEngineOverview(token as string, anchorDate, filters, scope)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, anchorDate, JSON.stringify(filters), scope.selectedYear, scope.selectedInvoiceClass]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** Customer Growth KPI overview (backend's /customer-growth/overview endpoint). Same
 * authGate/makeRetry template as useInvoicesEngineOverview, plus a `scope` param (the Customers
 * Trend year page-filter selection) that re-fetches whenever it changes -- a real backend
 * re-query, not just a client-side re-render. */
export function useCustomerGrowthOverview(
  token: string | null,
  anchorDate: string,
  filters: TachometerFilters,
  scope: CustomerGrowthScope,
  authError: string | null,
  retryAuth: () => void,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<CustomerGrowthOverview>>({
    data: null,
    loading: true,
    error: null,
  });

  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchCustomerGrowthOverview(token as string, anchorDate, filters, scope)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, anchorDate, JSON.stringify(filters), scope.selectedYear, scope.selectedCategory]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** Pipeline Health (Full Pipeline) KPI overview (backend's /pipeline-health/overview endpoint). No
 * anchorDate -- the backend anchors it to today, current-year YTD only. Same
 * authGate/makeRetry template as every other overview hook. */
export function usePipelineHealthOverview(
  token: string | null,
  filters: TachometerFilters,
  authError: string | null,
  retryAuth: () => void,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const year = new Date().getFullYear();
  const [state, setState] = useState<AsyncState<PipelineHealthOverview>>({
    data: null,
    loading: true,
    error: null,
  });

  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchPipelineHealthOverview(token as string, filters)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // `year` is part of the dependency list so a session that crosses New Year's never reuses a
    // previous year's figures (the Pipeline pages are strictly current-year YTD).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, year, JSON.stringify(filters)]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** Pipeline Trend KPI overview (backend's /pipeline-trend/overview endpoint). Same
 * authGate/makeRetry template as every other overview hook; no scope param -- read-only page. */
/** Pipeline Trend aging drill-down: the records behind one clicked bucket. Idle (no request) while
 * `selection` is null. */
export function usePipelineTrendAgingDetails(
  token: string | null,
  anchorDate: string,
  filters: TachometerFilters,
  selection: { category: AgingCategory; bucket: AgingBucketKey } | null,
  authError: string | null,
  retryAuth: () => void,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<AgingDetails>>({ data: null, loading: false, error: null });

  const load = useCallback(() => {
    if (!selection) {
      latest.begin();
      setState({ data: null, loading: false, error: null });
      return;
    }
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchPipelineTrendAgingDetails(token as string, anchorDate, filters, selection.category, selection.bucket)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, anchorDate, JSON.stringify(filters), selection?.category, selection?.bucket]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

export function usePipelineTrendOverview(
  token: string | null,
  anchorDate: string,
  filters: TachometerFilters,
  authError: string | null,
  retryAuth: () => void,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<PipelineTrendOverview>>({
    data: null,
    loading: true,
    error: null,
  });

  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchPipelineTrendOverview(token as string, anchorDate, filters)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, anchorDate, JSON.stringify(filters)]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** Activity Momentum KPI overview (backend's /activity-momentum/overview endpoint). Same
 * authGate/makeRetry template as every other overview hook. */
export function useActivityMomentumOverview(
  token: string | null,
  anchorDate: string,
  filters: TachometerFilters,
  authError: string | null,
  retryAuth: () => void,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<ActivityMomentumOverview>>({
    data: null,
    loading: true,
    error: null,
  });

  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchActivityMomentumOverview(token as string, anchorDate, filters)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, anchorDate, JSON.stringify(filters)]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** Monthly trend series (Revenue/Volume/ASP/Monthly Achievement charts). */
export function useTachometerTrend(
  token: string | null,
  anchorDate: string,
  filters: TachometerFilters,
  authError: string | null,
  retryAuth: () => void,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<TachometerTrend>>({ data: null, loading: true, error: null });

  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchTachometerTrend(token as string, anchorDate, filters)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, anchorDate, JSON.stringify(filters)]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** Product pages' data -- same authGate/AsyncState/makeRetry template as every other overview hook. */
/** SKU Trend of the Product Portfolio page (Company + To Date of the Product pages' filters, the selected period). */
export function useSkuTrend(token: string | null, authError: string | null, retryAuth: () => void, scope: ProductDashboardScope, granularity: PeriodGranularity) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<SkuTrend>>({ data: null, loading: true, error: null });

  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchSkuTrend(token as string, scope, granularity)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, granularity, scope.company, scope.toDate]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

export function useProductDashboard(
  token: string | null,
  authError: string | null,
  retryAuth: () => void,
  page: ProductDashboardPage,
  scope: ProductDashboardScope = {},
  enabled = true,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<ProductDashboardOverview>>({ data: null, loading: enabled, error: null });

  const load = useCallback(() => {
    if (!enabled) {
      setState({ data: null, loading: false, error: null });
      return;
    }
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchProductDashboard(token as string, page, scope)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, page, JSON.stringify(scope), enabled]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/** The BCG page's status table (GET /product-dashboard/bcg-matrix/products, 2026-11-15). */
export function useProductStatusList(token: string | null, authError: string | null, retryAuth: () => void, scope: ProductDashboardScope = {}) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<ProductStatusList>>({ data: null, loading: true, error: null });
  const load = useCallback(() => {
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchProductStatusList(token as string, scope)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, JSON.stringify(scope)]);
  useEffect(() => {
    load();
  }, [load]);
  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/**
 * One Debt Report endpoint (GET /debt-report/<endpoint>) for the given scope. `extra` carries endpoint-specific
 * parameters (the drill-down's customerKey). Same auth gate / latest-request / data-version reload as every hook.
 */
export function useDebtReport<T>(
  token: string | null,
  authError: string | null,
  retryAuth: () => void,
  endpoint: DebtReportEndpoint,
  scope: DebtReportScope,
  extra: Record<string, string | number> = {},
  enabled = true,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<T> & { scopeKey?: string }>({ data: null, loading: enabled, error: null });

  const load = useCallback(() => {
    if (!enabled) {
      setState({ data: null, loading: false, error: null });
      return;
    }
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchDebtReport<T>(token as string, endpoint, scope, extra)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null, scopeKey: JSON.stringify(scope) }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, endpoint, JSON.stringify(scope), JSON.stringify(extra), enabled]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}

/**
 * One NPS Score endpoint (meta / overview / low-ratings / comments) for the global filters + the page's date range.
 * Same auth gate / latest-request / data-version reload as every hook; `enabled` false = not requested (e.g. the
 * comments without the nps_comments permission).
 */
export function useNpsScore<T>(
  token: string | null,
  authError: string | null,
  retryAuth: () => void,
  endpoint: NpsEndpoint,
  scope: NpsScope,
  extra: Record<string, string | number> = {},
  enabled = true,
) {
  const dataVersion = useDataVersion();
  const latest = useLatestRequest();
  const [state, setState] = useState<AsyncState<T>>({ data: null, loading: enabled, error: null });

  const load = useCallback(() => {
    if (!enabled) {
      setState({ data: null, loading: false, error: null });
      return;
    }
    if (authGate(token, authError, setState)) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    const isCurrent = latest.begin();
    fetchNpsScore<T>(token as string, endpoint, scope, extra)
      .then((data) => isCurrent() && setState({ data, loading: false, error: null }))
      .catch((err) => isCurrent() && setState({ data: null, loading: false, error: err.message ?? 'Failed to load.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion, token, authError, endpoint, JSON.stringify(scope), JSON.stringify(extra), enabled]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, retry: makeRetry(token, retryAuth, load) };
}
