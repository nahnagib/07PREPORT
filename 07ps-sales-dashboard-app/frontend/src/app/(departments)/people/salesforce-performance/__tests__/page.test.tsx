import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import Page from '../page';
import { fetchPeopleOverview, type ContributionAtom, type PeopleStatus } from '../../../../../lib/salesPeoplePerformance';
import { fetchSalesHierarchy } from '../../../../../lib/salesHierarchy';

const state = vi.hoisted(() => ({
  anchorDate: '2026-02-15', effectiveFilters: { segmentKeys: [1, 2] }, isAtDefaults: true,
  resetFilters: vi.fn(), onAnchorDateChange: vi.fn(),
}));
const filterBar = vi.hoisted(() => ({
  props: {} as { onReset?: () => void; isPristine?: boolean; salespersons?: { salesperson_name: string }[] },
}));
const nav = vi.hoisted(() => ({ active: undefined as string | undefined }));
const charts = vi.hoisted(() => ({ bars: [] as Record<string, unknown>[], lines: [] as Record<string, unknown>[] }));
const auth = vi.hoisted(() => ({ user: null as null | { isAdmin: boolean; role: { label: string }; fullName: string } }));
vi.mock('../../../../../lib/AuthProvider', () => ({ useAuth: () => ({ token: 'test', user: auth.user, canView: () => true, retryAuth: vi.fn(), logout: vi.fn() }) }));
vi.mock('../../../../../components/FilterProvider', () => ({
  useFilterState: () => state,
  useScopedFilterOptions: () => ({ salespersons: { data: [
    { salesperson_key: 1, salesperson_name: 'Omar' },
    { salesperson_key: 81, salesperson_name: 'Sales Person 2' },
    { salesperson_key: 82, salesperson_name: 'Salers Person 3' },
    { salesperson_key: 9004, salesperson_name: 'Vacant - TK-EST-BB-S25' },
  ] } }),
  useDataVersion: () => 0,
}));
vi.mock('../../../../../components/standardFilterBarProps', () => ({ standardFilterBarProps: () => ({}) }));
vi.mock('../../../../../lib/hooks', async () => ({
  ...await vi.importActual('../../../../../lib/hooks'),
  useRefreshStatus: () => ({ data: null }),
}));
vi.mock('../../../../../components/AppHeader', () => ({ AppHeader: () => null }));
vi.mock('../../../../../components/FilterBar', () => ({
  FilterBar: (props: { onReset?: () => void; isPristine?: boolean }) => {
    filterBar.props = props;
    return <button type="button" onClick={props.onReset}>Reset filters</button>;
  },
}));
vi.mock('../../../../../components/BottomNavBar', () => ({
  BottomNavBar: ({ active }: { active?: string }) => { nav.active = active; return null; },
}));
vi.mock('../../../../../components/ValidationStatusBar', () => ({ ValidationStatusBar: () => null }));
vi.mock('../../../../../components/RefreshFooter', () => ({ RefreshFooter: () => null }));
vi.mock('../../../../../components/AuthGuard', () => ({ PermissionGuard: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../../../../../lib/salesPeoplePerformance', async () => ({
  ...await vi.importActual('../../../../../lib/salesPeoplePerformance'),
  fetchPeopleOverview: vi.fn(),
}));
vi.mock('../../../../../lib/salesHierarchy', async () => ({
  ...await vi.importActual('../../../../../lib/salesHierarchy'),
  fetchSalesHierarchy: vi.fn(),
}));
type GridColumn = { key: string; header: string; render?: (r: Record<string, unknown>) => React.ReactNode };
vi.mock('@07ps/ui', () => ({
  Card: ({ children, ...rest }: React.HTMLAttributes<HTMLDivElement>) => <div {...rest}>{children}</div>,
  ChartPanel: ({ children, title, headerActions }: { children: React.ReactNode; title: string; headerActions?: React.ReactNode }) =>
    <section aria-label={title}>{headerActions}{children}</section>,
  DataGrid: ({ columns, rows, getRowId, onRowClick }: { columns: GridColumn[]; rows: Record<string, unknown>[];
    getRowId: (r: Record<string, unknown>) => string; onRowClick?: (r: Record<string, unknown>) => void }) =>
    <table><thead><tr>{columns.map((c) => <th key={c.key}>{c.header}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr key={getRowId(r)} onClick={() => onRowClick?.(r)}>
        {columns.map((c) => <td key={c.key}>{c.render ? c.render(r) : String(r[c.key])}</td>)}</tr>)}</tbody></table>,
  Select: ({ label, options, value, onChange }: { label: string; options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) =>
    <select aria-label={label} value={value[0]} onChange={(e) => onChange([e.target.value])}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>,
  Button: ({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button type="button" {...rest}>{children}</button>,
  TrendChart: () => <div>Monthly revenue chart</div>, LoadingSkeleton: () => <div>Loading</div>,
  EmptyState: ({ message }: { message: string }) => <p>{message}</p>,
  ErrorState: ({ message, onRetry }: { message: string; onRetry: () => void }) => <div role="alert">{message}<button onClick={onRetry}>Retry</button></div>,
  // the help's title and notes as attributes (2026-11-16: the Team tiers "?" names a director seat nobody holds)
  VisualInfoIcons: ({ title, help }: { title: string; help?: { notes?: string } }) => <span data-testid="visual-info" data-title={title} data-notes={help?.notes ?? ''} />, chartTooltipProps: {}, tooltipBoxStyle: {}, exportRowsAsPdf: vi.fn(), useCanExport: () => true,
  DISPLAY_LOCALE: 'en-GB',
}));
vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  BarChart: ({ data }: { data: Record<string, unknown>[] }) => { charts.bars = data; return <div>Status mix chart</div>; },
  LineChart: ({ data, children }: { data: Record<string, unknown>[]; children: React.ReactNode }) => {
    charts.lines = data;
    return <div data-testid="mom">{children}</div>;
  },
  Line: ({ dataKey, hide }: { dataKey: string; hide?: boolean }) => (hide ? null : <span data-testid={`line-${dataKey}`} />),
  PieChart: () => <div>Contribution pie</div>, Pie: () => null, Cell: () => null, Sector: () => null, LabelList: () => null,
  ReferenceLine: () => null,
  Bar: () => null, CartesianGrid: () => null, Legend: () => null, Tooltip: () => null, XAxis: () => null, YAxis: () => null,
}));

