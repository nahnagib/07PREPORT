# Changelog

Format loosely follows [Keep a Changelog](https://keepachangelog.com/). This project doesn't tag
releases yet (still pre-1.0, Phase 1 of the migration plan) — entries are grouped by what's
actually landed in git history plus what's currently uncommitted.

## [Unreleased]

### Fixed (Product Development Plan: Delete product did nothing, 2026-11-30)
- Root cause: the shared `ConfirmDialog` overlay (z-index 1000) sat UNDER the product drawer's backdrop (1001) and
  drawer (1002). The dialog was visible through the translucent backdrop, but the click on its Delete landed on the
  backdrop, which closes the drawer: no DELETE request was ever sent and the product stayed. The API and the soft
  delete were fine. Same for deleting a status update or a blocker / decision from the drawer.
- `ConfirmDialog` now sits at 1100 (above drawers and modals, below the help tooltip at 2000).
- The drawer's product delete now closes the drawer once, refreshes the page once and shows "Deleted XT-… …" on the
  Data entry / Dashboard page; an API error stays in the drawer. Tests: drawer delete (UI), z-order guard,
  `DELETE /products/XT-052` permissions (route), soft delete of a Launched product keeps updates, stage history and
  audit and leaves every list / dashboard / follow-up (DB). No migration.

### Changed (Sales_Target_Structure.xlsx is the one file for teams and targets, 2026-11-30)
- New sheet **Assignments** (SalespersonKey, SalesTeamKey, FromMonth, Event Join / Transfer / Change / Left,
  TargetFollows, Channel): the only place for team membership and the channel by month. People.TeamKey / Status /
  LeftMonth are computed from it (People.Seller Yes / No replaces typing Inactive).
- Sheet **Targets** moved into the file with typed columns only (Year, Month, SalespersonKey, amounts, TargetLevel); the
  team, company, city, segment, channel and the Director rows are computed. `sales_targets.xlsx` is generated
  (`structure_model.py export`), never edited.
- The ETL reads the structure file only (`core.sales_structure`, `config.input_check.run_input_path`): a value-only copy
  and the generated targets, same 19-column layout, so TargetsLoader / conform / hierarchy are unchanged. An upload or a
  run with an ERROR check is refused.
- `TargetFollows = No` (structure_model.py build): the person's remaining targets stay in the old team on a new vacant
  seat (9001+).
- Pre-filled from the 2026-11-30 files: 100 assignments; the generated sales_targets.xlsx equals the previous one on every
  amount, key, team and channel (2025 = 119,535,275.00, 2026 = 169,164,532.94).

### Added (Product Lifecycle: click a segment to filter the page, 2026-11-24, round 3)
- A click on a Pareto bar, its x-axis label, its legend item or its pill selects that segment; Ctrl / Cmd + click adds or
  removes more; clicking the only selected segment clears it. Every other visual (KPI cards, Product Detail grid and its
  exports) shows only the selected segments; the Pareto keeps every bar and dims the others (35%).
- The selection is a chip in the filter bar ("Segment: Growing ✕"), counts in the Filters badge, is cleared by Reset
  filters and is kept in the URL (?segment=growing,declining). It uses the API's segments (the Date filter's period).
- Shared components (opt-in, other pages unchanged): ComboChart highlightedCategories / clickableAxisLabels and an
  additive flag on onCategoryClick; FilterBar chips / extraActiveCount.

### Changed (PDP design fixes + Product Lifecycle on the Date filter, 2026-11-24, round 2)
- **Product Lifecycle**: Growing / Mature / Declining now compare the Date filter's period with the prior period of the same
  length (default 12 months), computed in the backend; nothing sold before = Growing. Every label (legend, "?" help, Pareto
  series, KPI sub-line, table headers, exports) shows the period ("Last 12 months", "Last 90 days", or the dates).
- **Product Development Plan**: Where we stand table, Launch roadmap (next 90 days, its months only) and Blockers &
  decisions restored; the Development stage pipeline is a compact row of chevrons (count, share, overdue, readiness, next
  target, hover = top products, click = details table). The year chart no longer dims the other years.

### Changed (Product Development Plan dashboard redesign + Brand, 2026-11-24)
- **Brand**: new optional last column in Product_Development_Input.xlsx (Products!U, Lists!J dropdown); the import reads it by
  header name (blank or missing = "Unassigned"); migration 0082 `pdt_product.brand`; Brand filter next to Family.
- **Filter bar**: the app's shared FilterBar (Filters header + badge, Hide filters, Reset filters, last Excel import on the right).
- **KPI cards**: Total = In market + Active (target within 12 months) + Planned (no date / > 12 months / date passed, with the
  split under the number); status row On track / Need attention / Launches in next 90 days on not-launched products, with a
  "Health not set" note. Every card opens a sortable, searchable details table (CSV / Excel) of its products.
- **Charts**: Development stage pipeline (stage bars with share and overdue badge; a click filters the page and opens the
  stage), Where we stand as family x stage stacked bars (clickable segments; Table view toggle), Launches by year chart,
  launch roadmap = the 90-day card. Shared GroupedBarChart gained optional bar clicks, end labels and a hidden legend.

### Changed (B2B / B2C Directors in sales_targets.xlsx, 2026-11-17)
- **Directors from the targets sheet**: `TargetLevel = Director` rows carry the director's own SalespersonKey; Salesforce
  Performance lists them under that key (Salesperson filter, people list, tiers, top people, drill-down, exports) with the
  channel's actual and their own prorated target. The app-user role lookup and key = -segmentKey are gone.
- **Totals = Salesperson rows only** (`PEOPLE_TARGETS`): the company target never counts a director; the Tachometer's
  director target level option is removed.
- **ETL**: Director rows need the director's key; a Director month that differs from its segment's Salesperson sum is a
  WARNING (task notes). New `scripts/sales/reload_targets.py` reloads only `fact_sales_targets` from the sheet.
- **Fixed**: two directors computed in parallel overflowed the DB pool queue ("Queue limit reached"); they now run one after
  the other. A director picked in the Salesperson filter hides the admin reconciliation line (no company total).

### Changed (page edits round 6, SKU Trend data, directors as plain sales people, 2026-11-16)
- **Salesforce Performance: B2B / B2C Directors are sales people like anyone else.** One row builder (`personRow`) for every
  person; a director's is fed with the channel's Tachometer figures (actual = the channel's sales, target = its full
  target) and gets the channel's contribution rows, so selecting them works in every chart. The "Director · B2B" label and
  the "everyone but directors" LYD sums (`moneyPeople`) are gone; a customer filter now narrows a director's figures
  instead of hiding them. Total sales people / Team pulse stay the company figures (Tachometer YTD Value).
- **SKU Trend data** (section still hidden): migration 0079 `product_stock_period_end`, an ETL step that keeps each period
  end's on hand, a one-time read-only backfill script, API `/product-dashboard/bcg-matrix/sku-trend`.
- **Page edits**: BCG status cards with on-hand qty / value and class ASP, PIM brand ASP, Lifecycle Pareto SKUs tooltip,
  Stock Velocity DOH thresholds, Receivables Debt to YTD Sales % inline, ComboChart optional props (unchanged by default).

### Fixed (ETL: ProductExclusions.xlsx from the admin side, sales_build mirror repair, one Critical Number tab, 2026-11-15)
- **ProductExclusions.xlsx can be replaced from ETL Control Center** although the server's input folder is read-only: the
  upload is validated, the current file backed up, and the new one saved in the writable `ETL_INPUT_UPLOAD_DIR`
  (`/etl/input_admin`), which every run reads first (`config.input_check.effective_input_path`: Settings, the sales-build
  input signature, preflight). The card shows *Upload / Replace* for it and "Uploaded here" once the admin copy is in use.
- **sales_build failed every 30 minutes** with `product.product: field(s) ['categ_id', 'sub_brand_id', 'product_family_id',
  'size_dimensions_id'] are not mirrored`: a 02:00 full check had saved the new field list while re-reading only recently
  changed products. The mirror now records which fields every stored record holds, checks stored payloads once when that
  differs from the field list, and re-reads the dataset in full (dropping records no longer in Odoo) when any record lacks
  one. The build's error now names the fix.
