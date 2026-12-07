import type { VisualHelpContent } from '@07ps/ui';
import { NPS_SLA } from './nps/sla';

/**
 * Every visual's "?" (what it shows: definition, formula, notes) and "i" (what you can do with it), in ONE reviewable
 * place, keyed by a stable visual id `<department>.<page>.<visual>`. Formulas follow the backend measures
 * (backend/src/measures/*, backend/src/marcomKpi/formulas.ts, config/npsThresholds.ts) and docs/product_data_runbook.md;
 * nothing here is a guess. Pages pass `{...vh('promotion.tachometer.ytdValue')}` to ChartPanel / KpiCard / InsightCard /
 * PerformanceReportTable or their own card headers; only actionable drill hints and rate/score explanations are shown; clear visuals stay quiet.
 */
export interface VisualHelpEntry {
  help: VisualHelpContent;
  interactions?: readonly string[];
}
const PERF_DETAILS = (what: string): VisualHelpEntry => ({
  help: {
    definition: `Every metric of this page in one table: ${what}, against its target and last year where there is one.`,
    notes: 'Same filters and as-of date as the page.',
  },
});
const ODOO = 'Click a name / number to open it in Odoo (new tab)';
const GRID = ['Search all columns with the search box', 'Filter any column using the boxes under the headers', 'Sort by clicking a column header (Shift-click to add a second sort)', 'Pin a column so it stays visible', 'Export the rows to CSV / Excel or PDF, or copy them', 'Move between pages with Previous / Next'];
/** Every trend with the shared Daily / Weekly / Monthly / Yearly selector (lib/periods.ts). */
const PERIOD_TREND_NOTE = 'Daily = last 30 days, Weekly = last 12 weeks (Saturday to Friday), Monthly = last 12 months, Yearly = last 5 years. The last period is still in progress (lighter bar / dashed line). Data refreshes every 30 minutes.';
const NPS_LEVELS = '★★★ = Promoter (NPS 9–10) · ★★ = Passive (7–8) · ★ = Detractor (0–6)';
const NPS = 'NPS = % Promoters − % Detractors, % = count ÷ Responders × 100';
const CSAT = 'CSAT = (Passives + Promoters) ÷ Responders × 100';