const statuses = [
  { key: 'critical', label: 'Critical', range: '≤50%', benchmark: 0.05, direction: 'max' },
  { key: 'need_attention', label: 'Need attention', range: '>50–90%', benchmark: 0.10, direction: 'max' },
  { key: 'behind_target', label: 'Behind target', range: '>90–<100%', benchmark: 0.15, direction: 'max' },
  { key: 'on_target', label: 'On target', range: '100–110%', benchmark: 0.50, direction: 'min' },
  { key: 'top_performer', label: 'Top performer', range: '>110%', benchmark: 0.20, direction: 'min' },
] as const;
function person(key: number, name: string, actual: number, status: PeopleStatus, target = 100) {
  const figures = { actual, target, achievement: actual / target, variance: actual - target, variancePct: (actual - target) / target, status };
  return { key, name, ...figures, lastYear: 30, fullYearTarget: target * 12, months: ['2026-01', '2026-02'].map((month) => ({
    ...figures, month, through: `${month}-15`, previousActual: 20, momVariancePct: actual / 20 - 1,
    achievementChange: 0.1, previousStatus: status,
  })) };
}
const team = [
  person(1, 'Amal', 40, 'critical'),
  person(2, 'Omar', 150, 'top_performer'),
  person(3, 'Basma', 20, 'critical'),
  person(4, 'Hadi', 45, 'critical'),
  person(5, 'Ziad', 10, 'critical'),
  person(6, 'Sara', 120, 'top_performer'),
  person(7, 'Wide', 390, 'critical', 1000),
];
const atom = (personKey: number, companyKey: number, companyName: string, segmentKey: number, segmentName: string,
  teamKey: string, revenue: number): ContributionAtom => ({ personKey, companyKey, companyName, segmentKey, segmentName,
  teamKey, teamName: `Team ${teamKey}`, revenue, target: 100 });
const contributions = [
  atom(1, 1, 'Majaal', 1, 'B2B', 'A', 40),
  atom(4, 1, 'Majaal', 1, 'B2B', 'A', 45),
  atom(2, 1, 'Majaal', 2, 'B2C', 'B', 150),
  atom(3, 3, 'Tika', 1, 'B2B', 'C', 20),
];
beforeEach(() => {
  vi.clearAllMocks();
  state.isAtDefaults = true;
  vi.mocked(fetchPeopleOverview).mockResolvedValue({ anchorDate: '2026-02-15', monthsElapsed: 1.5, statuses: [...statuses], people: team,
    contributions });
  window.history.replaceState(null, '', '/'); // ?tier= / ?person= / ?view= live in the URL: every test starts clean
  // No role views unless a test sets them (role-views.test.tsx covers them).
  vi.mocked(fetchSalesHierarchy).mockResolvedValue({ available: false, anchorDate: '2026-02-15', roles: [], teams: [] });
});
afterEach(cleanup);

const topCard = (name: string) => within(screen.getByRole('region', { name: 'Top people by category' })).getByRole('region', { name });
const shown = (name: string) => within(topCard(name)).queryAllByRole('button').map((b) => b.getAttribute('aria-label'));