- openpyxl's "Data Validation extension is not supported" warning is silenced in the ETL runner; it hid the real error.
- Admin Panel: the **Critical Number** tab was listed twice (merge duplicate); one remains. Test guards unique tabs.

### Changed (Salesforce Performance: Team pulse = Tachometer, B2B / B2C Directors, reconciliation, 2026-11-15)
- **Team pulse = the Tachometer's YTD Value card.** The pulse and the Total sales people card's variance now come from
  `computeYtdCard`, the same function as the Tachometer, with the same filters and anchor date. Same actual, same prorated
  target-to-date, same admin overrides, same full-year target, so the two pages cannot drift apart. The Total card's count
  stays the people count. With a tier selected the pulse shows that tier's people only, labelled
  "Pulse · <tier> (<n> people)". With the default Customer Group B2B + B2C (local data, 15 Nov):
  - Before (sum of the 30 listed people): LYD 124.6M of 145.5M = 85.6%, full year 164.7M.
  - Now: LYD 149.2M of 148.6M = 100.4%, full year 168.5M (= Tachometer).
  - The Tachometer's 137.8M seen earlier is B2B + B2C for Majaal + Tika only; Athena adds 11.3M of B2B/B2C sales with no
    target.
- **Directors row** under Team tiers: B2B Director and B2C Director, the channel owners.
  - Actual = the channel's Tachometer YTD Value.
  - Target = the channel's `TargetLevel = Director` rows of sales_targets.xlsx when there are any, else every target row of
    the channel (same proration and overrides).
  - Same tier rules and card style as the people cards. Clicking a director filters the page to that channel (chip,
    `?channel=B2B|B2C`).
  - Directors are never counted in the tier counts, tier mix, rankings, MoM chart or people list. They dim when a tier or
    the Customer Group leaves them out.
  - A B2B / B2C Director user gets only their own channel's card (role scope). A salesperson gets none.
  - The Directors PDF export carries the company total.
- **Director target rows never double count.** Every target sum (Tachometer, Critical Number share, Salesforce allocation,
  salesperson admin) now leaves out `TargetLevel = Director` rows (`PEOPLE_TARGETS`). Only the director cards read them
  (`DIRECTOR_TARGETS`).
  - The ETL now accepts such rows: a director row needs no salesperson but must name B2B or B2C. Before, a row without a
    salesperson stopped the sales build.
  - `sales_targets.xlsx` has no director rows today, so the cards use the channel target.
- **Reconciliation (admins only):** a Data Quality line "LYD X of sales and LYD Y of target are not on any listed person
  (no target, vacant seat, director or unassigned)". It opens a breakdown by reason and salesperson. Local, default
  filters: 24.6M of sales on 15 people with no target, 3.1M of target on 2 vacant seats.
- **Tests:**
  - backend `directorTargets.test.ts` (director rows replace the channel sum, never counted in totals, no overrides),
    `salesPeoplePerformance.test.ts` and `.routes.test.ts` (B2B / B2C Director scopes, salesperson, admin-only
    reconciliation);
  - DB test `salesforceTachometer.db.test.ts` (`vitest.salesforce-db.config.ts`): both real endpoints agree for no
    filters, B2B + B2C, B2B, B2C, one company and a custom anchor date;
  - ETL `test_sales_conform.py`;
  - frontend page tests.

### Release 2026-11-15 (pushed to main): summary of round 1, round 2 and the push fixes
Details are in the entries below. DevOps steps: `DEPLOY_NOTES.md` (migrations 0070–0078, the new ProductExclusions.xlsx).
- **Merged in:** the Last 12 Months BCG rework and the Product Development Plan module (TIKA R&D: tree, roadmap, projects,
  launches, feedback, policy, admin; migrations 0075–0077). The Salesforce Performance page moved to People.
- **Round 1:**
  - BCG Matrix: Total SKUs hero, clickable status cards, a new product status table, company in the product hover.
  - PIM: the Categories donut is gone.
  - Lifecycle: "?" on every card, Freshness over Active + Non Active.
  - Salesforce: "Tiers" wording, the variance % as its own pill with one minus sign.
  - Detractor Follow-up: SLA Performance / Status / Stages sections.
- **Round 2:**
  - One definition of "our products": Unclassified > Dormant > Active > Non Active, and every Product page uses Active +
    Non Active only.
  - The ProductExclusions.xlsx 2026-11-15 structure, with the matched rule stored per product (migration 0078).
  - Lifecycle Discontinued = no sale in 365 days.
  - One BCG colour map. The missing-cost note is an admin-only data quality row.
  - Shorter help and captions on every Product page.
  - Salesforce: a tier card filters the whole page (`?tier=`).
- **Push fixes (Part A and pre-push):**
  - Product Movement "Discontinued" uses the same rule (no sale in 365 days). Live: 404 vs Lifecycle's 401, because the
    period ends today and the ETL as-of date is two days earlier.
  - The PROMPT files and the unpublished manual PDFs are untracked. The MARCOM workbooks and the FullAccess manuals stay
    tracked.
  - Stale PDP migration numbers in comments are fixed.
  - CI was already red on `main`; it is green again. The data/ingestion lint passes (black, safe ruff fixes, the vendored
    copy excluded). The engine-neutral `HEX(source)` filter in the NPS reach reconciliation is restored (the merge had
    brought back the SQLite-incompatible `CAST(... AS BINARY)`). 7 ESLint false positives in changed files are cleared.