export const VISUAL_HELP = {
  'admin.criticalNumber.setting': { help: { definition: 'Base daily sales pace in LYD, before company and customer-group allocations.', notes: 'Saved here; used on the next dashboard load.' }, },
  // ================================================ PROMOTION =======================================================
  // ---- Tachometer -----------------------------------------------------------------------------------------------------
  'promotion.tachometer.ytdValue': {
    help: {
      definition: 'Net sales value (LYD, untaxed, confirmed orders) from 1 Jan to the as-of date, against the target to date.',
      notes: 'LYTD = same dates last year; LFY = the full last year.',
    },
  },
  'promotion.tachometer.ytdVolume': {
    help: {
      definition: 'Invoiced quantity from 1 Jan to the as-of date, against the volume target to date.',
    },
  },
  'promotion.tachometer.mtdValue': {
    help: {
      definition: 'Net sales value (LYD) from the 1st of the month to the as-of date, against the month target to date.',
      notes: 'LMTD = same days of the same month last year.',
    },
  },
  'promotion.tachometer.mtdVolume': {
    help: {
      definition: 'Invoiced quantity from the 1st of the month to the as-of date, against the month volume target to date.',
    },
  },
  'promotion.tachometer.ytdAsp': {
    help: {
      definition: 'Average selling price YTD: what one unit sold for on average, against the price the year target implies.',
    },
  },
  'promotion.tachometer.mtdAsp': {
    help: {
      definition: 'Average selling price this month to date, against the price the month target implies.',
    },
  },
  'promotion.tachometer.valueDetails': PERF_DETAILS('YTD and MTD Value'),
  'promotion.tachometer.volumeAspDetails': PERF_DETAILS('YTD and MTD Volume and ASP'),
  // ---- Critical Number ------------------------------------------------------------------------------------------------
  'promotion.criticalNumber.daily': {
    help: {
      definition: 'The sales value (LYD) the company must invoice every working day to stay on its annual pace.',
      notes: 'The group value is set by an admin (Admin › Critical Number). With filters, the page shows their share of it: '
        + 'their part of the year\'s revenue target in sales_targets.xlsx. Changes apply on the next dashboard load.',
    },
  },
  'promotion.criticalNumber.dailyCounter': {
    help: { definition: 'Today\'s invoiced value against the Daily Critical Number.', },
  },
  'promotion.criticalNumber.monthlyCounter': {
    help: {
      definition: 'Value invoiced this month against the pace the Daily Critical Number sets for the working days so far.',
    },
  },
  'promotion.criticalNumber.yearlyCounter': {
    help: {
      definition: 'Value invoiced this year against the pace the Daily Critical Number sets for the working days so far.',
    },
  },
  'promotion.criticalNumber.workingDays': {
    help: {
      definition: 'Working days from 1 Jan to the as-of date, compared with the same dates last year.',
      notes: 'Forced closures do not reduce working days: they close one branch, not the company.',
    },
  },
  'promotion.criticalNumber.holidays': {
    help: { definition: 'Official holidays from 1 Jan to the as-of date (Admin › Official Holidays).', notes: 'They are not working days.' },
    interactions: ['Open "Holiday List" to see each holiday'],
  },
  'promotion.criticalNumber.closures': {
    help: { definition: 'Days a branch was closed (Admin › Forced Closures) from 1 Jan to the as-of date.', notes: 'Shown for information; they do not change the company working days.' },
    interactions: ['Open "Branch Breakdown" to see the closures per branch'],
  },
  'promotion.criticalNumber.restDays': {
    help: { definition: 'Fridays (the weekly rest day) from 1 Jan to the as-of date.' },
  },
  'promotion.criticalNumber.missingValue': {
    interactions: ['Click the trend or ⤢ to see the full chart and breakdown table'],
    help: {
      definition: 'How far the year is ahead of (or behind) the Critical Number pace, in LYD.',
      notes: 'Positive (green) = ahead of pace, negative = behind; days above the number offset days below it.',
    },
  },
  'promotion.criticalNumber.missingDays': {
    interactions: ['Click the trend or ⤢ to see the full chart and breakdown table'],
    help: {
      definition: 'The Missing Value YTD expressed in working days (same sign: positive = days ahead of pace).',
    },
  },
  'promotion.criticalNumber.details': PERF_DETAILS('daily, monthly and yearly counters, working days and missing value'),
  // ---- Revenue Trend --------------------------------------------------------------------------------------------------
  'promotion.revenueTrend.valueTrend': {
    help: {
      definition: 'Sales value (LYD) per day / week / month / year, with the same period last year and, on Monthly and Yearly, the target.',
      notes: PERIOD_TREND_NOTE,
    },
  },
  'promotion.revenueTrend.volumeTrend': {
    help: {
      definition: 'Invoiced quantity per day / week / month / year, with the same period last year and, on Monthly and Yearly, the target.',
      notes: PERIOD_TREND_NOTE,
    },
  },
  'promotion.revenueTrend.aspTrend': {
    help: {
      definition: 'Average selling price per period, with the same period last year and, on Monthly and Yearly, the target ASP.',
      notes: `ASP = the period's sales value / its quantity (never an average of daily ASPs); no sales = a gap. ${PERIOD_TREND_NOTE}`,
    },
  },
  'promotion.revenueTrend.varianceCard': {
    help: {
      definition: 'Pass / fail: did the actual reach the target to date? Shows the variance in %.',
    },
  },
  'promotion.revenueTrend.details': PERF_DETAILS('monthly and YTD Value, Volume and ASP'),
  // ---- Invoices Engine ------------------------------------------------------------------------------------------------
  'promotion.invoicesEngine.linesPerInvoice': {
    help: { definition: 'How many product lines an invoice has on average, for LYTD, YTD, LMTD and MTD.', notes: 'An invoice is one confirmed sales order.' },
  },
  'promotion.invoicesEngine.salesPerInvoice': {
    help: { definition: 'Average invoice value (LYD) for LYTD, YTD, LMTD and MTD.', },
  },
  'promotion.invoicesEngine.volumePerInvoice': {
    help: { definition: 'Average invoiced quantity per invoice for LYTD, YTD, LMTD and MTD.', },
  },
  'promotion.invoicesEngine.salesTrend': {
    help: { definition: 'Invoice sales value (LYD) and number of invoices by year.' },
    interactions: ['Turn on drill-down, then click a year to split it by Invoice Class'],
  },
  'promotion.invoicesEngine.totalInvoices': {
    help: { definition: 'Number of invoices (confirmed sales orders) in the period: YTD, LYTD (same dates last year), MTD or LMTD.' },
  },
  'promotion.invoicesEngine.invoicesTrend': {
    help: { definition: 'Number of invoices per month, this year against last year.' },
  },
  'promotion.invoicesEngine.classification': {
    help: {
      definition: 'Invoice value YTD split by invoice size.',
    },
    interactions: ['Click a class to filter the page by it; click it again to clear'],
  },
  'promotion.invoicesEngine.details': PERF_DETAILS('invoice counts and per-invoice averages'),
  // ---- Customer Growth ------------------------------------------------------------------------------------------------
  'promotion.customerGrowth.newCustomers': {
    help: { definition: 'Customers whose first ever purchase falls in the period (LYTD, YTD, LMTD, MTD).', },
  },
  'promotion.customerGrowth.totalCustomers': {
    help: { definition: 'Customers with at least one purchase in the period (LYTD, YTD, LMTD, MTD).' },
  },
  'promotion.customerGrowth.customerStatus': {
    help: { definition: 'Every customer with sales in your filters, by status this year.', },
    interactions: ['Click the title to open the Customers Table', 'Click a status tile to filter the Customers Table; click the same status again to reset to All'],
  },
  'promotion.customerGrowth.customersTrend': {
    help: { definition: 'Total sales value (LYD) and customer count by year.' },
    interactions: ['Click a year to make it the page\'s year filter; click it again to clear'],
  },
  'promotion.customerGrowth.acquisition': {
    help: { definition: 'Change in new customers YTD vs LYTD.', formula: 'Customer Acquisition = (New YTD − New LYTD) ÷ New LYTD' },
  },
  'promotion.customerGrowth.growth': {
    help: { definition: 'Change in active customers YTD vs LYTD.', formula: 'Customer Growth = (Total YTD − Total LYTD) ÷ Total LYTD' },
  },
  'promotion.customerGrowth.retention': {
    help: {
      definition: 'Share of last year\'s customers who bought again this year.',
      formula: 'Retention Rate = (Active Retained + Reactivated) ÷ Total customers LYTD',
      notes: 'Retention + Churn can exceed 100%: Reactivated customers were not in the LYTD base.',
    },
  },
  'promotion.customerGrowth.churn': {
    help: { definition: 'Share of last year\'s customers who have not bought this year.', formula: 'Churn Rate = Non Active ÷ Total customers LYTD' },
  },
  'promotion.customerGrowth.contribution': {
    help: { definition: 'Share of sales value YTD from the Top 10 customers vs every other customer.', },
    interactions: ['Click Top 10 or Other to list that group\'s customers'],
  },
  'promotion.customerGrowth.categoryShare': {
    help: {
      definition: 'Share of sales YTD by customer category. Category A = highest to D = lowest sales value in the last full calendar year (B2B and B2C customers; others have no category). LYTD stays in the table.',
    },
    interactions: ['Click a category to make it the page\'s filter', 'Turn on drill-down to click a category and list its customers instead'],
  },
  'promotion.customerGrowth.details': PERF_DETAILS('new / total customers and the growth rates'),
  'promotion.customerGrowth.customersTable': {
    help: {
      definition: 'Every customer with sales in your filters: YTD and lifetime value, first and last purchase, group / class and status.',
    },
    interactions: ['Click a customer name to open it in Odoo (new tab)'],
  },
  // ---- Pipeline Health ------------------------------------------------------------------------------------------------
  'promotion.pipelineHealth.dataQuality': {
    help: { definition: 'Opportunities with missing or conflicting CRM fields that can distort this page (missing stage, segment, dates; open and won at once …).' },
  },
  'promotion.pipelineHealth.fullPipeline': {
    help: {
      definition: 'B2B opportunities created this year and how many reached Quotation, Sales Order and Delivery. Each stage counts distinct opportunities, so it is a subset of the stage before. Stage Benchmark compares each step with its target.',
      notes: 'The Opportunities bar shows open (Pending) opportunities only; Won and Lost deals are in Opportunity by Status. The % next to Quotations, Sales Orders and Deliveries is the share of ALL opportunities created in the period (Pending + Won + Lost) that reached that step -- the same base as Stage Benchmark -- so it never passes 100%. The bars count every opportunity with a quotation, order or delivery in the period, so they are not that % of the Opportunities bar.',
    },
    interactions: ['Click a stage to see its records (quotations, orders, deliveries)', 'Open the Opportunity chain to follow each opportunity through every stage'],
  },
  'promotion.pipelineHealth.expectedClosure': {
    help: {
      definition: 'Open opportunities by expected closing month: expected revenue (LYD) as bars on the left axis, count as the line on the right axis.',
    },
    interactions: ['Click a month to see those opportunities'],
  },
  'promotion.pipelineHealth.byStage': {
    help: {
      definition: 'Expected revenue (LYD) of open opportunities by current CRM stage. Stage = where the deal is in the process. Stages are listed in pipeline order (New → Design Stage → Qualified → Cross Selling → Proposition → Negotiations → Waiting For LOA → On Hold), then any other stage by its Odoo order; each stage has the same colour on every chart.',
      notes: 'A deal marked Lost in Odoo keeps its stage there, but leaves this chart. Won and Lost are in Opportunity by Status. The stage "Lost" still holds open deals until the salesperson clicks the Lost button. The stages add up to the Total Pipeline Value.',
    },
    interactions: ['Click a segment to see those opportunities'],
  },
  'promotion.pipelineHealth.totalPipelineValue': {
    help: { definition: 'Total expected revenue of open (pending) opportunities. Won and lost deals are not included.' },
  },
  'promotion.pipelineHealth.stageBenchmark': {
    help: {
      definition: 'Conversion by value (LYD). Each step against its target, on every B2B opportunity created in the period (Pending + Won + Lost) and the documents of those same opportunities.',
      formula: [
        'Opportunity → Quotation = quotation value ÷ opportunity expected revenue',
        'Quotation → Sales Order = sales order value ÷ quotation value',
        'Sales Order → Delivery = delivered value ÷ sales order value',
      ],
      notes: 'Every quotation revision counts; a delivered order counts once, at its order value, once its delivery has started. Quotations can be worth more than the expected revenue, so the first step can pass 100%. The targets were set for conversion by count.',
    },
  },
  'promotion.pipelineHealth.byStatus': {
    help: {
      definition: 'Opportunities created this year by Odoo status: Won, Lost or Pending (still open). Status = the outcome, set by the Won / Lost buttons in Odoo, whatever the stage. The centre shows the Won / Lost Ratio (won ÷ lost, e.g. 1.14 : 1) and the win rate (won ÷ (won + lost)); the total is the last legend row.',
      formula: 'Won/Lost ratio = won ÷ lost opportunities. Win rate = won ÷ (won + lost). Pending deals are not included in either.',
      notes: 'Records archived in Odoo without being marked Lost are left out.',
    },
    interactions: ['Hover a slice for its expected revenue', 'Click a status to see those opportunities'],
  },
  'promotion.pipelineHealth.probability': {
    help: {
      definition: 'Expected revenue (LYD) of open opportunities by the win probability set in the CRM (10% to 90% buckets). Hover a bar for its count.',
      notes: 'Open deals at 0% or 100% are in no bucket; the line under the chart shows them, so the buckets plus that line = the Total Pipeline Value.',
    },
    interactions: ['Click a bucket to see those opportunities'],
  },
  'promotion.pipelineHealth.chain': {
    help: { definition: 'Every B2B opportunity created this year, followed through its quotations, sales orders and deliveries, linked through Odoo\'s opportunity reference.' },
    interactions: ['Click a row to see the opportunity’s quotations, orders and deliveries'],
  },
  'promotion.pipelineHealth.opportunityDetails': {
    help: { definition: 'The opportunities behind the bar, segment, bucket or stage you clicked.' },
    interactions: [ODOO],
  },
  'promotion.pipelineHealth.stageRecords': {
    help: { definition: 'The quotations, sales orders or deliveries behind the funnel stage you clicked; the funnel counts distinct opportunities, so one opportunity can have several rows.' },
    interactions: [ODOO],
  },
  // ---- Pipeline Trend -------------------------------------------------------------------------------------------------
  'promotion.pipelineTrend.quotationRates': {
    help: {
      definition: 'Quotations created this year and how they ended.',
      formula: ['Win Rate = Won quotations ÷ Total quotations', 'Won/Lost Ratio = Won quotations ÷ Lost quotations, shown as "X : 1"'],
    },
  },
  'promotion.pipelineTrend.aging': {
    help: {
      definition: 'Open opportunities and open quotations, each as a 100% bar by age. A healthy pipeline sits mostly in 0–30 days with little 90+.',
    },
    interactions: ['Click a bucket to list its opportunities or quotations, with customer and salesperson'],
  },
  'promotion.pipelineTrend.opportunities': {
    help: { definition: 'Opportunities created per month this year: count and expected revenue (LYD).' },
  },
  'promotion.pipelineTrend.quotations': {
    help: { definition: 'Quotations created per month this year: count and value (LYD).' },
  },
  'promotion.pipelineTrend.salesOrders': {
    help: { definition: 'Sales orders confirmed per month this year: count and value (LYD).' },
  },
  'promotion.pipelineTrend.agingDrill': {
    help: { definition: 'The open opportunities or quotations in the age bucket you clicked.' },
  },
  // ---- Salesforce Performance (docs/sales-people-performance.md) -----------------------------------------------------
  'promotion.salesPeople.statusCards': {
    help: {
      definition: 'Sales people in each YTD tier and how far their combined sales are from their combined target.',
      formula: [
        'Achievement = Actual YTD ÷ prorated YTD target',
        'LYD variance = Σ Actual − Σ Target of the people in the card',
        '% vs target = (Σ Actual − Σ Target) ÷ Σ Target of the people in the card',
      ],
      notes: 'Only people with a positive YTD target are included. Critical ≤50% · Need attention >50–90% · '
        + 'Behind target >90–<100% · On target 100–110% · Top performer >110%. '
        + 'B2B / B2C Directors are sales people like anyone else (headcount, tiers and their LYD sums): actual = the channel\'s YTD '
        + 'sales, target = their own Director target in sales_targets.xlsx (= the channel\'s Salesperson targets). Total sales '
        + 'people LYD is the Tachometer YTD Value (the company, Salesperson targets only: never a director\'s target). '
        + 'A Team Leader / Manager / Director is one row = their whole scope; in the tier cards\' LYD sums that row adds only '
        + 'their own Personal figures (the scope holds the people below it), so nothing is counted twice. A leader picked in '
        + 'the Salesperson filter counts as one of the people (Total = the people under them + them; LYD = their scope). '
        + 'Inactive = left the company this year (Left in the structure file\'s Assignments): still counted, only flagged.',
    },
    interactions: [
      'Click a tier card to filter the whole page to that tier (kept in the link)', 'Click it again, Total sales people or the chip × to show everyone',
      'Hover or click "incl. N inactive" for their names',
    ],
  },
  'promotion.salesPeople.reconciliation': {
    help: {
      definition: 'Sales and target of the company total that are on no listed person.',
      formula: 'Gap = Tachometer YTD Value − Σ listed people (no target, vacant seat, director, unassigned)',
    },
    interactions: ['Click the line to open the breakdown by reason and salesperson'],
  },
  'promotion.salesPeople.topPeople': {
    help: {
      definition: 'The #1 person of each tier: the best for Top performer and On target, the one furthest behind for Behind '
        + 'target, Need attention and Critical.',
      formula: [
        'Variance % = (Actual YTD − YTD target) ÷ YTD target (the ranking and the big number)',
        'Team pulse = the Tachometer YTD Value (same filters): achievement = actual ÷ target to date; need/month = '
          + '(full-year target − YTD actual) ÷ months left; running/month = YTD actual ÷ months elapsed',
      ],
      notes: 'Always ranked by variance % to YTD target; a tie goes to the higher actual value. The first card (Team pulse) '
        + 'covers everyone on the page, or the selected person.',
    },
    interactions: [
      'Search a name: each card then shows the #1 among the matching people',
      'Click a person to follow them in the charts and the details table',
    ],
  },
  'promotion.salesPeople.details': {
    help: {
      definition: 'YTD actual, target, last year and variance for every person in the selection.',
      formula: ['Variance = Actual − YTD target', 'Variance % = (Actual − Target) ÷ Target', 'Achievement = Actual ÷ Target'],
      notes: 'Same period last year = 1 Jan to the same date last year. A Team Leader / Manager / Director row is their whole '
        + 'scope; the indented Personal row under it is their own Salesperson figures (a breakdown, never added again). '
        + 'Team = the team at the end of the period (a role row: the role, hover for its teams). Customer group = the groups of '
        + 'the targets and sales in the period (a role row: its whole scope). Status Inactive = left the company this year.',
    },
    interactions: ['Click a row to select that person', 'Status column filter: Active / Inactive (blank = all)', ...GRID],
  },
  'promotion.salesPeople.statusMix': {
    help: {
      definition: 'How many people are in each performance tier and how their share of the team compares with the benchmark.',
      formula: [
        'Team share = people in the tier ÷ everyone in scope with a target for the period',
        'Gap in percentage points = difference between the team share and the benchmark',
      ],
      notes: 'The ≥ benchmarks are minimums and the ≤ benchmarks are caps. Monthly tier uses month actual ÷ month target. '
        + 'The current month uses the target prorated to the as-of date. Selecting a person shows their tier row using the full team share.',
    },
    interactions: ['Pick YTD or a month', 'Hover a tier for its headcount, team share and benchmark gap', 'Export the figures as PDF'],
  },
  'promotion.salesPeople.actualVsTarget': {
    help: { definition: 'Monthly actual sales value (LYD) against the monthly target for the selection.' },
    interactions: ['Hover a month for actual and target', 'Export the monthly figures as PDF'],
  },
  'promotion.salesPeople.momStatus': {
    help: {
      definition: 'Month by month, how many people were in each tier that month.',
      formula: 'People in a tier = count of the people whose month actual ÷ monthly target falls in the tier\'s range',
      notes: 'Each month everyone in scope counts in exactly one tier, so the lines add up to that month\'s people; '
        + 'people with no target that month are not counted. People move between lines from month to month. '
        + 'A selected Director / Manager / Team Leader counts as one person, in the tier of their whole scope. '
        + 'The anchor month is partial (target prorated to the as-of date).',
    },
    interactions: ['Click a tier in the legend to hide or show its line',
      'Hover a month for each tier\'s people and names, with its achievement and LYD actual of target', 'Export as PDF'],
  },
  'promotion.salesPeople.contributions': {
    help: {
      definition: 'Share of the selection\'s YTD actual sales by company, then segment, sales team and person. With a person '
        + 'selected it opens on their team, highlights them and shows their share at every level.',
      formula: ['Share = slice YTD actual ÷ YTD actual of all slices', 'Achievement = slice actual ÷ slice target'],
      notes: 'Sales are attributed to each sale\'s company, effective segment and effective sales team. A person\'s target '
        + 'is split across them in proportion to their YTD target plan. A Group level appears first only when there is more '
        + 'than one group. Slices with net-negative sales are listed without a share.',
    },
    interactions: ['Click a slice or a row in the list to drill down', 'Use the breadcrumb to go back up', 'Export the current level as PDF'],
  },
  // ---- Activity Momentum ----------------------------------------------------------------------------------------------
  'promotion.activityMomentum.counts': {
    help: {
      definition: 'Opportunities by activity status: active, lost, won, without activity, without next step, created YTD.',
      notes: 'Hover a tile for its definition.',
    },
    interactions: ['Click the title to open the Opportunity Table'],
  },
  'promotion.activityMomentum.inactiveRatio': {
    help: { definition: 'Share of open B2B opportunities at risk of going cold.', formula: 'Inactive Deals Ratio = (Without Activity ∪ Without Next Step) ÷ open B2B opportunities', notes: 'An opportunity in both groups counts once.' },
  },
  'promotion.activityMomentum.lostRatio': {
    help: { definition: 'Share of this year\'s opportunities that were lost.', formula: 'Lost Deals Ratio = Lost YTD ÷ all opportunities created YTD' },
  },
  'promotion.activityMomentum.lostByReason': {
    help: { definition: 'Lost opportunities (count and expected revenue) by the lost reason recorded in the CRM.' },
  },
  'promotion.activityMomentum.newOpportunities': {
    help: { definition: 'New opportunities created per month this year.' },
  },
  'promotion.activityMomentum.table': {
    help: { definition: 'The opportunities of the activity status chosen in the Opportunity Status slicer, with a totals row.' },
    interactions: ['Pick a status in the Opportunity Status slicer'],
  },

  // ================================================ PRODUCT =========================================================
  // App-wide rule: the "?" shows only where there is a formula (classes, ratios, Days on Hand, GP%, growth, the Stable
  // band) -- one short line; self-explanatory charts only have their "i". Volume = invoiced quantity, added up as "Unit".
  'product.bcgMatrix.matrix': {
    // no thresholds on screen: they stay on the server (2026-11-14)
    help: {
      definition: 'BCG class of each Active + Non Active product by volume and margin (no sales = Dogs).',
      formula: 'Stars = high volume + high margin · Cash Cows = high volume + low margin · Strategic = low volume + high margin · Dogs = low volume + low margin',
    },
    interactions: ['Click a product to open it in Odoo', 'Hover a product for its figures', 'Export the whole BCG to Excel, or a class to CSV or PDF'],
  },
  'product.bcgMatrix.movement': {
    // the page puts the config band and "new" window in the formula line (shared.ts movementRule)
    help: { definition: 'Volume of the selected period vs the prior period of the same length, per product.', formula: 'Improved > +10% · Drop < −10% · Stable within ±10% · New = first sale ≤ 180 days or none in the prior period · Discontinued = no sale in 365 days' },
    interactions: ['Click a slice to list its products', 'Click a product to open it in Odoo', 'Hover a product for its figures', 'Export the list to CSV or PDF'],
  },
  'product.bcgMatrix.skuTrend': {
    // 2026-11-16 (round 3), asked for: the status rules + where the stock comes from (an exception to the short "?" rule)
    help: {
      definition: 'Bars = total SKUs; lines = SKUs per status, with the Product Status cards’ rules.',
      formula: [
        'Active = sales in the period and stock on hand at its end',
        'Non Active = sales but no stock, or stock but no sales',
        'Dormant = archived, or no stock and no sales · Unclassified (ProductExclusions.xlsx) is not on the chart',
      ],
      notes: 'Stock = on hand at each period end (from Odoo stock valuation, then kept by the ETL at every week / month / year end); '
        + 'the current period uses today’s On Hand, like the cards. Only storable products have stock history: any other product counts as no stock. '
        + 'Odoo keeps no archive date: a SKU archived today is Dormant only in periods with no sales and no stock, otherwise it is classified by them. '
        + 'A past period counts a SKU from its first sale or first stock.',
    },
    interactions: ['Switch Weekly (last 12 weeks, Sat–Fri) / Monthly (12 months) / Yearly (5 years); the last period is to date',
      'Hover a period for its total and each status: count, % and the change vs the period before',
      'Click a bar to list every SKU of that period, or a line point to list that status’s SKUs; export them to CSV or PDF',
      'Export the chart as an image or the periods as a PDF; expand to see the table'],
  },
  'product.bcgMatrix.productDetail': {
    help: {
      definition: 'Per product: status, BCG class, volume, value, growth and Quantity On Hand.',
      formula: 'Vol Growth = (Volume − prior) ÷ prior · Quantity On Hand = Odoo On Hand',
    },
    interactions: ['Click a product to open it in Odoo', ...GRID],
  },
  'product.bcgMatrix.totalSkus': {
    help: {
      definition: 'Every Odoo product variant, active and archived, every category; counted once.',
      formula: 'Total SKUs = Active + Non Active + Dormant + Unclassified · Active = units sold and in stock · Non Active = units sold but not in stock, or in stock but not sold',
    },
    interactions: ['Click a status chip to list its products'],
  },
  'product.bcgMatrix.productStatus': {
    help: {
      definition: 'One status per SKU, checked in order: not for sale, archived, then sales and stock.',
      formula: 'Unclassified = not for sale (exclusion rule) · Dormant = archived, or no stock and no sales · Active = units sold and in stock · Non Active = units sold but not in stock, or in stock but not sold · Each card: quantity on hand · its value',
    },
    interactions: ['Click a card to list its products'],
  },
  'product.bcgMatrix.statusTable': {
    help: {
      definition: 'The SKUs behind a Product Status card; one row per Odoo variant, same count.',
      formula: 'Profit = Sales value − cost (every sold line costed)',
    },
    interactions: ['Switch status with the tabs', 'Non Active: With stock / Zero stock', 'Open a product in Odoo', ...GRID],
  },
  // Stock Velocity: the page replaces the threshold lines (days on hand, ISR, buckets) with the ETL config values.
  'product.stockVelocity.kpiDoh': {
    // the page fills the formula with the KPI thresholds per company from the ETL config (the one place that lists them)
    help: { definition: 'Days on Hand (DOH), and the DOH KPIs every other card compares with.', formula: 'DOH = finished-goods Quantity On Hand ÷ average daily Quantity Sold (last 90 days) · Overstock / Stock-out risk / Fast mover KPIs per company' },
  },
  'product.stockVelocity.kpiOverstock': {
    help: { definition: 'SKUs with DOH above the company overstock KPI (see DOH card).', formula: 'DOH > the company overstock KPI (see DOH card) · plus stock with no sales in 90 days' },
  },
  'product.stockVelocity.kpiStockOut': {
    help: { definition: 'SKUs with DOH below the stock-out KPI (see DOH card).', formula: 'DOH < the company stock-out KPI (see DOH card)' },
  },
  'product.stockVelocity.kpiFast': {
    // the thresholds are on the DOH card (2026-11-16); this card only compares with them
    help: { definition: 'Fast movers: SKUs above the fast-mover KPI (see DOH card).', formula: 'Sales Velocity = Quantity Sold ÷ days in period · Fast ≥ the fast-mover KPI · Slow ≤ the slow-mover KPI (see DOH card)' },
  },
  'product.stockVelocity.kpiInStock': {
    help: { definition: 'SKUs with finished goods on hand.', formula: 'Finished-goods Quantity On Hand > 0; in-transit and raw materials not included' },
  },
  'product.stockVelocity.kpiInventory': {
    help: { definition: 'Total Value of the finished goods on hand, at cost (LYD).', formula: 'Finished goods only; in-transit (shown separately) and raw materials not included' },
  },
  'product.stockVelocity.isr': {
    help: { definition: 'Inventory to Sales Ratio.', formula: 'ISR = Total Value on hand (LYD at cost) ÷ Sales Value (LYD) in the selected period · target ≤ 15%' },
  },
  'product.stockVelocity.movers': {
    // the page puts the config values in the formula line (shared.ts moverRuleText)
    help: { definition: 'SKUs sold in the selected period, against their category median.', formula: 'Sales Velocity = Quantity Sold ÷ days in the selected period. Fast ≥ 150% of the category median · Slow ≤ 50%' },
    interactions: ['Hover a segment for its SKUs, Quantity Sold and Sales Value', 'Click a segment to list its products', 'Hover a product for the standard inventory figures, its Mover Group and Category Median Velocity', 'Click a product to open it in Odoo', 'Export movers data: every SKU of the visual (CSV with the group summary, or PDF)'],
  },
  'product.stockVelocity.aging': {
    help: {
      definition: 'SKUs with Quantity On Hand, by the Stock Age of the stock still on hand.',
      formula: 'Stock Age = Σ(layer units × days since received) ÷ Σ(layer units)',
    },
    interactions: ['Hover a segment for its SKUs, Quantity On Hand and Total Value', 'Click a segment to list its products', 'Hover a product for the standard inventory figures and its Aging Bucket', 'Click a product to open it in Odoo', 'Export aging data: every SKU with its Quantity On Hand and Total Value per bucket, plus the bucket totals (CSV), or PDF'],
  },
  'product.stockVelocity.overstock': {
    help: {
      definition: 'Overstocked SKUs by BCG Class.',
      formula: 'Tika > 60 days · Majaal > 180 days DOH; stock with no sales in 90 days counts as overstock',
    },
    interactions: ['Hover a bar for its SKUs, Quantity On Hand and Total Value', 'Click a class to list its products', 'Hover a product for the standard inventory figures and its excess quantity / value', 'Click a product to open it in Odoo', 'Export overstock data: every overstocked SKU (CSV with the BCG Class summary, or PDF)'],
  },
  'product.stockVelocity.frequency': {
    help: { definition: 'SKUs by how often they sell.', formula: 'Average gap = days in the selected period ÷ selling days (Daily ≤ 2 · Weekly 3–7 · Monthly 8–30 · Quarterly 31–90 · Rarely > 90)' },
    interactions: ['Hover a bar for its SKUs, Quantity Sold and Sales Value', 'Click a bar to list its products', 'Click a product to open it in Odoo', ...GRID],
  },
  'product.stockVelocity.stockOutRisk': {
    help: {
      definition: 'Above-median sellers that may run out, by BCG Class.',
      formula: 'Tika < 30 days · Majaal < 60 days DOH',
    },
    interactions: ['Hover a bar for its SKUs, Quantity On Hand and Total Value', 'Click a class to list its products', 'Hover a product for the standard inventory figures, its risk level and days until stock-out', 'Click a product to open it in Odoo', 'Export stock-out data: every SKU at risk (CSV with the BCG Class summary, or PDF)'],
  },
  'product.pimContribution.hierarchy': {
    help: { definition: 'Units (or LYD) by company, category, brand, family, size and product.' },
    interactions: ['Click a slice to go one level down', 'Click a breadcrumb to go back up', 'Switch By Volume / By Value', 'At a single product, click its name to open it in Odoo'],
  },
  'product.pimContribution.brandProducts': {
    help: { definition: 'Every product of the brand (its main vendor in Odoo).' },
    interactions: ['Click a product to open it in Odoo', ...GRID],
  },
  'product.pimContribution.asp': {
    help: { definition: 'Average selling price at the level you are on.', formula: 'ASP = value ÷ units' },
  },
  'product.pimContribution.brands': {
    help: { definition: 'Units of each partner brand, selected period vs the prior period.' },
    interactions: ['Click a brand to open its page'],
  },
  'product.productLifecycle.pareto': {
    help: { definition: 'Units sold per lifecycle segment, with the cumulative share.', formula: 'New ≤ 180 d · Growing / Declining = units in the selected period vs the prior period of the same length ±20% · Discontinued = no sale in 365 d' },
  },
  // Pareto + KPI cards: the page fills each formula from the API's lifecycle benchmark (lib/product/lifecycle.ts).
  'product.productLifecycle.kpiMature': {
    help: { definition: 'SKUs in the Mature segment.', formula: 'Selected period within ±20% of the prior period · % = Mature ÷ portfolio' },
  },
  'product.productLifecycle.kpiDiscontinued': {
    help: { definition: 'SKUs with no sale in the last 365 days.', formula: 'Last sale > 365 d ago · sub-line = units sold in the prior period' },
  },
  'product.productLifecycle.kpiFreshness': {
    help: { definition: 'Share of the portfolio first sold recently.', formula: 'Freshness = SKUs first sold ≤ 180 d ÷ (Active + Non Active)' },
  },
  'product.productLifecycle.productDetail': {
    help: { definition: 'Every product with its lifecycle segment and volume.' },
    interactions: ['Click a product to open it in Odoo', ...GRID],
  },

  // ================================================ PRICE ===========================================================
  'price.receivables.trend': {
    help: {
      definition: 'Open invoices (line) split into overdue and not yet due (stacked bars), with the page filters. Day = each snapshot; Week (Sun–Sat) and Month = the last snapshot of the period.',
    },
    interactions: ['Switch Day / Week / Month', 'Click a period to see its receivables'],
  },
  'price.receivables.collections': {
    help: {
      definition: 'Cash collected per period, with the collection rate where a snapshot exists at the start of the period.',
    },
    interactions: ['Switch Day / Week / Month', 'Click a period to list its payments'],
  },
  'price.receivables.byCustomer': {
    help: { definition: 'Top customers by overdue amount and their % of the total overdue.', },
    interactions: ['Click a bar for the customer\'s overdue invoices'],
  },
  'price.receivables.aging': {
    help: { definition: 'Open amount per aging bucket. Not due in blue, overdue in red; due today is not overdue.', },
    interactions: ['Click a bar for its invoices'],
  },
  'price.receivables.bySalesperson': {
    help: { definition: 'Overdue amount per salesperson of the invoice (else the customer of record).', },
    interactions: ['Click a bar for its overdue invoices'],
  },
  'price.receivables.byTeam': {
    help: { definition: 'Overdue amount per branch (sales team of the invoice); an invoice without a sales team is Unknown.', },
    interactions: ['Click a bar for its overdue invoices'],
  },
  'price.receivables.customerTable': {
    help: { definition: 'Each customer\'s open, overdue and not-yet-due amounts, credit limit and payment term, with the page filters.', },
    interactions: ['Click a row for the customer\'s open invoices'],
  },

  // ================================================ PROCESS =========================================================
  'process.npsScore.nps': {
    help: {
      definition: 'Net Promoter Score of the delivery ratings in the period (WhatsApp feedback: B2B on the first delivery of the month, B2C on every delivery).',
      formula: [NPS_LEVELS, NPS, 'Colours: red below 50 · yellow 50 to below 90 · green 90 and up · target 90'],
      notes: 'Below the minimum number of responders the value is greyed with "n = x". Comments are never counted.',
    },
  },
  'process.npsScore.csat': {
    help: { definition: 'Share of responders who were satisfied or better.', formula: [CSAT, 'Colours: red below 85 · yellow 85 to below 95 · green 95 and up · target 95'] },
  },
  'process.npsScore.responseRate': {
    help: {
      definition: 'Share of the feedback messages that reached the customer and got a rating.',
      formula: ['Response Rate = Responders ÷ (Delivered + Read)', 'Delivered + Read = the Survey Reach cards: measured from 03 Oct; 12 Jul – 02 Oct from the approved manual reach (Meta exports + estimates)', 'Company and date filters only: the other filters (customer group, channel, branch, salesperson, customer) are not applied, on either side', 'Responders = every rating of the selected companies', 'Rate of reach (Survey Reach) = Responders ÷ Total Reach, never above the Response Rate', 'Colours: Critical below 25% · Behind Target 25–30% · On Track 30% and up'],
    },
  },
  'process.npsScore.satisfactionTrend': {
    help: { definition: 'NPS and CSAT per period (lines) with responders (bars). Muted points have fewer responders than the minimum.', formula: [NPS, CSAT] },
    interactions: ['Switch day / week / month / year'],
  },
  'process.npsScore.respondersTrend': {
    help: { definition: 'Responders per period (bars) with Promoters, Passives and Detractors (lines).', },
    interactions: ['Switch day / week / month / year'],
  },
  'process.npsScore.detractorsByBranch': {
    help: { definition: 'One bar = every detractor; each segment is a branch (sales team), sized by its share, biggest first.', formula: 'Segment = branch detractors ÷ all detractors · Σ segments = Detractors card' },
    interactions: ['Hover a segment for the branch, count and share', 'Export image or PDF'],
  },
  'process.npsScore.reach': {
    help: { definition: 'WhatsApp feedback messages by message date and company: Delivered, Read, Not Delivered and Error. Measured from 03 Oct 2026; 12 Jul – 02 Oct is the approved manual reach (12 Jul – 12 Aug estimated, 13 Aug – 02 Oct from Meta exports; 13–31 Aug Delivered/Read estimated), spread evenly over the days. Card tooltips show the measured, Meta manual and estimated figures.' },
  },
  'process.npsScore.errors': {
    help: { definition: 'Messages that failed, by the error WhatsApp returned. Before 03 Oct the failed messages come from the manual reach without a reason: "Unclassified (Meta manual)".' },
  },
  'process.npsScore.byReason': {
    help: { definition: 'Detractor cases by the reason category recorded on the Detractor Follow-up page, live. "Not yet classified" = a case without a reason yet. Click a category to see its sub-reasons. Same total as the other follow-up charts (Historical left out).' },
    interactions: ['Click a category to see its sub-reasons; "← All reasons" goes back'],
  },
  'process.npsScore.byStatus': {
    help: { definition: 'Detractor cases by status (Open, Closed, Disputed), worked out from the follow-up stage, live. Click a status to see its stages. Historical cases have no status and are left out. Same total as the other follow-up charts.' },
    interactions: ['Click a status to see its stages; "← All statuses" goes back'],
  },
  'process.npsScore.resolvedByTime': {
    help: { definition: `Detractor cases by age from case creation: resolved cases by the time they took, open cases by their age today. Bars left of the "Close SLA ${NPS_SLA.closeDays} d" line are within SLA, right of it breached. Solid = resolved; hatched = still open. Unresolved and Historical have no SLA and are left out.`,
      formula: `Closed within SLA = resolved within ${NPS_SLA.closeDays} d ÷ all resolved · Contacted within ${NPS_SLA.contactHours} h = contacted within ${NPS_SLA.contactHours} h ÷ cases contacted, resolved or open beyond ${NPS_SLA.contactHours} h (each counted once)` },
  },
  'process.npsScore.detractors': {
    help: { definition: 'Every ★ rating of the period, newest first, with its follow-up case (stage, status, reason, owner, time open) and the customer\'s comment (phone numbers and e-mails masked).' },
    interactions: ['Click a row to open its follow-up case', ODOO],
  },
  'process.kaizen.byStatus': {
    help: { definition: 'Kaizen cards by status.' },
    interactions: ['Click a segment to filter the card list by it'],
  },
  'process.kaizen.byType': {
    help: { definition: 'Kaizen cards by improvement type.' },
    interactions: ['Click a segment to filter the card list by it'],
  },
  'process.kaizen.byDepartment': {
    help: { definition: 'Kaizen cards per department.' },
    interactions: ['Click a bar to filter the card list by it'],
  },
  'process.kaizen.responsible': {
    help: { definition: 'Open and closed Kaizen cards per responsible person.' },
    interactions: ['Click a bar to filter the card list by that person'],
  },

  // ================================================ MARCOM (Promotion) ==============================================
  'marcom.spending.spendVsRevenue': {
    help: {
      definition: 'Marketing spend against the revenue attributed to marketing, per month, with the budget and spend as % of revenue.',
      notes: 'Ratios divide sums; they are never averaged across months or brands.',
    },
  },
  'marcom.spending.byCategory': { help: { definition: 'Marketing spend by category: campaigns as one category next to the non-campaign categories.', } },
  'marcom.spending.reconciliation': { help: { definition: 'Campaign + other spend against the total booked by finance, per month and brand.', } },
  'marcom.spending.otherLines': { help: { definition: 'The non-campaign marketing expense lines, as uploaded.' } },
  'marcom.spending.budgetUtilization': {
    help: { definition: 'Spend against budget per brand or company.', formula: 'Budget utilization = Σ spend ÷ Σ budget', notes: 'Above 100% = over budget.' },
    interactions: ['Switch By Brand / By Company'],
  },
  'marcom.spending.brandGrowth': {
    help: { definition: 'Brand revenue this year against the same months last year.', formula: 'Brand Growth = (Revenue − Revenue LY) ÷ Revenue LY' },
    interactions: ['Switch By Brand / By Company'],
  },
  'marcom.spending.cac': {
    help: {
      definition: 'Marketing spend per new customer, and as a share of the average first invoice.',
    },
  },
  'marcom.spending.cpc': { help: { definition: 'Social post cost per click.', } },
  'marcom.campaigns.spendVsRevenue': { help: { definition: 'Spend and revenue of each campaign, with the revenue ÷ spend rate.', } },
  'marcom.campaigns.roiTrend': {
    help: { definition: 'ROI per month this year against last year, with the YTD ROI.', formula: 'ROI = Σ revenue attributed ÷ Σ spend' },
  },
  'marcom.campaigns.roiByCampaign': { help: { definition: 'ROI of each campaign against the green / red bands.', formula: 'ROI = revenue attributed ÷ spend' } },
  'marcom.campaigns.timeline': { help: { definition: 'Campaigns on a calendar from start to end date, coloured by status.' } },
  'marcom.campaigns.cityMap': { help: { definition: 'Campaign spend by city.' } },
  'marcom.campaigns.costByType': { help: { definition: 'Campaign cost by media type.' },
    interactions: ['Switch the chart view'] },
  'marcom.digital.followers': { help: { definition: 'Followers per platform (latest month uploaded), with the Meta total (Facebook + Instagram).' } },
  'marcom.digital.ctr': { help: { definition: 'Click-through rate overall and per platform.', formula: 'CTR = Σ clicks ÷ Σ impressions' } },
  'marcom.digital.engagementRate': { help: { definition: 'Engagement rate overall and per platform.', formula: 'Engagement Rate = Σ (paid + organic engagement) ÷ Σ impressions' } },
  'marcom.digital.organicVsPaid': {
    help: { definition: 'Paid and organic engagement per month, with the organic share.', },
    interactions: ['Switch stacked / grouped'],
  },
  'marcom.digital.bounceRate': { help: { definition: 'Share of website visitors who left after one page.', formula: 'Bounce Rate = Σ bounce visitors ÷ Σ visitors' } },
  'marcom.digital.avgSession': { help: { definition: 'Average website session length.', } },
  'marcom.digital.byBrand': { help: { definition: 'Every digital KPI of the page per brand, for the selected period.', } },
  'marcom.trade.compliance': { help: { definition: 'Retail display compliance: latest month, average and monthly trend.' } },
  'marcom.trade.giveaways': { help: { definition: 'Giveaway stock: latest month, average and monthly trend.' } },
  'marcom.trade.printed': { help: { definition: 'Printed material stock: latest month, average and monthly trend.' } },
  'marcom.trade.eventsByType': { help: { definition: 'Trade events per month by event type.' },
    interactions: ['Switch the chart view'] },
  'marcom.trade.eventsTimeline': { help: { definition: 'Trade events on a calendar.' },
    interactions: ['Switch the chart view'] },
  'marcom.trade.attendance': { help: { definition: 'Event attendance against the expected number.', } },
  // ---- Product Development Plan (2026-12-01) ------------------------------------------------------------------------
  'productDevelopment.page': {
    help: {
      definition: 'How to use this page: the development pipeline of every product, from Idea to Launched, with its status and launch dates.',
      formula: [
        '1. Filters (top): Search, Family, Brand, Subfamily, Status, Stage, Owner, Priority and the target launch range narrow every card, chart and table.',
        '2. Cards: click a card to open the list of its products; click a product to open its panel.',
        '3. Development Stage: hover a stage for its first products, click it to filter the page on that stage (click again to clear).',
        '4. Cancelled by reason: why products were cancelled (the reason picked when they were); click a bar for its products. Next to it, Blockers & decisions: the open items; click one for its product.',
        '5. Where we stand: products by family and stage; click a number for its products, a family to filter the page.',
        '6. Launch calendar: launches per month and year; hover a cell for its products, click it for the list. Toggle Month / Quarter and All / Launched / Planned (the buttons wear the colours of the cells).',
        '7. Status: automatic from the start date, the target launch and the stage (each stage gets an equal share of the time); behind schedule or past the target = At Risk. Admin / Data editor can set it by hand (pin) and reset it; Cancelled needs a reason from the list.',
        '8. Data entry & follow-up (second tab): add and edit products, status updates, blockers, and the Excel import.',
      ],
      notes: 'Cancelled products stay in Total products only. Launched products have no status.',
    },
  },
  'productDevelopment.total': { help: { definition: 'Every product in the filter, launched, in progress, planned and cancelled. Total = Launched + In Progress + Planned + Cancelled.', formula: 'Total = Launched + In Progress + Planned + Cancelled' } },
  'productDevelopment.inMarket': { help: { definition: 'Products in the Launched stage (already in market).', formula: 'Stage = Launched' } },
  'productDevelopment.active': { help: { definition: 'Not launched, not cancelled, with a target launch from today to 12 months ahead.', formula: 'Not launched, not cancelled, today ≤ target launch ≤ today + 12 months' } },
  'productDevelopment.planned': { help: { definition: 'Not launched, not cancelled: no target date, a target more than 12 months away, or a target date already passed.', formula: 'Not launched, not cancelled; no target, target > 12 months away, or target passed' } },
  'productDevelopment.onTrack': { help: { definition: 'Not launched products whose status is On Track: at or past the stage expected for today, target date not passed.', formula: 'Current stage ≥ expected stage today, and target launch not passed' } },
  'productDevelopment.needAttention': { help: { definition: 'Not launched products whose status is At Risk (automatic) or Blocked (set by hand), plus any added status flagged "Need attention".', formula: 'At Risk + Blocked (+ added statuses flagged Need attention)' } },
  'productDevelopment.cancelled': { help: { definition: 'Products set to Cancelled by hand, each with a reason from the list. They are left out of In Progress, Planned, the stage funnel and the launches.', formula: 'Status = Cancelled (manual)' } },
  'productDevelopment.upcoming': { help: { definition: 'Not launched, not cancelled, target launch from today to the window end.', formula: 'Not launched, not cancelled, today ≤ target launch ≤ today + window days' } },
  'productDevelopment.cancelledByReason': {
    help: {
      definition: 'Cancelled products by the reason chosen when they were cancelled. Reasons are managed by Admin.',
      formula: 'One bar per reason = the Cancelled card\'s products with that reason; Σ bars = the Cancelled card',
      notes: 'Reasons with no product are hidden. A deactivated reason still shows on the products that have it.',
    },
    interactions: ['Hover a bar for the count, its share of the cancelled products and their names', 'Click a bar to open its products', 'Click the CANCELLED badge for every cancelled product'],
  },
  'productDevelopment.funnel': {
    help: { definition: 'Products per development stage, in order. In progress = not launched and not cancelled.', formula: 'In progress = not launched and not cancelled', notes: 'The number of stages (N) is the admin stage list; it drives the automatic status.' },
    interactions: ['Hover a stage for its first products', 'Click a stage to filter the page on it and open its products; click again to clear'],
  },
  'productDevelopment.launchCalendar': {
    help: {
      definition: 'Launch calendar: when launches happen. Launched products by their actual launch month (green), planned products by their target month (hatched blue). Darker = more launches.', formula: 'Launched by actual launch month; planned by target launch month',
      notes: 'A red corner marks planned launches whose target date has passed (overdue). The current month is outlined. Cancelled products are left out.',
    },
    interactions: ['Hover a cell for the count and the products', 'Click a cell to open its products', 'Switch Month / Quarter and All / Launched / Planned (Launched = green, Planned = hatched, like the cells)'],
  },
  'productDevelopment.statusFilter': { help: { definition: 'Filter on the effective status: On Track, At Risk, Blocked, Cancelled, an added status, Not set (no start date or target), or Launched.', formula: 'Status = manual override, else the automatic status' } },
  'productDevelopment.statusField': {
    help: {
      definition: 'Calculated from start date, target launch and stage. Each stage gets an equal share of the time. Behind schedule = At Risk. Admin / Data editor can override.',
      formula: 'Expected stage today = min(N, ⌊(today − start) ÷ ((target − start) ÷ N)⌋ + 1); On Track when the current stage ≥ expected and the target date has not passed.',
      notes: 'Blocked and Cancelled are set by hand only; Cancelled needs a reason from the Cancellation reasons list (a note is optional). No start date or target launch = Not set. Launched products have no status.',
    },
  },
} as const satisfies Record<string, VisualHelpEntry>;

export type VisualHelpId = keyof typeof VISUAL_HELP;

/** Only equations need an explanation icon. Clear counts, values and charts stay quiet. */
export interface VisualHints {
  help?: VisualHelpContent;
  interactions?: readonly string[];
}
const NO_HINTS = new Set<VisualHelpId>([
  'promotion.criticalNumber.workingDays',
  'promotion.criticalNumber.holidays',
  'promotion.criticalNumber.closures',
  'promotion.criticalNumber.restDays',
]);
const CLEAR_CHARTS = new Set<VisualHelpId>(['process.npsScore.satisfactionTrend']);

/** Keep the reviewable definitions in the registry, but only render useful hints. */
export function vh(id: VisualHelpId): VisualHints {
  if (NO_HINTS.has(id)) return {};
  const entry: VisualHelpEntry = VISUAL_HELP[id];
  return {
    help: entry.help.formula && !CLEAR_CHARTS.has(id) ? entry.help : undefined,
    interactions: entry.interactions,
  };
}

export function vhById(id: string): VisualHints | undefined {
  return Object.prototype.hasOwnProperty.call(VISUAL_HELP, id) ? vh(id as VisualHelpId) : undefined;
}