describe('Salesforce Performance: top people by category', () => {
  it('shows only the #1 person: best for good statuses, worst variance for the others', async () => {
    render(<Page />);
    await screen.findByRole('region', { name: 'Top people by category' });
    expect(shown('Top performer')).toEqual(['Omar']);
    // Worst by variance % to YTD target: Ziad −90% (Wide is −61%).
    expect(shown('Critical')).toEqual(['Ziad']);
    expect(topCard('Critical').textContent).toContain('−90.00%'); // one minus sign (U+2212) for the amount and the %
    expect(topCard('Critical').textContent).toContain('−LYD 90 vs target');
    expect(topCard('Critical').textContent).toContain('LYD 10 of LYD 100');
    expect(topCard('Top performer').textContent).toContain('+LYD 50 vs target');
    expect(within(topCard('On target')).getByText('No one in this tier')).toBeTruthy();
    expect(screen.queryByText(/Show all/)).toBeNull();
  });
  it('always ranks by variance % to YTD target, with no measure toggle', async () => {
    vi.mocked(fetchPeopleOverview).mockResolvedValue({ anchorDate: '2026-02-15', monthsElapsed: 1.5, statuses: [...statuses], contributions,
      people: [...team, person(8, 'Big gap', 4000, 'critical', 10000)] });
    render(<Page />);
    await screen.findByRole('region', { name: 'Top people by category' });
    expect(screen.queryByRole('group', { name: 'Rank by' })).toBeNull();
    // Ziad −90% is the worst by %, although Big gap is LYD −6,000.
    expect(shown('Critical')).toEqual(['Ziad']);
  });
  it('fills the first slot with Team pulse, or the selected person\'s pulse', async () => {
    render(<Page />);
    const pulse = await screen.findByRole('region', { name: 'Team pulse' });
    // 775 of 1,600 YTD; full year 19,200; (19,200 − 775) ÷ 10.5 months left; 775 ÷ 1.5 months.
    expect(pulse.textContent).toContain('48.44%');
    expect(pulse.textContent).toContain('−LYD 825 behind YTD target');
    expect(pulse.textContent).toContain('Need LYD 1.8K/month');
    expect(pulse.textContent).toContain('running LYD 517/month');
    fireEvent.click(screen.getByRole('button', { name: 'Omar' }));
    expect(pulse.textContent).toContain('Pulse · Omar');
    expect(pulse.textContent).toContain('150.00%');
    expect(pulse.textContent).toContain('+LYD 50 ahead of YTD target');
  });
  it('name search picks the #1 among matching people', async () => {
    render(<Page />);
    await screen.findByRole('region', { name: 'Top people by category' });
    fireEvent.change(screen.getByLabelText('Search sales people'), { target: { value: 'ma' } });
    expect(shown('Critical')).toEqual(['Basma']);
    expect(shown('Top performer')).toEqual(['Omar']);
    fireEvent.change(screen.getByLabelText('Search sales people'), { target: { value: 'zi' } });
    expect(within(topCard('Top performer')).getByText('No one matches this search')).toBeTruthy();
  });
});