### Changed (Salesforce Performance: a Team tiers card filters the whole page, 2026-11-15)
- Clicking a Team tiers card filters every section to that tier: Top people by category (only that tier's card), Team pulse
  (recomputed for its people: "Team pulse · <tier>"), Tier mix (that tier highlighted, the others dimmed), MoM performance
  by tier (only that tier's line, over everyone in the search), the people table, search, the contribution pie, the
  monthly chart and every export.
- The chosen card keeps `aria-pressed`, the other cards (Total included) dim, and a removable chip "Tier: <name> ×" sits
  above the sections. The tier is in the URL (`?tier=critical`): a refresh or a shared link keeps it, and an unknown value
  is ignored. Clicking the card again, Total sales people, or the chip × clears it.
- Tests: every section follows the tier, the three ways to clear, and the URL round trip.

### Changed (Product pages: shorter text, 2026-11-15)
- Every Product "?" is now one line plus its formula. The long notes paragraphs (BCG per-class advice, Stock Aging layers,
  Overstock excess, Stock-Out risk levels) are gone. A test keeps it that way: no `notes`, definition ≤ 90 characters.
- The matrix panels read "High volume · high margin" etc. (`BCG_RECOMMENDATION` removed). The Pareto legend is short
  ("First sale ≤ 180 d", "Last 90 d > +20%", …). Grid sub-titles no longer explain sorting and filtering. Card captions
  are a few words ("Last 90 days", "of N sold", "Finished goods", "Partner brands · by volume").
- Every removed text is in `Claude outputs/2026-11-15-page-edits/manual-changes.md` (Round 2), under its manual chapter.
- Also fixed: the `toProductFacts` test fixture had no `productStatus` and failed after the portfolio rule (section 1).

### Changed (BCG Matrix: one class colour map; missing-cost note → admin data quality row, 2026-11-15)
- The four BCG summary cards now use the matrix colours from the one map, `BCG_COLOR`: Stars gold, Cash Cows green,
  Strategic blue, Dogs red. Before they used the status colours (green / amber / grey / red). The matrix panels and bars,
  the hover chips, the status table, Product Detail, the PIM brand drill and the Stock Velocity buckets already read
  `BCG_COLOR`. Contrast on the dark card background passes AA: gold 6.8–7.6:1, green 5.4–6.0, blue 5.5–6.1, red 5.1–5.6.
  `KpiTile` has a new optional `valueColor`.
- "35 Active products have missing cost data in Odoo …" is gone for normal users. Admins (`user.isAdmin`) see it as the
  Data Quality row of the Pipeline pages: "35 Active products have no cost in Odoo (counted as low margin)". The line is a
  link that opens Product Detail with Cost data = Missing applied (`?costData=missing` also works as a link). The row is
  one shared component, `components/DataQualityRow.tsx`, extracted from Pipeline Health (which looks the same).
  `DataGrid` has a new optional `initialColumnFilters`. No other Product page had a data-quality sentence.

### Changed (Product Lifecycle: Discontinued = no sale in 365 days, 2026-11-15)
- "Discontinued" stays the segment name (the round-1 rename to Dormant was never applied). Its rule is now **no sale in the
  last 365 days**, among Active + Non Active products only. "Archived in Odoo, or…" is gone from the ETL rule
  (`_lifecycle`), the card "?", the Pareto help and legend, and `docs/product_data_runbook.md`. Archived products are
  Dormant and never listed. Test: `test_discontinued_is_only_no_sale_in_365_days_archive_status_plays_no_part`.
- Segments today (live, portfolio rows): New 174 · Growing 249 · Mature 325 · Declining 324 · Discontinued 401 · Never sold
  1,025. All 401 Discontinued were already unarchived, so the rule change alone moves nothing. At the next refresh (read-only
  check, new exclusions file): New 173 · Growing 249 · Mature 324 · Declining 324 · Discontinued 399 · Never sold 765.

### Changed (One definition of "our products": Active + Non Active, 2026-11-15)
- Every SKU is in exactly one bucket: Unclassified > Dormant > Active > Non Active (never sold included). One shared helper
  on each side: backend `measures/productPortfolio.ts` (`productStatusOf`, `combineStatuses`, `isPortfolioStatus`),
  frontend `lib/product/portfolio.ts` (`isPortfolio`, `portfolioOf`), ETL `product_status()`.
- The Product pages' product list is now the portfolio (Active + Non Active) by that rule, not "OnProductPages = 1".
  `toProductFacts` filters again, so BCG, PIM + brand drill, Lifecycle and Stock Velocity all read the same rows. Dormant
  and Unclassified are counted only by Total SKUs, their own cards and the status table's own tabs.
- Live effect today: the lists go from 2,490 to 2,498 rows. The 4 shared pseudo-products (ids 5550–5553: PoS down
  payment, gift card ×2, wallet top-up, one row per company) were counted as Non Active by the cards but shown on no page.
  Now they are listed as Never sold, until ProductExclusions.xlsx excludes them. Archived and excluded = Unclassified
  (146 SKUs at the next refresh).
- Mature SKUs % = Mature ÷ portfolio after the page filters (`maturePct`): 13.05% → 13.01% today. Portfolio Freshness uses
  the same helper: 6.99% → 6.97%.
- `bcgExcludedCategory` (legacy, 0 rows today) keeps working; the portfolio rule comes first.

### Changed (ProductExclusions.xlsx: the 2026-11-15 structure and meaning, 2026-11-15)
- The reader accepts the new file (sha1 `08a87554…`): Customers 36 rows, Categories 5, Products 695 (501 Exclude / Yes, 194
  Exclude / No). Every reference column is ignored. "Archived in Odoo" and "Product Type" are never matched on (archive
  status always comes from Odoo). There is no "Price Fix (Odoo)" sheet, and Instructions / Summary / Lists are not read.
  Active = No rows are ignored (Customers 10, Categories 2, Products 194). The module docstring describes the new
  structure.
- Each rule keeps its Reason. Every Unclassified product now stores the rule that matched in the new column
  `ExclusionRule` (sheet, Company, Excel row, Reason; e.g. "Categories sheet · All · Packaging · row 2 · Manufacturing
  packaging, not sold"). The status table's Unclassified tab shows it. **Migration 0078** (not applied) adds the column.
  Until it is applied, the ETL leaves the column out and the table shows "Products sheet" / "Categories sheet".
- Products in the automatic Raw Materials category are now Unclassified (rule "Automatic · Raw Materials category").
  Before, they were off the pages but counted as Non Active. 0 SKUs today.
- One status rule in the ETL, `product_status()` (Unclassified > Dormant > Active > Non Active), used by the build.
- New read-only check `data/etl/scripts/product/check_product_status.py`. It reads the local DB (SELECT only) and the file,
  and reports today's buckets vs the next refresh per company, the what-if for the pending rows, and every product that
  changes bucket. Its "today" reproduces the live cards exactly. Next refresh (All): Total 4,289 = Unclassified 577 (207) ·
  Dormant 1,479 (1,589) · Active 1,051 (1,055) · Non Active 1,182 (1,438). Majaal 416 / 1,470 / 973 / 1,132; Tika
  190 / 108 / 78 / 50.
- Upload validation: tests for the new structure (accepted) and for a missing required column (rejected, naming the
  sheet and column). New test file `test_product_exclusions_structure_2026_11_15.py` covers: Exclude / Keep precedence,
  All vs one company, Active = No ignored, a category with a product Keep, a customer Keep overriding Inter Company, a
  missing sheet or column, a bad id row skipped with its Excel row, and the stored rule text.

### Changed (Detractor Follow-up: labelled sections, new order, 2026-11-15)
- The board now has three section titles, styled like the other pages' section titles (14px bold), in this order:
  **SLA Performance** (Close SLA missed, Contact SLA missed, Resolved last 30 days within SLA), **Status** (Open, Closed,
  Disputed, Not classified), **Stages** (the "New detractors appear…" note, then the kanban).
- "Not classified" moved from the SLA row to Status. It counts every board case with no reason, any status, so it
  overlaps Open / Closed / Disputed; its sub-line now says so. The "?" help, the responsive grids and the kanban are
  unchanged. Docs: `docs/nps-followup.md`. Tests: `followupSla.test.tsx` (three SLA cards, Not classified card, section
  order).

### Changed (Salesforce Performance: "Tiers", variance spacing, 2026-11-15)
- The performance classification (Top performer, On target, Behind target, Need attention, Critical) is called a "tier"
  in the UI. That covers: Team tiers, Tier mix, MoM performance by tier, "No one in this tier", the Tier column and
  filter, the chart tooltip, exports, visual help and `docs/sales-people-performance.md`. The internal names
  (`PeopleStatus`, `statuses`, `status`) and the API are unchanged.
- Variance: the amount and the percentage are now two elements. The amount is on the main line and the % is its own
  pill in the same colour, 8 px apart. Both use one minus sign (U+2212) through the new `formatSignedPercent`, also on
  the Top people cards and the details table. `formatVariance`, which uses an ASCII hyphen, is still used by Critical
  Number, Customer Growth, Invoices Engine, Revenue Trend, Tachometer (+ drill) and the Missing Trend modal. Those pages
  are not changed.
- Not done: B2B / B2C Director cards. `Input/sales_targets.xlsx` (and `v_sales_targets`) holds Salesperson-level targets
  only (2025: 208 rows, 2026: 396 rows), with no director or channel rows, so there is no director target to show.

### Changed (Product Lifecycle: card definitions, Portfolio Freshness = Active + Non Active, 2026-11-15)
- Every KPI card (Mature SKUs, Discontinued, Portfolio Freshness) has the standard "?", with its definition taken from the
  ETL rule (`product_dashboard.py` `_lifecycle`) and the config values (`lifecycle` in `product_dashboard.json`). The
  Pareto lists one definition per segment under the chart (New, Growing, Mature, Declining, Discontinued, Never sold).
  The segments are as of the last data refresh, not the Date filter.
- Portfolio Freshness = SKUs first sold in the last 180 days ÷ (Active + Non Active SKUs after the page filters). Dormant
  and Unclassified are left out. The sub-line shows the split, e.g. "174 new SKUs · 168 Active · 6 Non Active". On the
  local data the result does not change (7.0%, 174 / 2,490): the Lifecycle list never holds Dormant or Unclassified rows.
- Not changed yet: renaming "Discontinued" to "Dormant" and aligning its rule with BCG (archived in Odoo). On the local
  data all 401 Discontinued products are unarchived products with no sale in 365 days. Archived products are not on the
  Product page lists at all (only the BCG status cards count them). The literal change would show Dormant 0 and move the
  401 into Mature, so it waits for a business decision.
- Follow-up (not changed): "Mature SKUs — % of filtered portfolio" still divides by every listed SKU, not by
  Active + Non Active.

### Removed (PIM Contribution: Categories donut, 2026-11-15)
- The "Categories" card is gone: its By Volume / By Value toggle, Export image, the top-8 legend and the "Other (+N)"
  row, plus its page state, visual-help entry (`product.pimContribution.categories`) and test id. The Category filter and
  the Category level of the Product Hierarchy Contribution drill stay. Brand Performance now sits directly above the
  Hierarchy / ASP row, with no empty space. Test: `productGrids.test.tsx`.

### Changed (BCG Matrix: Total SKUs hero, clickable status cards, product status table, company in the hover, 2026-11-15)
- Total SKUs is a full-width card in the Critical Number hero style (same 40px number and accent border, global
  `.ps-cn-hero`). The breakdown is four chips: Active · Non Active · Dormant · Unclassified. Each chip opens that status.
- The four Product Status cards are clickable (hover lift, focus ring, Enter / Space). Each opens the new page
  `/product/bcg-matrix/products?status=active|non_active|dormant|unclassified`, which carries the BCG page's Company and
  Date filters in the URL. (The Product pages have had only those two filters since 2026-11-14.)
- The status table lists one row per SKU (Odoo variant): product, internal ref, company, category, vendor, status, units
  (period / prior period), sales value, profit and GP% (profit access only), quantity on hand, last sale and an Odoo link.
  It has status tabs with counts, search, sort, column filters, 50 rows per page, and CSV / Excel / PDF export. Non Active
  has a With stock / Zero stock switch. Dormant shows "Archived in Odoo" (the archive date is not loaded, so it reads
  "not loaded"). Unclassified shows the ProductExclusions.xlsx rule that matched (Products sheet, or Categories sheet +
  category).
- New read-only endpoint `GET /product-dashboard/bcg-matrix/products` (same params and `bcg_matrix` permission as
  `/overview`). It builds the rows with the cards' own SKU grouping (`groupBySku` + `combineSkuStatus`), so the counts
  equal the cards. Checked on the local DB for all companies, Majaal, Tika and a custom range: 4,289 = 1,055 / 1,438 /
  1,589 / 207, with stock 736. If the rows ever disagree with the cards, the page says so.
- The BCG product hover now uses the shared `ProductTooltip`: the company chip sits first, under the product name, as on
  every other Product page hover.
- Visual help: `product.bcgMatrix.totalSkus`, `.productStatus`, `.statusTable`. Tests: backend `productDashboard.test.ts`
  (table = cards, with-stock split, rule, archived, profit stripped); frontend `bcgStatusTable.test.tsx` and
  `productGrids.test.tsx`.

### Changed (NPS reach 12 Jul – 02 Oct = approved manual figures, 2026-11-11)
- Migration 0071: `process_nps_reach_manual`, seeded with the 8 approved rows (Meta exports + estimates, per company and
  period), spread evenly per day into `v_process_nps_reach` (new column `source` = etl / manual / estimate). Before
  03 Oct the manual figures replace every state the source kept, so nothing is counted twice; their errors are
  "Unclassified (Meta manual)". The ETL never writes the table.
- The Survey Reach cards and the Response Rate read the combined view through one function; the rate counts every
  responder from the first day with reach (12 Jul). The automatic weekly estimate and `NPS_REACH_ESTIMATE_*` are removed.
- Tooltips for manual and estimated reach show the breakdown by source. `docs/nps-etl.md` §8.5.

### Changed (Critical Number split from sales_targets.xlsx, 2026-11-09)
- Every filter on the Critical Number page now gets its own Daily Critical Number: base × the scope's share of the
  year's revenue target in `Input/sales_targets.xlsx`. This covers company, customer group, branch, salesperson,
  channel, and any combination. Branch, Salesperson and Channel filters used to be ignored. Company × Customer Group is
  one joint share from the targets, no longer the product of two typed percentages. Formula, refresh timing and
  fallback: `docs/critical-number-split.md`.
- The page shows the share under the Daily Critical Number card, e.g. "22.49% of group target · from
  sales_targets.xlsx 2026", with a note when the share falls back to an earlier year.
- Admin > Companies / Customer Groups: the editable "Critical Number %" is replaced by a read-only "Share of FY target
  (from sales_targets.xlsx)". `critical_number_pct` stays in the database, unused. No migration, no ETL change.
- An edited targets file shows at the next Sales Refresh or 02:00 run (about 3 hours) while `ETL_SALES_MODE=shadow`,
  and within about 30 minutes after the switch to incremental.

### Fixed (Credit policy nets unapplied credits, 2026-11-09)
- Credit Policy Escalation, the Customers table "Aging bucket" and the Collections rate's start overdue now apply a
  customer's open credit notes and unreconciled payments to its invoices first (FIFO by due date, per customer +
  company + currency; "All currencies (≈ LYD)" in LYD), so a customer who owes nothing is no longer shown as overdue
  (e.g. 27775: 1,045 "overdue" in RED, Odoo Due 0). One rule: `backend/src/measures/creditAllocation.ts`.
- Chart tooltip: new "Unapplied credits" row; "Total open balance" is now the net balance. Clicking a dot lists the
  customer's invoices AND credits.
- New read-only check `data/etl/scripts/finance/reconcile_net_credits.py` (net balance vs Odoo, and the customers with
  overdue invoices and open credits for finance to reconcile).
- Not yet changed: the Debt Report Overdue / Not yet due cards, overdue bars and their drill-downs (still invoice-only).

### Changed (Product pages UI/UX, 2026-11-04)
- Product pages (BCG Matrix, Stock Velocity, PIM Contribution + Brand page, Product Lifecycle): Athena is left out
  everywhere (ETL `product_pages.excluded_companies` + the API + the company filters), so totals exclude it. Promotion,
  Price and Process pages are unchanged.
- One company per product, always: the cross-company ("BMH") grouping is removed (`dim_sales_product_group` and
  `ProductGroupKey` dropped by migration 0065). No "Majaal + Tika" rows, legends or filters any more.
- Units: every unit-type UoM (`UNIT`, `Unit`, `وحدة`) is one "Unit" and their quantities are added together; other units
  (bag, m, m², kg, "Bag of 20kg/25kg") keep their Odoo name.
- Product names, tooltip titles, legends and breadcrumbs are drawn left-to-right; mixed Arabic/Latin names keep their
  word order. Every product tooltip shows the product's company as a badge.
- Performance Details tables removed from all five pages (code included).
- BCG Matrix: CSV + PDF export per class and for the whole matrix; Company column in Product Detail.
- Stock Velocity: "Fast Movers" / "Slow Movers" labels no longer cut off; new Sales Frequency visual (selling days per
  product, Daily / Weekly / Monthly / Rarer, drill to a sortable product list with CSV / PDF); CSV next to every PDF.
- PIM Contribution: partner brands RAK CERAMICS and Porcelanosa removed, TAU added; brands match the Odoo brand (main
  vendor) case-insensitively and a brand not yet in Odoo shows "Not currently assigned in Odoo". The Top Category and
  Active Categories / Ranges tiles are replaced by one Categories donut (By Value / By Volume, top 8 + Other).
- Brand page redesigned: brand header with KPI tiles, then a sortable, searchable product table (sticky header,
  Company column, CSV + PDF).
- Shared CSV export (`exportRowsAsCsv`: UTF-8 with BOM, raw numbers) used on every product table.

### Changed (Odoo is the only source of products, 2026-11-03)
- PRODUCTS.xlsx and every product-name rule are retired (archived as `data/etl/input_backups/PRODUCTS_retired_2026-11-03.xlsx`).
  Products are identified by the Odoo product id (+ product_tmpl_id, company); names are shown exactly as Odoo stores them.
- Attributes from Odoo: Category = categ_id (full path), Brand = the main vendor (Purchase tab: lowest sequence, then min. quantity), SubBrand = sub_brand_id, Family =
  product_family_id, Size = size_dimensions_id, SKU = default_code, IsActive = active; empty = `Unassigned`. ProductLevel removed.
- Cross-company (BMH) view groups by product_tmpl_id. Discounts flagged by product id (config `discounts.discount_product_ids`).
  BCG exclusion by Odoo category id (`bcg.excluded_category_ids`, empty for now).
- Migration 0064: sheet tables renamed `*_deprecated`; old key / clean-name columns dropped; product marts re-created.
- New: `product_odoo_gaps.csv` on every full refresh + "Products to complete in Odoo" card in the ETL Control Center.

### Changed (Header title "<Department> — <Page>" on every page, 2026-10-31)
- The header and the browser tab show **`<Department> — <Page>`** (e.g. `Promotion — Pipeline Health`,
  `Price — Receivables and Collections`, `Admin — Users`), one level deeper on sub-pages
  (`Promotion — Tachometer › YTD Value Breakdown`, `Process — Kaizen Board › Manage Kaizen Cards`). Department hubs show
  `Promotion Dashboard`; the app hub `7Ps Dashboard Hub`. Browser tab: `<title> | BMH - 7Ps Dashboard`.
- One source of truth: `frontend/src/lib/pageTitle.ts` (`usePageTitle` / `resolvePageTitle`) matches the route against
  `DEPARTMENTS`, `NAV_ITEMS`, `ADMIN_TABS` and the new `SUB_PAGES` (lib/navItems.ts). A route missing from the config
  falls back to its department (dev-only console warning), never an empty title.
- `AppHeader`'s `pageTitle` prop is gone; an optional `subTitle` names a record or metric on deeper pages (Tachometer
  metric, PIM brand, Kaizen card, admin user). All hardcoded `"Promotion Dashboard"` / `"Product Dashboard"` and static
  titles removed (pages, `ComingSoonPage`, `DepartmentHubPage`, `DepartmentPlaceholderPage`, `MarcomPage`, `KaizenShell`,
  `FollowupShell`, `AdminLayout`, legacy `Header`).
- Styling: department and sub-page muted, page bold, one line; the sub-page then the department ellipsize first, the
  heading keeps at least 8rem and the logos shrink before it. Each part is `dir="auto"` (the UI has no Arabic labels yet).

### Added ("Open in Odoo" links on Pipeline Health and the Customers Table, 2026-10-31)
- **Pipeline Health drill-downs:** Opportunity Details (all its Stage / Expected Closure / Probability / funnel variants)
  links the Opportunity Name to `crm.lead`; Quotations and Sales Orders link the Order Number to `sale.order`; Deliveries
  link the Order Number (the sale order's number) to `sale.order` and show a new **Delivery** column (the picking
  reference, WH/OUT/...) linked to `stock.picking`. Every Customer cell links to `res.partner`. Each link opens in a new tab
  in the record's own company (`cids`).
- **Customer Growth -> Details -> Customers Table:** the Customer Name links to `res.partner`; `cids` only when every
  matching sale is in one company. Sort, filter and the PDF / Excel export use the plain name.
- Built by `backend/src/lib/odooLinks.ts` (`ODOO_WEB_BASE_URL`, else `ODOO_URL`; neither set or no id > 0 = plain text,
  never a guessed host). Ids come from columns the warehouse already has: `OpportunityID`, `SalesOrderKey`, `PickingID`,
  `SalesOrderID`, `CustomerKey` (commercial partner), `CompanyKey` (Odoo company id). **No ETL change, no migration.**
- `OdooLink` moved from `components/nps/` to `components/OdooLink.tsx` (shared). The drill-down PDF rows
  (`lib/pdfRows.ts`) export a linked column's text instead of `[object Object]`.

### Added (ETL: 30-minute refresh, Phase B step 1 -- incremental sales from an Odoo mirror, 2026-10-21; `docs/etl-phase-b-sales-incremental.md` §10)
- **Migration 0054:** `raw_odoo_mirror` / `_meta` / `raw_odoo_names` (the Odoo records the sales build reads), `shd_*`
  copies of the 17 sales marts, `etl_shadow_compare` / `etl_shadow_diff`, `fact_sales_lines.SalesLineGroupKey` + `Discount`.
- **`ETL_SALES_MODE` = legacy | shadow | incremental** (`data/etl/.env`; switching = the line + a container recreate).
  New jobs `sales_mirror` (in the 30-minute refresh: Odoo -> mirror by write_date, seconds when nothing changed),
  `sales_build` (second queue `etl-long`: the unchanged legacy transforms on the mirror, changed rows only, to `shd_*` or
  live; seconds when nothing changed) and `sales_shadow_compare` (after the 02:00 refresh: live vs shadow row by row and per
  company x currency x month x salesperson; ETL Control Center card). The 02:00 refresh still rebuilds the live tables from
  Odoo in every mode.
- **Per-module locks** (`<lock>:sales`, `:finance`, ...) and a second BullMQ queue + worker: a long sales build never holds
  up receivables, collections or NPS; the Control Center shows "Sales rebuild in progress -- started <time>".
- **Rows read per Odoo model** are logged for every run (`odoo_rows_read` in the task details).
- **Shared lists:** partner company properties (credit limit, payment term) are read incrementally (changed partners and
  changed `ir.property` records; full read at 02:00 or after a changed company default).

### Changed (ETL: 30-minute refresh, Phase A, 2026-10-20; runbook `docs/etl-refresh-schedule.md`)
- **Server only:** `ETL_SCHEDULER_ENABLED` / `ETL_WORKER_ENABLED` (default false) gate the cron schedules and the queue
  worker; only the production server's `backend/.env` sets them to true. The retired `data/ingestion/scheduler.py` refuses
  to start unless `LEGACY_INGESTION_SCHEDULER_ENABLED=true`.
- **New job `refresh_30m`** every 30 minutes (`ETL_REFRESH_INTERVAL_MINUTES`): shared lists -> receivables + collections
  -> NPS (`ETL_REFRESH_MODULES`), each module isolated (own run row, a failure never stops the next module). Yields to
  the 02:00 full and the sales ticks of the same minute; those queue behind a running refresh instead of being dropped.
  One BullMQ attempt. Sales keeps 08:50 11:50 14:50 17:50 20:50 until Phase B; the 15:00 receivables run is off.
- **core_dims** runs in every job (`ETL_CORE_DIMS_FRESH_MINUTES` default 180 -> 0).
- **Odoo retries:** `IncompleteRead`, `ResponseNotReady`, `RemoteDisconnected` and TLS errors are retried too, with
  exponential backoff (2-60 s + jitter) on a fresh connection; `ETL_ODOO_MAX_RETRIES` default 3 -> 5.
- ETL Control Center shows the 30-minute refresh (next run, scheduler settings, run history label). User manual refresh
  table updated (EN + AR sources; the PDFs need a rebuild).

### Changed (Receivables and Collections: Credit Policy Escalation shows the OVERDUE amount, 2026-10-21)
- **Overdue amount:** each customer's overdue amount is the sum of its open lines whose overdue date (the line's own
  due date, else its invoice's resolved due date, + `OVERDUE_OFFSET_DAYS`) is on or before the snapshot date. Lines
  due that day or later are not counted, and negative lines still lower the amount. In the All-currencies view the
  amount is in LYD; in a single-currency view it is in that currency.
  - The API adds `overdueAmount`, `overdueAmountCompany` and `overdueInvoiceCount` (unpaid invoices with at least one
    overdue open line).
- **Chart:**
  - The dot size and the zone header totals now use the overdue amount; the legend reads "Dot size = overdue amount".
  - The tooltip shows "Overdue amount LYD" (bold) and "Overdue invoices". Below them, a muted "Total open balance LYD"
    line keeps the old total for reference.
  - The foreign-currency view also shows the overdue amount and the total open balance in the invoice currency.
- **Example:** customer 22006 (Majaal, USD invoices), 21 Oct 2026: overdue ≈ LYD 4,880,890 (USD 488,089) of a total
  open balance of LYD 5,226,790 (USD 522,679). 1 of its 3 unpaid invoices is overdue.

### Changed (Process: NPS Score page, round 4, 2026-10-20; docs/nps-etl.md sections 11-12)
- **Year-to-date by default** (1 January → today, Tripoli) for every visual, with a `YTD · 01 Jan – 20 Oct 2026` label
  next to "Data refreshed" (the chosen range when the date filter changes).
- **Top row in the Promotion tachometer layout**, with its own components: NPS tachometer (fixed bands 50 / 90, target
  tick 90 labelled inside the arc, footer Promoters / Passives / Detractors % and Responders) · **Response Rate**
  (responders ÷ (Delivered + Read), company and date only, since `NPS_REACH_START`, target 30 %: On Track ≥ 30, Behind
  Target 25–< 30, Critical < 25, weekly sparkline) · CSAT tachometer (bands 85 / 95, target 95; replaces the CSAT
  card). Shared UI: `KpiCard` / `RadialGauge` take optional fixed `bands`; the Promotion page's ASP card is now the
  shared `CompactKpiCard` (no visual change there).
- **Trend:** Weekly (Sunday–Saturday, the Collections week, labelled by the Sunday) / Monthly / Yearly, from the first
  period with ratings; CSAT line (toggle) with target 95. Daily removed.
- **Follow-up drives the page live:** the Detractors table (Status, Reason, Owner, Time open / Solved in; a row opens
  the case), Detractors by reason ("Not yet classified") and Detractors by status (Solved < 48 h / 48 h–5 d / > 5 d,
  Pending; Cancelled and Historical counted under the charts) read `nps_followup_case` at request time.
- **Odoo links** on the delivery (stock.picking) and order (sale.order) codes, here and on the follow-up case card, from
  `ODOO_URL` with the company (`cids`); migration **0053** stores the matched picking id (`PickingID`).
- `check_nps_totals.py` gains a YTD section (plain SQL vs the API, `--api` + `NPS_CHECK_API_TOKEN`); new opt-in backend
  test `vitest.nps-live.config.ts` (edits a case through the API, checks the NPS endpoints, restores it).

### Added (Process: NPS Detractor Follow-up, 2026-10-19; docs/nps-followup.md)
- **Cases:** one per detractor rating, created by `process_nps` after each nightly load (new detractors appear the next
  morning). New from `NPS_FOLLOWUP_START` (ETL setting, the cut-over), Historical before it. Idempotent (unique
  `response_id`); manual fields are never written by the ETL. A rating that leaves the source or stops being a
  detractor flags the case ("source changed", audit row, `warn:nps_followup_source_changed`).
- **Page** Process › Detractor Follow-up: Board (New → Contacted → In progress → Solved (30 days) → Cancelled; time open
  green < 48 h / yellow 48 h-5 d / red > 5 d) and List (every case, Historical included), global + own filters kept in
  the URL, Excel export, case details with the rating (read-only), the comment (nps_comments), the follow-up form and
  its history. Edits carry a version: a stale save is refused (409).
- **Reasons** (English + Arabic, 8 seeded), managed on the page's Reasons tab; a used reason can't be deleted.
- **Permissions** `nps_followup` (View / Edit / Export) and `nps_followup_reasons` (CRUD), granted to Admin and the
  Excellence Manager, who also gets View on `nps_score` and `nps_comments`. Migration 0052 (+ `down/`).

### Changed (Process: NPS Score CSAT card, 2026-10-19)
- The CSAT vertical bar is replaced by a card next to the NPS tachometer: the value in its band colour, a status line
  ("Yellow · 0.48 pts below target 95" / "Green · on target"), "Satisfied x of y responders", and a full-width
  horizontal bullet bar 0-100 with red / yellow / green zones, the value bar, the target tick with its label always
  inside the card, and axis labels 0 / 85 / 95 / 100. Grey with "n = x" below the minimum responders; "—" with none.
  Bands unchanged (config/npsThresholds.ts).

### Changed (Process: NPS Score refreshes once a night, 2026-10-19)
- `process_nps` runs once a night as a full reload (ratings + WhatsApp messages): the last step of the 02:00
  `full_all`, under the same lock as sales and finance. Its own schedule (`ETL_SCHEDULE_PROCESS_NPS_CRON`, now
  `0 2 * * *`) is registered only when the full schedule is off, so it never runs twice. The Control Center shows which
  applies; the "NPS Score" run-now button stays.
- The page shows "Data refreshed: <last successful process_nps run, Tripoli time>".

### Added (Process: NPS Score WhatsApp reach goes live, 2026-10-19; runbook docs/nps-etl.md section 8)
- **Source profiled** (`profile_nps_source.py --reach-only`): `whatsapp_outbound_messages`, `create_date` in UTC,
  `updated_at` moves with the state, only failed messages before 2026-10-03.
- **Error groups agreed:** "Meta held back (131049/130472)", new "Customer opted out of marketing (131050)",
  `whatsapp_recoverable` / "retry" → Meta temporary, "Phone number missing or invalid" (fixable: add the number on the
  Odoo contact); 131047 stays in Other. Every real failure value is a test case. Migration 0051 (+ `down/`).
- **Messages that leave the source are never hidden:** raw `_deleted_at`, fact `deleted_in_source_at`, still counted;
  `warn:nps_reach_rows_disappeared` with the count.
- **Checks:** duplicate source id and more than 5 messages without a state FAIL; error in Other, no new message for
  3 days, other state and unknown company WARN; every result also in the `load_nps` details of `etl_task_log`.
- **Load mode:** the table is read in full every run (decided); when to switch to incremental is in the runbook.
- **Settings** (configuration only): `NPS_REACH_START=2026-10-03` and the test number in `NPS_REACH_EXCLUDED_NUMBERS`
  in every environment; added to the deploy `etl.env.example` files.
- **Page:** each reach box shows its share of Total Reach and a tooltip that reach uses the message date; "Reach data
  from 03 Oct 2026" (from the stored `reach_start`); Errors by reason shows # and %.
- **Reconciliation:** `check_nps_totals.py` adds fact = raw after filters and the weekly e-mail's LAST 7 DAYS
  delivered / read / sent / error per company; the backend read-only DB test checks the reach API per company and date.

### Added (Process: NPS Score data, step 1 -- ETL only, 2026-10-18; runbook docs/nps-etl.md)
- **Source:** the NPS developer's MySQL (`NPS_DB_NAME`, default `xtremech_nps_dashboard`), read only by the ETL through an
  SSH tunnel. The new generic source is `etl_platform/sources/mysql_ssh.py` (paramiko 3.5.1). It pins the host key,
  runs READ ONLY sessions with SELECT-only helpers, and retries network errors only. Its settings are `NPS_*` in
  `data/etl/.env`, and missing ones fail the job naming the variables.
- **ETL job `process_nps`** (after `core_dims`):
  - Raw `raw_nps_*` → `fact_process_nps_response` (one row per delivery rating) and `fact_process_nps_comment`
    (masked free text).
  - Every run reads the whole source, because the source is reloaded as a whole.
  - It is the last, optional step of `full_all`, so a failure never affects sales or finance. It also runs alone
    every 3 h (`ETL_SCHEDULE_PROCESS_NPS_CRON`) and from the ETL Control Center ("NPS Score").
  - `NPS_ENABLED=false` switches it off (recorded as skipped; new `JobSpec.disabled_reason`).
- **Measure:** the developer's 3-level answer (Exceeded / Met / Below expectations, exact Arabic text rule in
  `departments/process/nps.py`); NPS-style (3-level) = %Exceeded − %Below, from counts.
- **Company:** the matched sale order's, else the delivery's, else the source company name. The source `company_id`
  (a WhatsApp account) is never used. Dates are converted UTC → Africa/Tripoli.
- **Quality:** orphans, duplicate responses and levels outside 1..3 fail the run. An unmatched company or order,
  source rows that are not a rating, and no rating for 3 days warn.
- **Warehouse:** migration 0046 (+ down): raw, `dim_process_nps_level`, both facts, and the views
  `v_process_nps_response / _comment / _summary / _trend / _low_rating`.
- **Reconciliation:** `scripts/process/check_nps_totals.py` checks source vs warehouse and reproduces the weekly e-mail's
  counts per company and level.
- **Not yet:** the API, permissions and page (step 2).

### Changed (Receivables and Collections: Credit Policy Escalation counts days OVERDUE, 2026-10-20)
- **Counting start:** customers are now placed by days overdue, counted from the overdue date (= due date + 1 day, the
  first day the invoice is late), instead of days past the due date. Day 0 = the first day overdue. An invoice due
  exactly on the snapshot date is "Not yet due" and is no longer drawn as day 0 / GREEN. The due-date resolution
  (instalment → invoice → payment term → invoice date) is unchanged, and so are the zone boundaries.
  - The offset is one constant, `OVERDUE_OFFSET_DAYS` in `backend/src/config/creditPolicy.ts`.
  - The API field `daysPastDue` is renamed `daysOverdue`, and `oldestOverdueDate` is added next to `oldestDueDate`.
  - The Customers table's "Aging bucket" uses the same placement, so the table and the chart still agree.