describe('Salesforce Performance: status cards, charts and table', () => {
  it('cards show headcount and YTD variance in LYD and percent', async () => {
    render(<Page />);
    const summary = await screen.findByRole('region', { name: 'YTD tier summary' });
    const total = within(summary).getByRole('button', { name: /Total sales people/ });
    expect(total.textContent).toContain('7');
    // (775 − 1600) ÷ 1600
    // the amount and the % are separate elements (the % a pill), both with U+2212, no "·" between them
    expect(within(total).getByTestId('variance-amount').textContent).toBe('−LYD 825');
    expect(within(total).getByTestId('variance-pct').textContent).toBe('−51.56%');
    expect(total.textContent).not.toMatch(/ · |-\d/);
    expect(total.textContent).toContain('vs YTD target');
    const critical = within(summary).getByRole('button', { name: /^Critical/ });
    // (505 − 1400) ÷ 1400
    expect(within(critical).getByTestId('variance-amount').textContent).toBe('−LYD 895');
    expect(within(critical).getByTestId('variance-pct').textContent).toBe('−63.93%');
    expect(summary.textContent).not.toMatch(/Achievement|Benchmark/);
    expect(document.body.textContent).not.toContain('No target');
    expect(nav.active).toBe('Salesforce Performance');
    expect(filterBar.props.salespersons?.map((option) => option.salesperson_name)).toEqual(['Omar']);
  });
  it('a status card filters the table; Total shows everyone again', async () => {
    render(<Page />);
    const summary = await screen.findByRole('region', { name: 'YTD tier summary' });
    const criticalCard = within(summary).getByRole('button', { name: /^Critical/ });
    expect(criticalCard.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(criticalCard, { key: 'Enter' });
    expect(criticalCard.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('region', { name: 'Performance details · 5' })).toBeTruthy();
    expect(screen.getByRole('table').textContent).not.toContain('Omar');
    fireEvent.click(within(summary).getByRole('button', { name: /Total sales people/ }));
    expect(screen.getByRole('region', { name: 'Performance details · 7' })).toBeTruthy();
  });
  it('status mix compares team headcount shares against minimums and caps, starting at YTD', async () => {
    const largerTeam = [...team, ...Array.from({ length: 24 }, (_, i) => person(i + 8, `Person ${i + 8}`, 20, 'critical'))];
    vi.mocked(fetchPeopleOverview).mockResolvedValue({
      anchorDate: '2026-02-15', monthsElapsed: 1.5, statuses: [...statuses], contributions, people: largerTeam,
    });
    render(<Page />);
    await screen.findByRole('region', { name: 'Tier mix' });
    const month = screen.getByLabelText('Month') as HTMLSelectElement;
    expect(month.value).toBe('ytd');
    expect([...month.options].map((o) => o.value)).toEqual(['2026-02', '2026-01', 'ytd']);
    expect(charts.bars.map((r) => r.status)).toEqual(['top_performer', 'on_target', 'behind_target', 'need_attention', 'critical']);
    expect(charts.bars.reduce((sum, row) => sum + Number(row.share), 0)).toBeCloseTo(1);
    expect(charts.bars[0]).toMatchObject({
      count: 2, share: 2 / 31, peopleLabel: '2 · 6.5%', benchmarkLabel: '≥20%', gap: '13.5 pp short', met: false,
    });
    expect(charts.bars[2]).toMatchObject({ count: 0, benchmarkLabel: '≤15%', gap: '15.0 pp below cap', met: true });
    expect(charts.bars[4]).toMatchObject({ count: 29, benchmarkLabel: '≤5%', gap: '88.5 pp over cap', met: false });
    fireEvent.change(month, { target: { value: '2026-02' } });
    expect(month.value).toBe('2026-02');
    expect(charts.bars[0]).toMatchObject({ count: 2, share: 2 / 31 });
  });
  it('status mix with a person selected shows only their row and a note', async () => {
    render(<Page />);
    fireEvent.click(await screen.findByRole('button', { name: 'Omar' }));
    expect(charts.bars.map((r) => r.status)).toEqual(['top_performer']);
    expect(charts.bars[0]).toMatchObject({ count: 2, share: 2 / 7 });
    expect(screen.getByRole('note').textContent).toBe('Omar was top performer YTD');
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-02' } });
    expect(screen.getByRole('note').textContent).toBe('Omar was top performer in Feb 2026');
    expect(screen.getByRole('region', { name: 'Tier mix' }).textContent).toContain('monthly tier');
  });
  it('MoM by tier: people per tier per month (adding up to the headcount); the legend toggles a line', async () => {
    render(<Page />);
    await screen.findByTestId('mom');
    expect(charts.lines).toHaveLength(2);
    expect(charts.lines[0]).toMatchObject({ top_performer: 2, critical: 5, on_target: 0, people: 7 });
    expect((charts.lines[0] as { statuses: { top_performer: { names: string[]; achievement: number } } }).statuses.top_performer)
      .toMatchObject({ names: ['Omar', 'Sara'], achievement: 270 / 200 });
    expect(screen.getByTestId('mom-caption').textContent)
      .toBe("People per tier each month · 7 people · people with no target that month aren't counted");
    const toggle = within(screen.getByRole('group', { name: 'Show tiers' })).getByRole('button', { name: 'Critical' });
    expect(screen.getByTestId('line-critical')).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('line-critical')).toBeNull();
  });
  it('person contribution drills company > segment > team > person and back', async () => {
    render(<Page />);
    const pie = await screen.findByRole('region', { name: 'Person contribution' });
    const slices = () => within(pie).getAllByRole('listitem').map((li) => li.textContent);
    expect(slices()).toEqual(['Majaal92.16%', 'Tika7.84%']);
    fireEvent.click(within(pie).getByRole('button', { name: /^Majaal/ }));
    expect(slices()).toEqual(['B2C63.83%', 'B2B36.17%']);
    fireEvent.click(within(pie).getByRole('button', { name: /^B2B/ }));
    expect(slices()).toEqual(['Team A100.00%']);
    fireEvent.click(within(pie).getByRole('button', { name: /^Team A/ }));
    expect(slices()).toEqual(['Hadi52.94%', 'Amal47.06%']);
    expect((within(pie).getByRole('button', { name: /^Hadi/ }) as HTMLButtonElement).disabled).toBe(true);
    const crumbs = within(pie).getByRole('navigation', { name: 'Contribution level' });
    expect(within(crumbs).getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'Majaal', 'B2B', 'Team A']);
    fireEvent.click(within(crumbs).getByRole('button', { name: 'Majaal' }));
    expect(slices()).toEqual(['B2C63.83%', 'B2B36.17%']);
    fireEvent.click(within(crumbs).getByRole('button', { name: 'All' }));
    expect(slices()).toEqual(['Majaal92.16%', 'Tika7.84%']);
  });
  it('selecting a person opens their team, highlights them and shows their share at every level', async () => {
    render(<Page />);
    fireEvent.click(within(await screen.findByRole('table')).getByText('Amal'));
    const pie = screen.getByRole('region', { name: 'Person contribution' });
    const crumbs = within(pie).getByRole('navigation', { name: 'Contribution level' });
    expect(within(crumbs).getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'Majaal', 'B2B', 'Team A']);
    expect(within(pie).getByRole('button', { name: /^Amal/ }).getAttribute('data-highlighted')).toBe('true');
    expect(within(pie).getByRole('button', { name: /^Hadi/ }).getAttribute('data-dimmed')).toBe('true');
    // 40 of Team A 85, of B2B 85, of Majaal 235, of everyone 255.
    expect(within(pie).getByLabelText('Amal share of YTD actual').textContent)
      .toBe('Share of Team: 47.06% · Segment: 47.06% · Company: 17.02% · Group: 15.69% · Total: 15.69%');
    fireEvent.click(within(crumbs).getByRole('button', { name: 'All' }));
    expect(within(pie).getByRole('button', { name: /^Majaal/ }).getAttribute('data-highlighted')).toBe('true');
    expect(within(pie).getByRole('button', { name: /^Tika/ }).getAttribute('data-dimmed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(within(crumbs).getAllByRole('button').map((b) => b.textContent)).toEqual(['All']);
    expect(within(pie).queryByLabelText('Amal share of YTD actual')).toBeNull();
  });
  it('the page order ends with the details table', async () => {
    render(<Page />);
    await screen.findByRole('region', { name: 'Top people by category' });
    const order = [...document.querySelectorAll('main section[aria-label]')].map((s) => s.getAttribute('aria-label'));
    expect(order).toEqual(['YTD tier summary', 'Top people by category', 'Tier mix', 'MoM performance by tier',
      'Person contribution', 'Actual vs target by month', 'Performance details · 7']);
  });
  it('a top person or a table row selects that person; Clear selection clears it', async () => {
    render(<Page />);
    const omar = await screen.findByRole('button', { name: 'Omar' });
    fireEvent.click(omar);
    expect(omar.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Selected: Omar')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Performance details · 1' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    fireEvent.click(within(screen.getByRole('table')).getByText('Amal'));
    expect(screen.getByText('Selected: Amal')).toBeTruthy();
  });
  it('the FilterBar Reset also clears the page status, search and person', async () => {
    render(<Page />);
    const summary = await screen.findByRole('region', { name: 'YTD tier summary' });
    fireEvent.click(within(summary).getByRole('button', { name: /^Critical/ }));
    expect(filterBar.props.isPristine).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(state.resetFilters).toHaveBeenCalled();
    expect(within(summary).getByRole('button', { name: /Total sales people/ }).getAttribute('aria-pressed')).toBe('true');
  });
  it('handles a failed request with a working retry', async () => {
    vi.mocked(fetchPeopleOverview).mockRejectedValueOnce(new Error('Unavailable'));
    render(<Page />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('region', { name: 'YTD tier summary' });
  });
});

describe('Salesforce Performance: a Team tiers card filters the whole page (2026-11-15)', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  it('every section follows the tier; the other cards dim; a chip shows it; the URL keeps it', async () => {
    render(<Page />);
    const summary = await screen.findByRole('region', { name: 'YTD tier summary' });
    fireEvent.click(within(summary).getByRole('button', { name: /^Top performer/ }));
    // cards: the chosen one pressed, the others (Total included) dimmed
    expect(within(summary).getByRole('button', { name: /^Top performer/ }).getAttribute('aria-pressed')).toBe('true');
    expect(within(summary).getByRole('button', { name: /^Critical/ }).getAttribute('data-dimmed')).toBe('true');
    expect(within(summary).getByRole('button', { name: /Total sales people/ }).getAttribute('data-dimmed')).toBe('true');
    // chip + URL
    expect(screen.getByTestId('tier-filter-chip').textContent).toContain('Tier: Top performer');
    expect(window.location.search).toBe('?tier=top_performer');
    // Top people: only the tier's card, and the Team pulse of its people (Omar 150 + Sara 120 of 200)
    const top = screen.getByRole('region', { name: 'Top people by category' });
    expect(within(top).queryByRole('region', { name: 'Critical' })).toBeNull();
    expect(within(top).getByRole('region', { name: 'Top performer' })).toBeTruthy();
    const pulse = within(top).getByRole('region', { name: 'Team pulse' });
    expect(pulse.textContent).toContain('Pulse · Top performer (2 people)');  // the tier's people, not the company figure
    expect(pulse.textContent).toContain('135.00%');
    // the people table: that tier only
    expect(screen.getByRole('region', { name: 'Performance details · 2' })).toBeTruthy();
    expect(screen.getByRole('table').textContent).not.toContain('Amal');
    // MoM: that tier's line only
    expect(within(screen.getByRole('group', { name: 'Show tiers' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['Top performer']);
  });

  it('clicking the card again, Total, or the chip clears it (URL too)', async () => {
    render(<Page />);
    const summary = await screen.findByRole('region', { name: 'YTD tier summary' });
    const critical = within(summary).getByRole('button', { name: /^Critical/ });
    fireEvent.click(critical);
    fireEvent.click(critical);
    expect(screen.queryByTestId('tier-filter-chip')).toBeNull();
    expect(window.location.search).toBe('');
    fireEvent.click(critical);
    fireEvent.click(within(summary).getByRole('button', { name: /Total sales people/ }));
    expect(screen.getByRole('region', { name: 'Performance details · 7' })).toBeTruthy();
    fireEvent.click(critical);
    fireEvent.click(screen.getByRole('button', { name: /Clear the tier filter/ }));
    expect(screen.queryByTestId('tier-filter-chip')).toBeNull();
    expect(within(screen.getByRole('group', { name: 'Show tiers' })).getAllByRole('button')).toHaveLength(5);
  });

  it('a shared link (?tier=critical) opens the page filtered; an unknown tier is ignored', async () => {
    window.history.replaceState(null, '', '/?tier=critical');
    render(<Page />);
    await screen.findByRole('region', { name: 'YTD tier summary' });
    expect(await screen.findByTestId('tier-filter-chip')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Performance details · 5' })).toBeTruthy();
    cleanup();
    window.history.replaceState(null, '', '/?tier=nonsense');
    render(<Page />);
    await screen.findByRole('region', { name: 'YTD tier summary' });
    expect(screen.queryByTestId('tier-filter-chip')).toBeNull();
  });
});

describe('Salesforce Performance: company total = Tachometer, directors as people, reconciliation (2026-11-16)', () => {
  const company = { actual: 1500, target: 1600, achievement: 0.9375, variance: -100, variancePct: -0.0625, status: 'behind_target', fullYearTarget: 19200 };
  // the B2B Director (2026-11-17: a TargetLevel = Director row of sales_targets.xlsx): a person like any other, under their own
  // SalespersonKey, with the channel's actual and their own Director target
  const nour = person(54, 'Mustapha Shaddad', 2000, 'top_performer', 800);
  const reconciliation = {
    listed: { actual: 775, target: 1600 }, gap: { actual: 725, target: 0 },
    rows: [{ key: 50, name: 'No-target person', reason: 'no_target', actual: 700, target: 0 }, { key: null, name: 'Unassigned', reason: 'unassigned', actual: 25, target: 0 }],
  };
  beforeEach(() => {
    vi.mocked(fetchPeopleOverview).mockResolvedValue({ anchorDate: '2026-02-15', monthsElapsed: 1.5, statuses: [...statuses],
      contributions, company, people: [...team, nour], directorVacancies: ['B2C Director'], reconciliation } as never);
  });
  afterEach(() => { auth.user = null; window.history.replaceState(null, '', '/'); });

  it('Team pulse and the Total card show the company figures (the Tachometer), not the sum of the listed people', async () => {
    render(<Page />);
    const pulse = await screen.findByRole('region', { name: 'Team pulse' });
    expect(pulse.textContent).toContain('Team pulse');
    expect(pulse.textContent).toContain('93.75%');
    const total = within(screen.getByRole('region', { name: 'YTD tier summary' })).getByRole('button', { name: /Total sales people/ });
    expect(total.textContent).toContain('8');                                         // the people count, the director included
    expect(within(total).getByTestId('variance-amount').textContent).toBe('−LYD 100');
    expect(within(total).getByTestId('variance-pct').textContent).toBe('−6.25%');
  });

  it('directors are people: no Directors section, no director label; in the tiers (counts and LYD sums), top people and the list', async () => {
    render(<Page />);
    await screen.findByRole('region', { name: 'Team pulse' });
    expect(screen.queryByTestId('directors-row')).toBeNull();
    expect([...document.querySelectorAll('section[aria-label]')].map((e) => e.getAttribute('aria-label'))).not.toContain('Directors');
    // best Top performer by variance %: Mustapha Shaddad (+150%), shown exactly like a sales person
    const top = screen.getByRole('region', { name: 'Top performer' });
    expect(top.textContent).toContain('Mustapha Shaddad');
    expect(screen.queryByTestId('director-label')).toBeNull();
    expect(document.body.textContent).not.toContain('Director · B2B');
    // the Top performer tier counts the director and adds their LYD like anyone's (+70 of the others, +1,200 of the director)
    const summary = screen.getByRole('region', { name: 'YTD tier summary' });
    const tier = within(summary).getByRole('button', { name: /^Top performer: 3 people/ });
    expect(within(tier).getByTestId('variance-amount').textContent).toBe('+LYD 1.3K');
    const details = screen.getByRole('region', { name: 'Performance details · 8' });
    expect(details.textContent).toContain('Mustapha Shaddad');
    // the search finds the director like anyone
    fireEvent.change(screen.getByRole('textbox', { name: 'Search sales people' }), { target: { value: 'shad' } });
    expect(screen.getByRole('region', { name: 'Performance details · 1' }).textContent).toContain('Mustapha Shaddad');
  });

  it('a seat nobody holds is no person card: "B2C Director: not assigned." in the Team tiers "?"', async () => {
    render(<Page />);
    const summary = await screen.findByRole('region', { name: 'YTD tier summary' });
    expect(screen.queryByText(/Not assigned/)).toBeNull();
    const help = within(summary).getAllByTestId('visual-info').find((e) => e.getAttribute('data-title') === 'Team tiers')!;
    expect(help.getAttribute('data-notes')).toContain('B2C Director: not assigned.');
  });

  it('a director alone (selected) shows their own figures in the pulse', async () => {
    render(<Page />);
    const top = await screen.findByRole('region', { name: 'Top performer' });
    fireEvent.click(within(top).getByRole('button', { name: 'Mustapha Shaddad' }));
    const pulse = await screen.findByRole('region', { name: 'Team pulse' });
    await vi.waitFor(() => expect(pulse.textContent).toContain('Pulse · Mustapha Shaddad'));
    expect(pulse.textContent).toMatch(/250(\.0+)?%/);
  });

  it('a shared link with ?channel=B2C opens the page on that channel', async () => {
    window.history.replaceState(null, '', '/?channel=B2C');
    render(<Page />);
    await vi.waitFor(() => expect(vi.mocked(fetchPeopleOverview).mock.calls.at(-1)?.[2]).toMatchObject({ segmentKeys: [2] }));
  });

  it('the reconciliation line is for admins only and opens the breakdown by reason and salesperson', async () => {
    render(<Page />);
    await screen.findByRole('region', { name: 'Team pulse' });
    expect(screen.queryByTestId('salesforce-reconciliation')).toBeNull();
    cleanup();
    auth.user = { isAdmin: true, role: { label: 'Admin' }, fullName: 'Admin' };
    render(<Page />);
    const line = await screen.findByTestId('salesforce-reconciliation');
    expect(line.textContent).toContain('of sales and');
    expect(line.textContent).toContain('are not on any listed person');
    fireEvent.click(within(line).getByTestId('salesforce-reconciliation-open'));
    const table = screen.getByTestId('reconciliation-table');
    expect(table.textContent).toContain('No target');
    expect(table.textContent).toContain('No-target person');
    expect(table.textContent).toContain('Unassigned');
  });
});

// Role views (2026-11-29): Amal (1) manages teams A and C and sells in A; Mustapha (20, no Salesperson rows) directs A, B
// and C. 9002 is a vacant seat of A; Ziad (5) left C in Dec 2025. 2026-12-06: a leader is opened from the Salesperson
// filter only (scopeKeys), always on their scope; no Personal toggle, no breadcrumb.
const total = () => screen.getByRole('button', { name: /^Total sales people/ }).getAttribute('aria-label');

describe('Salesforce Performance: a leader picked in the Salesperson filter (2026-12-06)', () => {
  const fig = (actual: number, target: number) => ({ actual, target, achievement: actual / target, variance: actual - target,
    variancePct: (actual - target) / target, status: (actual >= target ? 'on_target' : 'critical') as PeopleStatus, fullYearTarget: target * 12 });
  const member = (key: number, name: string, leftMonth: string | null = null) => ({ key, name, personStatus: leftMonth ? 'Left' : 'Active',
    leftMonth, ...fig(10, 20) });
  const teamOf = (teamKey: string, members: ReturnType<typeof member>[], managerKey: number | null) => ({
    teamKey, teamName: `Team ${teamKey}`, isDirect: managerKey == null, leaderKey: null, leaderName: null, managerKey,
    managerName: managerKey ? 'Amal' : null, directorKey: 20, directorName: 'Mustapha', own: fig(40, 100), members, ...fig(85, 200) });
  const a = teamOf('A', [member(1, 'Amal'), member(4, 'Hadi'), member(9002, 'Vacant - A-S1')], 1);
  const b = teamOf('B', [member(2, 'Omar'), member(6, 'Sara')], null);
  const c = teamOf('C', [member(3, 'Basma'), member(5, 'Ziad', '2025-12')], 1);
  const level = (lv: string, teams: ReturnType<typeof teamOf>[], own = fig(40, 100)) => ({ level: lv, teamCount: teams.length,
    scope: fig(105, 400), own, teamExclOwn: fig(65, 300), months: [], teams });
  const hierarchy = {
    available: true, anchorDate: '2026-02-15',
    roles: [
      { key: 20, name: 'Mustapha', personStatus: 'Active', leftMonth: null, levels: [level('Director', [a, b, c], fig(0, 0))], any: level('Any', [a, b, c]) },
      { key: 1, name: 'Amal', personStatus: 'Active', leftMonth: null, levels: [level('Manager', [a, c])], any: level('Any', [a, c]) },
    ],
    teams: [
      { teamKey: 'A', teamName: 'Team A', leaderKey: null, managerKey: 1, directorKey: 20, reportsToKey: 1 },
      { teamKey: 'B', teamName: 'Team B', leaderKey: null, managerKey: null, directorKey: 20, reportsToKey: 20 },
      { teamKey: 'C', teamName: 'Team C', leaderKey: null, managerKey: 1, directorKey: 20, reportsToKey: 1 },
    ],
  };
  // the API for a picked scope: the leader's role row (their scope, 105 of 400) + the people under them; Amal's own
  // figures are her Personal row
  const amalScope = person(1, 'Amal', 105, 'critical', 400);
  const amalOwn = person(1, 'Amal', 40, 'critical', 100);
  const rowNames = () => within(screen.getByRole('region', { name: /^Performance details/ })).getAllByRole('row').slice(1)
    .map((r) => (r as HTMLTableRowElement).cells[0].textContent?.trim());
  beforeEach(() => {
    vi.mocked(fetchSalesHierarchy).mockResolvedValue(hierarchy as never);
    state.effectiveFilters = { segmentKeys: [1, 2], scopeKeys: [1] } as never;
    vi.mocked(fetchPeopleOverview).mockResolvedValue({ anchorDate: '2026-02-15', monthsElapsed: 1.5, statuses: [...statuses],
      people: [amalScope, ...team.filter((p) => p.key !== 1)], contributions, personalRows: [amalOwn], views: { 1: 'scope' } });
  });
  afterEach(() => { state.effectiveFilters = { segmentKeys: [1, 2] }; });
  /** the page is loaded: the picked leader's role row (its Team cell) is in the details table */
  const ready = () => screen.findByTestId('team-roles-1');

  it('no leader block (2026-12-06): no header, no Own quota / Team excl. own / Total scope cards, no teams table, no breadcrumb', async () => {
    render(<Page />);
    await ready();
    for (const id of ['role-header', 'role-scope', 'card-own', 'card-team', 'card-scope', 'hierarchy-nav']) expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryByText(/Own quota|Team excl\. own|Total scope/)).toBeNull();
    // the tiers, Top people and the details table stay
    expect(screen.getByRole('region', { name: 'YTD tier summary' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Top people by category' })).toBeTruthy();
  });

  it('the leader is counted: their role row first, then everyone under them, with the Personal row', async () => {
    render(<Page />);
    await ready();
    // Amal + Hadi + Basma: no vacant seat, no Ziad (left in 2025), nobody from team B
    expect(total()).toBe('Total sales people: 3');
    expect(rowNames()).toEqual(['Amal Manager · 2 teams', '↳Amal Personal', 'Basma', 'Hadi']);
  });

  it('MoM by tier: the leader is one person (in their scope tier, with their own figures); months add up to the scope', async () => {
    render(<Page />);
    await ready();
    expect(screen.getByTestId('mom-caption').textContent).toContain('Amal as Manager · 3 people');
    for (const m of charts.lines as { people: number; statuses: Record<string, { count: number }> }[]) {
      expect(m.people).toBe(3);
      expect(Object.values(m.statuses).reduce((sum, s) => sum + s.count, 0)).toBe(3);
    }
    const jan = (charts.lines[0] as { statuses: { critical: { names: string[]; actual: number; target: number } } }).statuses.critical;
    expect(jan.names).toEqual(['Hadi', 'Amal', 'Basma']);
    expect(jan).toMatchObject({ actual: 40 + 45 + 20, target: 300 }); // Amal's own 40 of 100, not her scope's 105 of 400
  });

  it("the leader's totals are their scope, never the role row + its team added up", async () => {
    render(<Page />);
    await ready();
    const totalCard = screen.getByRole('button', { name: /^Total sales people/ });
    expect(within(totalCard).getByTestId('variance-amount').textContent).toBe('−LYD 295'); // 105 of 400
    expect(screen.getByRole('region', { name: 'Team pulse' }).textContent).toContain('26.25%');
    // Critical: Amal (her own 40 of 100 only) + Hadi 45 + Basma 20 = 105 of 300 -> −LYD 195, not 105 + 65 of 400 + 200
    const critical = within(screen.getByRole('region', { name: 'YTD tier summary' })).getByRole('button', { name: /^Critical: 3 people/ });
    expect(within(critical).getByTestId('variance-amount').textContent).toBe('−LYD 195');
  });

  it("the leader's teams are the hover of their Team cell", async () => {
    render(<Page />);
    const teams = await ready();
    expect(teams.textContent).toBe('Manager');
    expect(teams.getAttribute('title')).toBe('Team A · Directly\nTeam C · Directly');
  });

  it('an older link with ?view=personal opens the scope view and drops the parameter', async () => {
    window.history.replaceState(null, '', '/?view=personal&team=C');
    render(<Page />);
    await ready();
    expect(window.location.search).toBe('');
    expect(total()).toBe('Total sales people: 3');
  });

  it('a director: Team column = the role, with every team and how it reaches them on hover', async () => {
    state.effectiveFilters = { segmentKeys: [1, 2], scopeKeys: [20] } as never;
    vi.mocked(fetchPeopleOverview).mockResolvedValue({ anchorDate: '2026-02-15', monthsElapsed: 1.5, statuses: [...statuses],
      people: [person(20, 'Mustapha', 600, 'critical', 1600), amalScope, ...team.filter((p) => p.key !== 1)], contributions,
      personalRows: [amalOwn], views: { 20: 'scope', 1: 'scope' } });
    render(<Page />);
    await ready();
    expect(total()).toBe('Total sales people: 6'); // Mustapha + Amal, Hadi, Omar, Sara, Basma
    expect(rowNames()[0]).toBe('Mustapha Director · 3 teams');
    const teams = screen.getByTestId('team-roles-20');
    expect(teams.textContent).toBe('Director');
    expect(teams.getAttribute('title')).toBe('Team A · via Manager Amal\nTeam B · Directly\nTeam C · via Manager Amal');
    // customer groups across the whole scope, the biggest (sales + target) first: B2B, +1 more
    const row = within(screen.getByRole('region', { name: /^Performance details/ })).getAllByRole('row')[1] as HTMLTableRowElement;
    expect(row.cells[2].textContent).toBe('B2B+1');
    expect(row.cells[2].querySelector('[title]')?.getAttribute('title')).toBe('B2B\nB2C');
  });

  it('search finds people by role; a plain salesperson row only highlights', async () => {
    state.effectiveFilters = { segmentKeys: [1, 2] };
    vi.mocked(fetchPeopleOverview).mockResolvedValue({ anchorDate: '2026-02-15', monthsElapsed: 1.5, statuses: [...statuses],
      people: team, contributions });
    render(<Page />);
    const top = await screen.findByRole('region', { name: 'Top people by category' });
    fireEvent.change(within(top).getByRole('textbox', { name: 'Search sales people' }), { target: { value: 'manager' } });
    expect(shown('Critical')).toEqual(['Amal']);
    fireEvent.change(within(top).getByRole('textbox', { name: 'Search sales people' }), { target: { value: '' } });
    fireEvent.click(within(topCard('Top performer')).getByRole('button', { name: 'Omar' }));
    expect(screen.queryByTestId('role-header')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Selected: Omar');
  });

  it('without a hierarchy (available: false) there is no leader view', async () => {
    vi.mocked(fetchSalesHierarchy).mockResolvedValue({ available: false, anchorDate: '2026-02-15', roles: [], teams: [] });
    render(<Page />);
    await screen.findByRole('region', { name: 'YTD tier summary' });
    expect(screen.queryByTestId('role-header')).toBeNull();
  });
});

describe('Salesforce Performance: inactive people (left YTD, 2026-12-06)', () => {
  beforeEach(() => {
    vi.mocked(fetchPeopleOverview).mockResolvedValue({ anchorDate: '2026-02-15', monthsElapsed: 1.5, statuses: [...statuses], contributions,
      people: team.map((p) => (p.key === 3 || p.key === 5 ? { ...p, inactive: true, leftMonth: '2026-01' } : { ...p, teamName: 'Team A' })) });
  });

  it('the Total card says how many left; hover / click lists them; they still count', async () => {
    render(<Page />);
    const note = await screen.findByTestId('inactive-note');
    expect(note.textContent).toBe('7 · incl. 2 inactive (left YTD)');
    expect(note.getAttribute('title')).toBe('Basma (left Jan 2026)\nZiad (left Jan 2026)');
    fireEvent.click(note);
    expect(screen.getByTestId('inactive-list').textContent).toContain('Basma (left Jan 2026)');
    expect(total()).toBe('Total sales people: 7');
    // the click on the note does not press the card (no tier was picked, so Total stays pressed)
    expect(screen.getByRole('button', { name: /^Total sales people/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('the table tags them Inactive and has a Status column; Team and Customer group follow Name', async () => {
    render(<Page />);
    const details = await screen.findByRole('region', { name: /^Performance details/ });
    expect(within(details).getAllByTestId('inactive-chip')).toHaveLength(2);
    const headers = within(details).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers.slice(0, 3)).toEqual(['Name', 'Team', 'Customer group']);
    expect(headers.at(-1)).toBe('Status');
    const basma = within(details).getAllByRole('row').find((r) => r.textContent?.startsWith('Basma')) as HTMLTableRowElement;
    expect(basma.cells[basma.cells.length - 1].textContent).toBe('Inactive');
    expect(basma.cells[2].textContent).toBe('B2B');
    const omar = within(details).getAllByRole('row').find((r) => r.textContent?.startsWith('Omar')) as HTMLTableRowElement;
    expect(omar.cells[1].textContent).toBe('Team A');
  });
});