- **Chart text:** the subtitle, the axis ("Overdue date (Day 0)"), the legend and the dot details ("Due date",
  "Overdue date", "Days overdue") follow the new definition.
- **Effect on 20 Oct 2026 (All currencies):** GREEN 82 → 78, YELLOW 25 → 21, RED 16 → 17, BLOCK 174 → 172; 9 customers
  due that day left the chart (Not yet due).

### Changed (Receivables and Collections: "Credit Policy Escalation" replaces the Aging Map, 2026-10-15)
- **Placement:** each customer is placed by days past due of its unpaid invoice with the EARLIEST due date (as of the
  snapshot date), in the credit policy zones. Payment-term multiples (1x / 2x / 3x term, > 4.5x) are gone.
  - The zones are GREEN 0-15 (Sales Rep), YELLOW 16-30 (Sales Manager), RED 31-44 (Sales Director), CEO 45-60,
    CRITICAL 61-65 (Final Warning + Stop Supply) and LEGAL > 65 (CFO + GCEO).
  - They are defined once, in `backend/src/config/creditPolicy.ts`, and validated at load (no gaps or overlaps).
  - The due date is the unpaid instalment's own due date (Odoo `date_maturity`), else the invoice's `invoice_date_due`,
    else invoice date + term days.
- **Not yet due:** customers whose earliest due date is after the snapshot date are never day 0 / GREEN. They appear in
  a grey strip left of "Due Date (Day 0)" with a count and an amount, so the chart adds up to Total debt.
- **Layout:**
  - One dot per customer, sized by total outstanding (sqrt scale), linear by days inside each zone, without overlaps.
  - LEGAL packs its dots and shows the days inside the large ones.
  - A dashed ring marks a customer entering the next zone within 7 days.
  - Each zone header shows its range, owner, action and live "N customers · amount" in the page's currency.
- **Interaction:** hovering a dot shows its details (kept inside the viewport). Clicking opens the customer's open
  invoices through a new `customer_open` drill-down, which reconciles to the dot.
- **Payment term filter:** relabelled "Payment term (Filter)". It only chooses which customers are shown.
- **Customers table:** the "Aging bucket" column is the same zone, computed by the same backend code
  (`creditZone` on every row): zone + range, "Not yet due", or "—". It is sortable by age and filterable.
- **Removed:** the term-multiple Aging Map, its layout code and tests, the old zone tokens, and the table's previous
  oldest-overdue bucket. The `cfg_finance_aging_zone` / `cfg_finance_aging_setting` tables (migration 0037) are no
  longer read; they are not dropped. No migration.

### Changed (Roles: data scope rules with "is" / "is not" and several values, 2026-10-15)
- **Rule shape:** a data scope rule is now `[Dimension] [is | is not] [values]`, one rule per dimension.
  - "is" (`in`): users see ONLY the selected values.
  - "is not" (`not_in`): users see everything EXCEPT them.
  - Rules on different dimensions combine with AND, and a live summary says it in words
    (e.g. "Users with this role see: Company is not X · Branch is A or B").
- **Value picker:** searchable, with checkboxes, Select all / Clear, and chips ("+N more" after three).
  It offers every value, Unknown / Unassigned included. A rule needs at least one value.
- **Enforcement:** "is not" is resolved on the server on every request, against the dimension's current values.
  - A company added later is visible without editing the role, and Unassigned stays visible unless it is excluded.
  - Excluding everything shows nothing; it never falls back to "no restriction".
  - It is applied at the one scope choke point, so it reaches every report, chart, drill-down, filter list and the data
    behind exports. Asking for an excluded value is a 403.
- **API:** `PUT/DELETE /admin/roles/:id/data-scope/:dimension` with `{ operator, values }`, validated server-side
  (dimension, operator, at least one value, every value must exist). The old add/remove-by-row endpoints are gone.
  The picker loads its options from `GET /admin/roles/dimension-values/:dimension` (all data, never the admin's own
  scope) through `useDimensionValues`. It shows loading, a visible error with Retry, "No values available" and
  "No matches" (only for a non-empty search), and its search ignores case and Arabic letter variants.
- **Migration 0044:** `role_data_scope.operator`. Existing rules become "is", and several rows on one dimension merge
  into one rule. Behaviour is unchanged.

### Changed (Receivables and Collections: page-wide currency filter, 2026-10-15)
- The "Charts currency" toggle is gone. Default view = **All currencies (≈ LYD)**: Aging Map, every chart, both trends,
  drill-downs and the customer table add every currency up in LYD, using Odoo's own Amount Due at the rate booked on
  each invoice's date. That is the same basis as the header total, which keeps showing all currencies.
- Clicking a currency row of cards (a toggle button, `aria-pressed`) filters the whole page to that currency, in its own
  units. Click it again to go back to all currencies. The filter is kept in the URL as `?currency=USD`. The rows show a
  selected / dimmed / hover state, and a "Showing: …" line with a Clear link sits above the charts.
- Customer table: follows the page filter (its Currency dropdown was removed; the column stays). Exports name the
  currency. New **Aging bucket** column: the bucket of the oldest overdue invoice (Not due / — for credits only),
  shown as a coloured badge, sortable by real age and filterable.
- API: `overview.all`, `trend.all`, customer rows `lyd` + `oldestOverdueDays` / `oldestOverdueBucketKey`; drill-down
  without `currency` = every currency, with LYD totals; `aging` and `collections-*` accept `allCurrencies=true`. No migration.

### Fixed (live: legacy tables read because of table-name case, 2026-10-13)
- **DEPLOY NOTE: must be deployed together with `deploy/live-remap/02_remap.sql` — see `deploy/live-remap/README.md`.**
- Live MySQL runs with `lower_case_table_names=0`, so `Dim_Company` and `dim_company` are two tables there. Migration 0029
  renamed the legacy tables by their lowercase name only, so on live they stayed, and the backend (capitalised names)
  kept reading the stale legacy `Dim_Company`, `Dim_Customer`, `Dim_Date`, `Dim_Salesperson`, `Dim_Segment`. Symptom: the
  Company "ETL Relation" dropdown on live listed only 1 Majaal, 2 Tika (no Athena).
- Every backend query now uses the lowercase core tables (18 files). The ETL Relation dropdown no longer offers `-1 Unknown`.
- New guard test `backend/src/db/__tests__/tableNameCase.test.ts` (runs in CI): fails on any capitalised table name in backend SQL.
- `deploy/live-remap/`: read-only checks, backup, a by-name remap of stored legacy keys (Tika 2 → 3, segment Unknown 5 → -1)
  with audit/rollback, and post-deploy verification, for DevOps to run by hand. No migration; legacy tables untouched.

### Changed (UX enhancements, 2026-09)
- Bottom page navigator scrolls horizontally (wheel/drag/touch, edge arrows + fades, active tab scrolled into view, RTL-aware).
- Back button moved into the header; header Refresh and filter-bar Reset Filters removed.
- Filter Bar is now fully cross-filtered: new `GET /filters/options` (all seven filters, any direction, multi-select, auto-deselect of invalid values); Branch and Customer enabled. Customer filter (`customerKeys`) applies to sales-line KPIs and is offered on Invoices Engine / Customer Growth only.
- ETL: enqueue is race-safe (cross-process lock); a failed attempt that BullMQ will retry keeps the lock; scheduled ticks skip while a run is active; `POST /admin/etl/retry`; `/admin/etl/status` returns `lastRun`; optional `ETL_SCHEDULE_TIMEZONE`; dashboards and filter options reload after an ETL run finishes.

### Fixed (ETL input files, 2026-09)
- ETL failed at step one in Docker: `data/etl/.env` pointed `INPUT_DIR` at a Windows path that cannot exist in the Linux `etl-api` container. Input/output directories are now `ETL_INPUT_DIR`/`ETL_OUTPUT_DIR` (legacy names still read), resolved with `pathlib` against `data/etl/`, default `data/etl/input`. `docker-compose.yml` mounts `ETL_INPUT_HOST_DIR` read-only at `/etl/input`; a `C:/...` value on Linux now fails fast with the fix.
- Input validation runs first and explains itself (resolved path, per-file status, case-insensitive near matches, directory listing, corrupt/unreadable `.xlsx`, likely cause). `ProductNameMapper` no longer reports "ready" with 0 mappings for a missing/unreadable `PRODUCTS.xlsx`; it raises.
- `GET /etl/preflight` (ETL API) and `GET /admin/etl/preflight`; the ETL panel shows the check, disables Run when inputs are bad, and a failed run shows the real error plus its last log lines. Pipeline log timestamps carry their UTC offset (Libya time); the log panel no longer adds a second, unlabelled clock.
- `.dockerignore` excludes ETL input/output data from the image build context.

### Removed
- Export Overview Report (`/reports/overview`, report* services, `puppeteer-core`, Chromium in the backend image).

### Added
- ETL Flask API (`data/etl/api/`) — wraps the real pipeline (`data/etl/src/sales_pipeline`) as an
  HTTP service, so the ETL can run in its own container/process without the API/worker needing
  Python installed directly.
- `docker/nginx.conf` — VPS reverse proxy config with subdomain-based routing (frontend on the main
  domain, backend on a dedicated `api.` subdomain) and TLS via Let's Encrypt.
- `data/etl/Dockerfile.api`, `docs/vps-deployment.md`, `scripts/health-check.sh`.
- `CONTRIBUTING.md`, `TROUBLESHOOTING.md`, this changelog.

### Changed
- `backend/src/etl/services/pythonRunner.ts` rewritten: calls the ETL Flask API over HTTP and polls
  it to completion, instead of spawning `python -m sales_pipeline.main` as a direct subprocess.
  Same external contract (`PipelineRunOptions`/`PipelineRunResult`) — nothing above it
  (`runPipelineJob.ts`, the BullMQ worker, `admin/etlControl.ts`, the frontend ETL Runs page)
  changed.
- `backend/Dockerfile.etl-worker` simplified — no longer installs Python/venv, since it no longer
  spawns the pipeline itself.
- `docker-compose.yml` updated: new `etl-api` service, explicit `REDIS_HOST`/`ETL_API_URL`
  overrides so local-dev `.env` defaults don't silently break under Docker, and a build-arg fix so
  `NEXT_PUBLIC_API_BASE_URL` is actually inlined into the frontend bundle at build time.
- Fixed a pre-existing bug where `data/ingestion/input_sheets/settings_factory.py` imported
  `config.settings` when the module was actually at `config_src.settings` (and the vendored
  pipeline package itself had the same issue internally) — `orchestrator.py` couldn't be imported
  at all before this fix.
- Repo cleanup: archived ~17 internal planning/prompt documents that had accumulated at the repo
  root (and one stale pre-MySQL-migration status report) into `docs/archive/`, alongside the
  ~25 already there from the prior release-audit pass.

## Recorded in git history

### `8fc0573` — Revenue - Critical Number
Critical Number, Revenue Trend, Invoices Engine, and Customer Growth dashboard pages implemented
and wired to their backend routes (frontend + `backend/src/routes/`, `backend/src/measures/`).

### `404b543` — Apply final release-audit fixes
Untracked a build artifact, removed a dead env template, documented the DB migration and ETL venv
setup as part of preparing the repo for its initial public state.

### `ee5623a` — Initial commit
07PREPORT sales dashboard, ETL pipeline, and docs — Phase 1 foundation: Tachometer dashboard,
MySQL warehouse (star schema), JWT auth with role/company/salesperson scoping, the vendored Python
ETL pipeline, and BullMQ-based scheduling.

## 2026-10-31 — Visual explanations and interactions

- Add shared question-mark definition/formula popovers and interaction lists, supporting hover, focus, tap, Escape and outside click. Exclude icons from image/PDF exports.
- Centralize visual content in frontend/src/lib/visualHelp.ts; migrate the old explanation prop and remove its temporary alias after testing compatibility.
- Add an Admin-only Daily Critical Number setting (LYD), applied before existing company/group allocations. Apply migration 0061_daily_critical_number.sql before saving the setting; existing installations retain 560,000 until migrated.
- Automated verification includes shared UI popovers and registry references. Browser review remains pending: Computer Use refused the existing Chrome window because its current URL could not be determined confidently.

## 2026-10-31 — Blocked Customer Status slicer

- Include Blocked before Other; use Non Active consistently in the card, slicer and Performance Details.
- Status tiles open Details with that status selected; selecting the same tile again resets All.
- Filter the rows before passing them to DataGrid, whose CSV/PDF exports use its filtered/sorted row model. No backend status query parameter is needed: the overview already returns classified rows.
- Add regression coverage for options, exact Blocked matching, 32-row fixture and resetting All. Live-data count and manual export review remain pending the browser access restriction recorded above.

## 2026-10-31 — Reduce visual-help clutter

- Show interaction hints only for actions that open details or change the displayed data/view. Hover, export, sorting, search and expand controls alone no longer produce an “i”.
- Move Opportunity Activities help to its clickable title; remove repeated icons from count tiles, MARCOM subcards, invoice period totals, quick insights and ordinary table toolbars.
- Keep definitions short on value/count visuals. Limit formula blocks to rates and scores, and remove generic explanation icons from Performance Details tables.
- Verified with 471 frontend/shared UI tests and frontend type checking.

## 2026-10-31 — Keep clear visuals free of explanation icons

- Show question marks only for rate/score equations; suppress them for clear value/count charts, Invoice Engine cards, customer shares, Kaizen and NPS trend/count charts.
- Remove both hint icons from Working Days, Official Holidays, Forced Closures and Weekly Rest Days.
- Put an interaction hint immediately beside Missing Value/Days titles, describing their detailed chart/table view.
- Add 41 presentation regression cases; all 512 frontend/shared UI tests pass.

## 2026-10-31 — Saturday business weeks and MARCOM page repair

- Align NPS weekly trends/response-rate sparklines, Collections aggregation/drill-downs, Receivables weekly closing balances and MARCOM timeline ticks to Saturday–Friday. Critical Number already used Saturday–Friday.
- Support the revised local MARCOM database schema as well as the original schema. Derive total spend from campaign active days plus other expense lines; retain the original company revenue inputs without substituting brand revenue. Keep prorations exact until output.
- Verified all four MARCOM data handlers against the local database and authenticated endpoints for Spending, Media Campaigns, Digital and Trade. Check live NPS/Collections weekly keys are Saturdays.
- Rebuild both applications and replace the stale port-13100 frontend with the current main build; ports 3000 and 13100 now serve the same build. No push.
- Validation: 756 backend tests passed (166 skipped), 512 frontend/shared UI tests passed, frontend type check and frontend/backend builds passed.

## 2026-10-31 — Remove company-revenue overlay

- Remove the Overlay company revenue control and chart series from MARCOM Spending, together with its optional company-revenue column in the chart's table view.
- Verify the remaining spend, revenue, budget and spend-percentage presentation with 107 MARCOM rendering tests.
