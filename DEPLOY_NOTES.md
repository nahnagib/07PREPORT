# Deploy notes: People leader view + Product Development cancellation reasons (2026-12-06)

1. Back up the database. Apply **0085_pdt_cancellation_reasons.sql** (additive, idempotent; undo:
   `data/warehouse/down/0085_pdt_cancellation_reasons_down.sql`) **after 0084**. It renames the status Canceled ->
   Cancelled in place, adds the `cancel_reason` list (8 seeded reasons, "Other" built in) and
   `pdt_product.cancel_reason_id` / `cancel_note`; existing cancelled products get a matched reason or "Other" + their old
   free-text reason as the note (its SELECTs print the counts; local copy: 0 cancelled products, so 0 / 0).
2. Rebuild and restart **backend** and **frontend**. No ETL change, no new input file.
- People / Salesforce Performance: the Salesperson filter lists a Team Leader / Manager / Director once (their scope;
  the "Name (Personal)" entry, the Everyone / Director chips, the breadcrumb and the Personal toggle are gone). A picked
  leader is the first row and counts as one of the people. New: Team and Customer group columns, Status (Active /
  Inactive = left this year, from dim_salesperson Left / LeftMonth) with an Inactive tag and the "incl. N inactive" line.
- Product Development: Cancelled needs a reason; "Cancelled by reason" replaces the launch roadmap; the heatmap is now
  the "Launch calendar" (coloured toggles + legend), right under "Where we stand".

---

# Deploy notes: Product Development fixes (2026-12-01, "Development - FIX")

1. Back up the database. Apply **0084_pdt_status_start_date.sql** (additive, idempotent; undo:
   `data/warehouse/down/0084_pdt_status_start_date_down.sql`). Its last SELECT lists the products per old Health value;
   Health = Blocked becomes a manual Blocked (local copy: 13 On Track renamed, 0 Blocked, 42 not set).
2. Rebuild and restart **backend** and **frontend**. No ETL change.
- Health is now Status: On Track / At Risk automatic (start date, target launch, stage: each stage an equal share of the
  time; N = the active stages), Blocked / Canceled by hand (Admin / entry Edit), "Reset to automatic". Start Date added
  (empty for existing products: Status "Not set" until it is filled). Computed on every read, no job.
- Excel import: Status (or the old Health column), Start date optional; Project type ignored; "Launch ready" reads as
  "Pre launch activities". Brands are checked against the Brands list (seeded from the brands in use).
- Gate overview page and GET /product-development/overview removed. Launches by year replaced by the launch heatmap.

---

# Deploy notes: People roll-up rows + Salesperson filter scope (2026-12-01, "Sales people  - FIX")

No migration (needs 0083, already listed). Rebuild and restart **backend** and **frontend**.
- People (Salesforce Performance): every Director / Manager / Team Leader is ONE main row = their whole scope (every team
  they hold a role on, each team once, point in time), with a "Personal" row under it when they have their own
  Salesperson target. Personal rows are never in a count, card, chart, ranking or total. Directors now use the same
  scope (Salesperson rows of their teams) instead of the channel total + hand-entered Director rows.
- Salesperson filter (every page with the shared filter bar): a role holder has two entries, "Name · Manager"
  (scope, `scopeKeys=`) and "Name (Personal)" (own figures, `salespersonKeys=`). Point in time on sales lines and
  targets; other facts (CRM, NPS) use team membership in any month. Not offered to callers limited to some salespeople.
- Admin target overrides (salesperson_admin_profile.target_override_amount) apply to the scope rows exactly as the
  Tachometer applies them, so a role holder's row = their scope pick in the filter.
Check after deploy: People table, Ibrahim Garguom (34) main row = the Tachometer with "Ibrahim Garguom · Manager" picked.

---

# Deploy notes: one file for teams and targets -- Sales_Target_Structure.xlsx (2026-11-30)

No migration. Rebuild and restart **etl-api / etl-worker** (new `core/sales_structure.py`, `config/input_check.py`).
Order: deploy the code FIRST, then upload the new `Sales_Target_Structure.xlsx` (Admin -> Input Files). The old
code would read the new file's People.TeamKey / Status as blank formula cells; the new code reads a value-only copy.

1. Deploy the ETL code (main, commits 51811d1..).
2. Upload `Input/Sales_Target_Structure.xlsx` (it now holds Assignments + Targets; the upload is refused on any ERROR
   check). `sales_targets.xlsx` is no longer read while the structure file has a Targets sheet; uploading the
   generated copy is optional (it stays the fallback).
3. Run **Full Refresh**. Expect: fact_sales_targets 645 rows, 2025 = 119,535,275.00, 2026 Salesperson =
   169,164,532.94; the only value change is the generated Director check row 2026-12 B2C (4,696,756.64 = the exact
   sum of its people, was typed 4,696,756.70; Director rows never enter a total).
4. Roll back: upload the previous `Sales_Target_Structure.xlsx` + `sales_targets.xlsx` (Input/_backup, 2026-11-30
   12:59) -- without an Assignments sheet the ETL reads both files as before.

Editing from now on: README sheet / docs/sales-targets-hierarchy-model.md section 8 (4 how-tos).

Local proof (127.0.0.1 powerBI_Data, 2026-11-30): `sales_full` on the previous two files, then on the new one file
(same code, same Odoo): fact_sales_targets, dim_salesperson, dim_sales_team, dim_sales_team_period, fact_org_month,
fact_sales_scope_targets, fact_salesperson_team_month and both Odoo maps identical row for row, except that one
Director check row. ETL tests: 725 passed (+ the new ones); the only failure is the Windows-only case test in
test_input_check.py (it existed before).

---

# Deploy notes: sales target period collision (2026-11-26)

Rebuild and restart **etl-api / etl-worker** with the updated ETL source, then run **Full Refresh**.
No database migration or target workbook replacement is required. In shadow mode, confirm that both
`sales_full` and `sales_build` succeed; the comparison step succeeding alone does not establish refresh success.

The November 26 failure was `LoadError: fact_sales_targets: duplicate key`, not the pandas FutureWarning
shown in the run summary. The local input reproduces the exact keys in the server screenshot: the 2025
targets for salesperson 3 / MJ-EST-BB / company 1 carry copied 2026 YearMonth values and December 2026
TargetDate values, colliding with the actual 2026 targets. Other historical rows also have stale period fields.

The loader now derives YearMonth and the first-of-month TargetDate from Year/Month. The conformance and
target-only reload paths use the same normalization so alignment checks and DateKey generation agree.
Corrections are logged. Genuine duplicate targets remain errors; no target rows are dropped or summed.
The original workbook is unchanged by this fix.

Local input verification: all 645 usable rows retained; duplicate keys fall from 12 to zero; 24 rows have
corrected period fields; total revenue remains 457,864,340.94. Regression tests cover loader/conformance/
reload consistency, date keys, missing period fields, invalid rows, and rejection of genuine duplicates.
The remote server has not been redeployed or rerun from this workspace.

---

# Deploy notes: PDP design fixes + Product Lifecycle on the Date filter (2026-11-24, round 2)

No migration (0082 from the first round is still needed). Rebuild **backend** and **frontend**; no ETL change.

1. **Product Lifecycle**: Growing / Mature / Declining are computed by the backend (`measures/productLifecycle.ts`) on the
   Date filter's period vs the prior period of the same length (default Last 12 Months vs the 12 months before), on units,
   ±`growth_threshold_pct` (20%). New (180 d) and Discontinued (365 d) keep their fixed rules from the ETL run's date.
   The ETL's own `LifecycleSegment` column and `trend_window_days` are no longer read by the page.
2. **Product Development Plan**: Where we stand table, Launch roadmap (90 days) and Blockers & decisions are back in their
   previous design; the stage pipeline is a row of chevrons. "In pipeline" = every product not launched yet.

---

# Deploy notes: Product Development Plan dashboard redesign + Brand (2026-11-24)

**Migration 0082** (`data/warehouse/migrations/0082_pdt_brand.sql`, idempotent; down: `data/warehouse/down/0082_pdt_brand_down.sql`):
`pdt_product.brand VARCHAR(100) NOT NULL DEFAULT 'Unassigned'`. Apply it **before** the new backend starts (the tracker
SELECT reads `p.brand`). Then rebuild **backend** and **frontend**. No ETL image change (the Excel import is in the backend).

1. **Input/product_development/Product_Development_Input.xlsx** has a new last column **Products!U "Brand"** (yellow input
   cells, dropdown from the new **Lists!J "Brand"**, a line in Read me). Nothing was inserted, so Days to launch, Flag and the
   Where we stand formulas are unchanged (checked in Excel: identical values, no formula errors). Fill Lists › Brand with the
   real brands, then the Brand cells, and import the file again (Data entry & follow-up › Excel import).
2. The import reads every Products column by its header name. **Brand is optional**: a blank cell, or an older file without
   the column, gives "Unassigned" (an older file therefore resets every brand to Unassigned). The round-trip export writes
   Brand back as the last column and the brands in Lists › Brand.
3. **KPI definitions changed** (dashboard and its Excel export): Active = not launched with a target launch from today to
   today + 12 months; Planned (new) = every other not-launched product (no date / > 12 months / date passed); Total = In
   market + Active + Planned. On track / Need attention / Health not set are on the not-launched products. The launch roadmap
   shows exactly the "Launches in next 90 days" products (setting "Upcoming launches window"; the roadmap-months setting is
   no longer used). The Excel file's own "Where we stand" sheet still uses its old "Active in pipeline" formula.

---

# Deploy notes: every ETL input file replaceable from Admin -> Input Files (2026-11-22)

No migration, no new compose change (`/etl/input_admin` came with the 2026-11-15 ETL fixes below; apply those first if prod
does not have it yet). Rebuild **etl-api**, **backend** and
**frontend**.

1. `sales_targets.xlsx`, `SalesTeam.xlsx`, `OffDays.xlsx`, `BlockedCustomers.xlsx` and `ProductExclusions.xlsx` all have
   **Upload / Replace** (and **Check file**, which validates and saves nothing). Same path as ProductExclusions.xlsx: the
   file's expected columns are checked and its own ETL loader parses it, the version the ETL reads now is copied to
   `/etl/input_backups/<name>.<UTC timestamp>.xlsx`, the new one is saved as `/etl/input_admin/<name>`. 5 MB, admin only.
2. Every ETL reader takes `/etl/input_admin/<name>` first, else `/etl/input/<name>` (`config.input_check.effective_input_path`:
   `config/settings.py`, `etl_platform/sources/excel.py`, `departments/sales/jobs.py` conform_sales, `scripts/sales/reload_targets.py`).
   The Full refresh (`full_all`: core_dims + sales_full) reads all five. `/etl/input` is never written.
3. `ETL_INPUT_ADMIN_FILES` (comma-separated) still overrides the list, e.g. `ProductExclusions.xlsx` restores the old behaviour.
4. **Roll back a bad upload**: put the wanted version back as `/etl/input_admin/<name>`, e.g.
   `docker compose exec etl-api sh -c 'ls /etl/input_backups/OffDays.*; cp /etl/input_backups/OffDays.<stamp>.xlsx /etl/input_admin/OffDays.xlsx'`,
   or upload that backup again from the page (it is validated and the bad one is backed up in turn). To go back to the
   server file, delete `/etl/input_admin/<name>`. Either way the next Full refresh reads it.
5. Test stack only: `docker-compose.test-stack.yml` now mounts `test_etl_input_admin:/etl/input_admin`.

---

# Deploy notes: B2B / B2C Directors in sales_targets.xlsx (2026-11-17)

No migration. Rebuild **backend**, **frontend** and **etl-api / etl-worker**; then reload the targets.

1. **Input/sales_targets.xlsx** now has 24 rows `TargetLevel = Director` (2026): Mustapha Shaddad (SalespersonKey 54, B2B)
   and Mohamed Eljhawi (42, B2C), each month = the sum of that segment's Salesperson rows (B2B 106,506,923 / B2C 62,657,610
   a year). Put the new sheet in the server's input folder.
2. **Reload the targets** (no Odoo, no sales rebuild): from `data/etl`, `python scripts/sales/reload_targets.py --dry-run`
   (must say "24 new, 0 removed, 604 existing" and no differences), then without `--dry-run`. If it reports that existing
   rows would change, run the normal full sales refresh instead. The next full ETL run loads the same rows anyway.
3. **Every target total sums TargetLevel = Salesperson only** (company, segment, team, Team pulse, Critical Number share,
   admin salesperson list): the company target does not grow by the director rows.
4. **Salesforce Performance**: the directors come from the Director rows (no longer from the B2B_DIRECTOR / B2C_DIRECTOR
   app users) under their own SalespersonKey; actual = the channel's sales, target = their own rows (a company / channel /
   branch filter uses that slice of the Salesperson targets). They are in the Salesperson filter, also under a Customer
   Group filter. Before the reload, prod shows "B2B Director / B2C Director: not assigned".
5. **Admin data to review on prod**: salesperson target overrides (Admin > Salespersons) still replace sheet targets in
   every total; key 42 locally has a segment override B2B / Tika / TK-WST-BB that moves his own B2C invoices to B2B.

---

# Deploy notes: page edits round 6, SKU Trend data, directors as plain sales people (2026-11-16, evening)

One migration (0079), one optional one-time backfill, rebuild **etl-api / etl-worker**, **backend** and **frontend**.

1. **Migration 0079** `data/warehouse/migrations/0079_product_stock_period_end.sql`: table `product_stock_period_end` (on hand
   per product at each period end, for SKU Trend). Down: `data/warehouse/down/0079_product_stock_period_end_down.sql`.
   Apply it before the next ETL run. If it is missing, the ETL's new period-end snapshot step logs a warning and the sales
   load still succeeds (the step never fails the load).
2. **One-time backfill (optional, read-only on Odoo)**: from `data/etl`, `python scripts/backfill_stock_period_end.py --dry-run`
   (counts, timing, validation; writes nothing), then without `--dry-run`. Locally: 28 period ends, 80,323 rows, ~170 s,
   96.8% match. The SKU Trend section is still hidden on the BCG Matrix page ("postponed"), so this can wait.
3. **No other data change.** Page edits: BCG status cards show on-hand qty and value, class ASP; PIM brand ASP; Lifecycle Pareto
   SKUs in the tooltip; Stock Velocity DOH thresholds in the "?"; Receivables "Debt to YTD Sales %" inline.
4. **Salesforce Performance: a director is a sales person like any other.** Same row, tiers, ranking, search, selection and
   donut (the director's rows = the channel's); no "Director · B2B" label; tier LYD sums include the director. Company
   figures (Total sales people, Team pulse) are still the Tachometer YTD Value card. An unassigned seat stays off the page.

---

# Deploy notes: ETL fixes -- ProductExclusions.xlsx from the admin side, sales_build mirror repair (2026-11-15, evening)

No migration. One compose change; rebuild and restart **etl-api** (and the frontend / backend images for the UI text).

1. **New writable folder for admin uploads** (`docker-compose.yml`, service `etl-api`): `ETL_INPUT_UPLOAD_DIR=/etl/input_admin`,
   mounted from the named volume `etl_input_admin` (or a host folder: set `ETL_INPUT_UPLOAD_HOST_DIR` in the project `.env`).
   `/etl/input` stays read-only. `ProductExclusions.xlsx` uploaded in **ETL Control Center → Input Files → Upload / Replace**
   is validated, the current copy is backed up to `/etl/input_backups`, and the new one is saved in `/etl/input_admin`;
   every run reads that copy before `/etl/input/ProductExclusions.xlsx`. The other four files are unchanged (checked only).
   `ETL_INPUT_ADMIN_FILES` (comma-separated) can widen the list. To go back to the server copy, delete
   `/etl/input_admin/ProductExclusions.xlsx`.
   If the stack is started with an older compose file the variable is missing and the behaviour is exactly as before.
2. **sales_build "field(s) [...] are not mirrored"**: the mirror now checks, once, that every stored record holds every field
   the readers ask for and re-reads the dataset in full when not. Nothing to do: the first 30-minute refresh after deploy
   re-reads `product.product` for each company (a few seconds, ~4k rows per company, logged as
   `Mirror mirror:product.product@N: stored records lack field(s) ... re-reading every record`), then the next
   **Sales build** succeeds. To fix it at once, run the 30-minute refresh manually, then Sales build.
3. The openpyxl "Data Validation extension is not supported" warning is silenced in the ETL runner (it was shown as the
   failed run's error).

---

# Deploy notes: Product status buckets, ProductExclusions.xlsx 2026-11-15, BCG status table, Product Development Plan (2026-11-15)

Release pushed to `main` on 2026-11-15 (fast-forward from `b1dd1f1`). Run the steps in this order, in one window.

## 1. Migrations (in order; each has a down file in `data/warehouse/down/`)
0070–0072 were already on `main` before this release; run them first if production has not yet. 0073–0078 are new.

| # | File | What it does | Down |
|---|---|---|---|
| 0070 | `0070_on_hand_stock_layers.sql` | On Hand qty/value and stock-layer aging columns on the Product dashboard table | `0070_on_hand_stock_layers_down.sql` |
| 0071 | `0071_process_nps_reach_manual.sql` | `process_nps_reach_manual` (approved manual NPS reach, 12 Jul – 02 Oct) + view column `source` | `0071_process_nps_reach_manual_down.sql` |
| 0072 | `0072_nps_followup_remove_rejected.sql` | NPS follow-up: Rejected replaced by Unresolved (old stage kept in case history; requires 0066 + 0069) | `0072_nps_followup_remove_rejected_down.sql` |
| 0073 | `0073_product_sku_status.sql` | `ProductStatus` + `OnProductPages` on `dim_sales_product_dashboard` (+ `shd_`) | `0073_product_sku_status_down.sql` |
| 0074 | `0074_workbook_product_exclusions.sql` | `OdooProductID`, `ExcludedByProduct`, `ExcludedByCategory` (Product pages only; sales views untouched) | `0074_workbook_product_exclusions_down.sql` |
| 0075 | `0075_pdp_schema.sql` | Product Development Plan tables (`pdp_*`, 33 tables) | `0075_pdp_schema_down.sql` |
| 0076 | `0076_pdp_seed_config.sql` | PDP configuration seed for TIKA (governance roles, scoring criteria, gate rules, KPI targets, roadmap years); re-runnable | `0076_pdp_seed_config_down.sql` |
| 0077 | `0077_pdp_permissions.sql` | PDP pages/permissions; View on the plan for every role that views a Product report, entry + approval for ADMIN | `0077_pdp_permissions_down.sql` |
| 0078 | `0078_product_exclusion_rule.sql` | `ExclusionRule` (the ProductExclusions.xlsx rule behind each Unclassified product) | `0078_product_exclusion_rule_down.sql` |

All are additive and idempotent. **0073 and 0074 must run before the new ETL image runs** (without 0073 the writer drops
the status rows). 0078 is optional for the ETL (the column is skipped when missing; the status table then shows
"Products sheet" / "Categories sheet" instead of the full rule). Migration numbers 0002–0007 / 0022 have historical
duplicates; nothing new is duplicated.

## 2. Manual data step: upload the new ProductExclusions.xlsx BEFORE the next refresh
Upload through **ETL Control Center → Input files → ProductExclusions.xlsx** (the upload is validated; a missing sheet or
required column is rejected and the previous file stays). Current file: sha1 `08a87554623046df995d26b1a2a0c0be3115050d`.
- Sheets read: **Customers**, **Categories**, **Products**. Not read: Instructions, Summary, Lists. There is **no
  "Price Fix (Odoo)" sheet** any more.
- Required columns (any order, header names): Customers `Company | Odoo Partner ID | Action | Active`; Categories
  `Company | Odoo Category ID | Action | Active`; Products `Company | Odoo Product ID | Action | Active`. Every other
  column (names, Internal Reference, Category, Product Type, Sales Price, LYD columns, "Archived in Odoo", Reason, Added
  By/Date, Notes) is reference only.
- Company = All / Majaal / Tika; Action = Exclude / Keep (Categories: Exclude); Active = Yes / No (No = ignored).
- This file: Customers 15 Exclude + 11 Keep (10 Active = No), Categories 3 Exclude (2 No), Products 501 Exclude (194 No).
No other manual data step.

## 3. After deploy: a normal ETL refresh
A normal sales refresh (or the 02:00 full run) rebuilds the Product tables with the new buckets. Expected counts
(read-only check `data/etl/scripts/product/check_product_status.py` on a copy of the data, last 12 months to 2026-11-15):

| View | Total | Unclassified | Dormant | Active | Non Active |
|---|---|---|---|---|---|
| All companies | 4,289 | 577 | 1,479 | 1,051 | 1,182 |
| Majaal | 3,991 | 416 | 1,470 | 973 | 1,132 |
| Tika | 426 | 190 | 108 | 78 | 50 |

(Before: 4,289 = 207 / 1,589 / 1,055 / 1,438.) Production data may differ slightly; the check can be run on the server
read-only (`DB_HOST` must be local to it).

## 4. New pages and permissions
- **BCG Matrix → status table** `/product/bcg-matrix/products?status=…` (API `GET /product-dashboard/bcg-matrix/products`):
  existing permission `bcg_matrix`; nothing to grant.
- **`profit_data`** (View / Export): profit, GP%, cost and missing-cost data on the Product pages. Synced by the backend at
  startup; **no role has it until an admin grants it** (Admin has it implicitly).
- **Product Development Plan** (`/product/product-development-plan/*`): `product_development_plan` (View/Export; 0077 grants
  View to the roles that view a Product report), `product_development_entry` and `product_development_approval` (ADMIN
  only by 0077; grant to the R&D roles on the Roles page). The plan starts empty on production: an admin creates it in
  the app (or uploads the three R&D files once in Admin → Import; `PDP_IMPORT_DIR` is a test-stack setting only).
- **Salesforce Performance moved** from Promotion to **People** (`/people/salesforce-performance`, permission
  `sales_people_performance` unchanged). Old bookmarks to `/promotion/sales-people-performance` no longer resolve.

## 5. No env change is required.

---

# Deploy notes: role data scope operators (2026-10-15) — migration 0044

- **Migration:** `data/warehouse/migrations/0044_role_data_scope_operator.sql` adds `role_data_scope.operator`
  (`in` / `not_in`, default `in`). It is idempotent. Existing rows become `in`, so every role sees exactly what it saw before.
- **Order:** either order is safe. Before 0044 runs, the backend reads every rule as `in`, and only saving an
  "is not" rule fails, with a clear message.
- **Undo:** `down/0044_role_data_scope_operator_down.sql` refuses while any `not_in` rule exists. Dropping the column
  would turn those exclusions into "only these values", so replace or remove them on the Roles page first.

---

# Deploy notes: table-name case fix (2026-10-13) — needs a MANUAL data step

> **DEPLOY NOTE: must be deployed together with `deploy/live-remap/02_remap.sql` — see `deploy/live-remap/README.md`.**
> Do not deploy this backend without running the remap (COMMIT) in the same window: from this release the backend reads
> `dim_company` / `dim_segment` (core keys), and company / customer-group / role-scope values saved on live through the old
> dropdowns hold LEGACY keys (Tika = 2, which is Namaa Al Bahr in `dim_company`).

- **Cause:** live MySQL has `lower_case_table_names=0`; migration 0029 looked the legacy tables up by lowercase name, so on
  live `Dim_Company`, `Dim_Customer`, `Dim_Date`, `Dim_Salesperson`, `Dim_Segment` were never retired and the backend read them.
- **Code:** all backend SQL uses the lowercase core tables; ETL Relation dropdown without `-1 Unknown`; CI guard test.
- **Data (manual, DevOps):** `deploy/live-remap/` in this order, one window: `01_readonly_checks.sql` (send results back
  first) → `02_remap.sql` dry run → stop backend → backup (`00_backup.md`) → `02_remap.sql` COMMIT → deploy code
  (`AUTO_ROLLBACK=0`) → `03_verify.sql`. Undo: code rollback + `04_rollback.sql`.
- **No migration** in this release. Legacy tables are not renamed or dropped (Power BI may read them).

---

# Deploy notes: ETL schedules, Receivables and Collections, Odoo-matched exclusions

On `main` (commit 13c4d67 and later). This release carries the per-currency report, the Aging Map, Athena, the
Collections trend and the 2026-10-11 exclusions (migrations 0024, 0036-0042). Paths are relative to `07ps-sales-dashboard-app/`. All times are **Africa/Tripoli**.

## What changes, in short

- **Schedules (three runs):**

  | When | ETL job | Steps | Also started by |
  |---|---|---|---|
  | every 3 h | `main` | reference data (core_dims) → sales incremental. **No finance.** | "Sales Refresh", `npm run etl:incremental` |
  | 02:00 | `full_all` | reference data → receivables snapshot → sales full rebuild | "Full Refresh", `npm run etl:full` |
  | 15:00 | `finance_receivables` | reference data (reused if it ran in the last 3 h) → receivables snapshot | "Receivables Snapshot" |

  - Each run is one top-level row in `etl_run_log`. Its steps point to it through `parent_run_uid`, and the Control
    Center history shows them as "Steps".
  - **Failures:**
    - Reference data fails → the other steps are `skipped` and the run is `failed`.
    - Finance fails inside `full_all` → sales still runs and keeps its data, the run is `partial` ("finance failed: …"),
      and the 15:00 run retries.
  - **No overlap:** a run holds the ETL lock (MySQL `GET_LOCK('sales_pipeline_full_load')`).
    - A scheduled tick that lands while a run is active is dropped.
    - A button click gets "already running" (HTTP 409).
    - A CLI or API start gives up after 30 s with exit code 4, recorded as `skipped`.
  - **Snapshots:** each finance run replaces today's snapshot in one transaction and keeps earlier days. Two runs a day
    never duplicate rows.
- **The Debt Report is renamed "Receivables and Collections":**
  - Menu, page title, bottom navigation, Roles page label, Control Center texts, export file names, docs.
  - New URL `/Dashboard/price/receivables-collections`. The old `/Dashboard/price/debt-report` redirects to it, so old
    links keep working.
  - Kept unchanged, so no grant, table or API client breaks: the permission key `debt_report`, the API `/debt-report/*`,
    and the tables and views (`fact_finance_*`, `v_finance_*`, `cfg_finance_report_exclusion`).
  - The Roles page label is written from code at every backend start, so the rename needs no migration.
- **Filters:** every filter is a dropdown, worded as on the other pages.
  - Company (multi-select: every company of the snapshot, incl. Athena), Branch (the sales team), Salesperson, Customer (searchable).
  - Overdue status All / Overdue / Not yet due.
  - Customer Category: the Customer Growth categories A–D (dim_customer.CustomerClass_LY).
  - Include (other receivable entries / inter-company), Odoo labels.
  - The Document type filter and the old customer-size tiers are gone.
- **Exclusions = the finance team's Odoo filter** (migration 0039, reconciled invoice by invoice):
  - Teams left out: Odoo team 8 مبيعات الادارة المالية, team 23 مبيعات BMH, team 27 EXPORT.
  - Invoices with no Sales Team are left out too. This rule applies to invoices only: credit notes and unapplied
    payments without a team stay in the Net balance.
  - Removed, because they changed no number: the segments Backoffice and Inter Company, and the team name SALES.
- **EXPORT (Odoo team 27) is a team of its own:**
  - The OdooTeams sheet says "follows salesperson" for it. Sales still uses the salesperson's team.
  - Receivables now keep the document's own team: a sales team member `ODOO-TEAM-27` named "EXPORT", created by the
    finance ETL from the Odoo team. Before, it was "Unknown".
- **The cards count posted invoices with an amount due**, i.e. Odoo's Invoices list with Unpaid + **Posted**. Draft
  invoices are not counted: they are not receivables.

## 1. Environment variables

### ETL service: `data/etl/.env` (container `etl-api`)

| Variable | Required | Example (production values) | Meaning |
|---|---|---|---|
| `ODOO_PROD_DB` | yes | `odoo-ps-majaal-main-3380005` | Production guard: the ETL refuses to run unless `ODOO_DB` equals this |
| `ODOO_ALLOWED_HOSTS` | yes | `majaal.odoo.com` | Production guard: the host of `ODOO_URL` must be in this list |
| `ODOO_COMPANY_IDS` | yes | `1,3` | The Odoo companies read (Majaal, Tika) |
| `ODOO_COMPANY_NAMES` | yes (2026-10-11) | `Athena` | Companies added by name (Athena = Odoo company 9); the Odoo user must have access to them |
| `FINANCE_INTERCOMPANY_PARTNER_IDS` | yes | `15905,15907` | Partners whose receivables are inter-company balances |
| `ETL_LOCK_TIMEOUT_SECONDS` | no | `30` (default) | How long a second trigger waits for the lock before it is skipped |
| `ETL_CORE_DIMS_FRESH_MINUTES` | no | `180` (default) | Reference data is reused instead of re-read when it succeeded this recently |

### Backend: `backend/.env` (containers `backend` and `etl-worker`)

| Variable | Value (production) | Change |
|---|---|---|
| `ETL_SCHEDULE_INCREMENTAL_CRON` | `0 */3 * * *` | unchanged; now runs `main` (no finance) |
| `ETL_SCHEDULE_FULL_CRON` | `0 2 * * *` | unchanged; runs `full_all` (with finance) |
| `ETL_SCHEDULE_FINANCE_CRON` | `0 15 * * *` | **set it** (it was 06:30 before; the code default is now `0 15 * * *`) |
| `ETL_SCHEDULE_FINANCE_ENABLED` | `true` | keep / set |
| `ETL_SCHEDULE_INCREMENTAL_ENABLED`, `ETL_SCHEDULE_FULL_ENABLED` | `true` | unchanged |
| `ETL_SCHEDULE_TIMEZONE` | `Africa/Tripoli` | unchanged. If unset, the crons now use `APP_TIMEZONE` (default Africa/Tripoli), never the container's UTC |

The frontend has no environment change.

## 2. Database migrations (in this order, before the new containers start)

Back up first (`scripts/backup_db.sh`, or `mysqldump --single-transaction --routines --triggers <db>`). Use an account
that may `CREATE TABLE` / `ALTER TABLE` / `CREATE VIEW`, not the app or ETL account.

| # | File | What it does |
|---|---|---|
| 0 | `data/warehouse/migrations/0024_salesperson_target_seasonality.sql` | per-salesperson monthly shares of a target override; **the Tachometer reads it** |
| 1 | `data/warehouse/migrations/0036_finance_receivable_currency_exclusions.sql` | exclusion table `cfg_finance_report_exclusion`, per-currency views |
| 2 | `data/warehouse/migrations/0037_finance_debt_aging.sql` | Aging Map settings (`cfg_finance_aging_*`, `cfg_finance_payment_term_days`) |
| 3 | `data/warehouse/migrations/0038_etl_job_runs_partial_skipped.sql` | run statuses `partial` / `skipped` in `etl_job_runs.status` |
| 4 | `data/warehouse/migrations/0039_finance_report_exclusion_odoo_teams.sql` | the Odoo-matched exclusion list, rule type `invoice_team`, the views honouring it |
| 5 | `data/warehouse/migrations/0040_finance_collections.sql` | `raw_odoo_customer_payment`, `fact_finance_collection` (Collections trend) |
| 6 | `data/warehouse/migrations/0041_finance_report_exclusion_segments.sql` | exclusions = segments Backoffice + Inter Company only (2026-10-11); EXPORT and no-team invoices back in |
| 7 | `data/warehouse/migrations/0042_finance_collection_split.sql` | collection split columns, `fact_finance_collection_invoice`, `v_finance_collection_trend` |

```bash
cd 07ps-sales-dashboard-app
set -a; . /path/to/migration.env; set +a      # DB_HOST / DB_PORT / DB_USER / DB_PASSWORD / DB_NAME
python3 data/warehouse/apply_migrations.py \
  0024_salesperson_target_seasonality.sql \
  0036_finance_receivable_currency_exclusions.sql 0037_finance_debt_aging.sql \
  0038_etl_job_runs_partial_skipped.sql 0039_finance_report_exclusion_odoo_teams.sql \
  0040_finance_collections.sql 0041_finance_report_exclusion_segments.sql 0042_finance_collection_split.sql
```

(`scripts/deploy.sh` does the same with `MIGRATIONS="0024_… 0036_… … 0042_…"` and `MIGRATION_ENV_FILE`.)

- **0038 before the new worker:** otherwise recording a partial or skipped run fails, and the run stays "running" in
  the Control Center until the stale-run sweep (6 h).
- **0039 before the new backend:** the new API reads the `invoices_only` column it adds.
- **0024 before the new backend:** the Tachometer's target-override months read `salesperson_target_seasonality`.
- **0040 + 0042 before the new ETL image:** the finance job now also loads collections; without the tables that step
  fails (the receivables snapshot is already committed, the run ends `partial`) and the Collections chart shows an error.
- **First finance run after 0040/0042** reads the whole customer payment history from Odoo (read-only, ~70,000 payments,
  7-15 min); later runs are incremental. To rebuild: empty `raw_odoo_customer_payment` and run `finance_receivables`.
- Skip any migration already applied on the server (no migration ledger: apply by file name only).
- 0039 needs MySQL 8.0.16 or later (CHECK constraints). It is idempotent, and its rollback was tested on a copy of the
  data.

The exclusion list after **0041** (`SELECT rule_type, name FROM cfg_finance_report_exclusion`): `segment` Backoffice and
`segment` Inter Company only (decision 2026-10-11). For reference, the list 0039 had set (replaced by 0041):

| rule_type | name | Odoo team |
|---|---|---|
| sales_team | مبيعات الادارة المالية | 8 (BMH-ALL-02) |
| sales_team | مبيعات BMH | 23 (BMH-ALL-00) |
| sales_team | EXPORT | 27 (ODOO-TEAM-27) |
| invoice_team | Unknown | invoices without a Sales Team (-1); their credits and payments stay |

## 3. Images and containers

Rebuild **all** images: Python (ETL, `Dockerfile.api` with `PYTHONPATH`), TypeScript (backend, worker) and the
frontend (route rename, redirect in `next.config.mjs`).

```bash
cd 07ps-sales-dashboard-app
docker compose build
docker compose up -d --remove-orphans
```

Use **`up -d`, not `restart`**. Docker reads `env_file` only when a container is created, so `restart` keeps the old
environment (for example the old finance cron). `scripts/deploy.sh deploy <tag>` does build + `up -d` for you. Its
smoke check (`--run-etl`) starts one `main` run (about 20 min; no finance).

After the first deploy, run **Full Refresh** or **Receivables Snapshot** once. That run creates the EXPORT team member
(ODOO-TEAM-27) and moves the EXPORT invoices onto it. Until then they stay on "Unknown", which the 0039 invoice rule
also leaves out, so the numbers are right either way.

## 4. How to check it worked

1. **Control Center → Scheduler Settings** shows three schedules: Incremental `0 */3 * * *`, Full `0 2 * * *`,
   Receivables Snapshot `0 15 * * *`, read in Africa/Tripoli time. "Next Scheduled Run" lists all three.
2. Run **Receivables Snapshot**, then check `etl_run_log` (the run and its steps):

   ```sql
   SELECT run_id, job_name, status, parent_run_uid, started_at_utc, duration_seconds, LEFT(error_message, 200)
     FROM etl_run_log ORDER BY run_id DESC LIMIT 6;
   SELECT SnapshotDateKey, COUNT(*) FROM fact_finance_receivable_snapshot GROUP BY SnapshotDateKey ORDER BY 1 DESC LIMIT 5;
   SELECT SalesTeamKey, SalesTeam FROM dim_sales_team WHERE SalesTeamKey LIKE 'ODOO-TEAM-%';   -- ODOO-TEAM-27 EXPORT
   ```

3. **Receivables and Collections** (Price menu):
   - The page loads at the new URL, and the old URL redirects to it.
   - "Finance refresh" shows that run's time.
   - The strip lists the exclusions: teams مبيعات BMH, مبيعات الادارة المالية, EXPORT, and invoices without an Odoo
     sales team.
4. **Reconcile with Odoo** right after the finance run, from a checkout with Node and access to the database and Odoo:

   ```bash
   cd 07ps-sales-dashboard-app/backend
   npm run reconcile:odoo
   ```

   - Expect `MATCH` (exit code 0). An invoice paid or posted in Odoo between the snapshot and the script shows as
     "timing" and still exits 0.
   - The script also prints the draft invoices per team, for accounting to clean up.
   - The Odoo-side comparison is Customers › Invoices with **Unpaid + Posted**, both companies, and Sales Team = every
     team except 8, 23, 27.
5. At 15:00 the next day: a new `finance_receivables` row, a new snapshot date, and no duplicate rows for the day.

## 5. How to roll back

1. Redeploy the previous image tag: `scripts/deploy.sh rollback`, or check out the previous commit, then
   `docker compose build && docker compose up -d`.
2. Database, newest first and only what you undo:
   - **0039** → `data/warehouse/down/0039_finance_report_exclusion_odoo_teams_down.sql`. It restores the 0036 list
     (segments Backoffice and Inter Company, teams مبيعات BMH, مبيعات الادارة المالية, SALES), its rule types and its
     views. The `ODOO-TEAM-27` member stays in `dim_sales_team`, which is harmless.
   - **0038** → `down/0038_etl_job_runs_partial_skipped_down.sql`. Apply it **after** the old images run. It turns
     `partial` rows into `success` and `skipped` into `failed`.
   - **0037 / 0036** only if the whole report release is rolled back: `down/0037_…_down.sql`, then `down/0036_…_down.sql`.
3. The old code had the finance schedule at `ETL_SCHEDULE_FINANCE_CRON=30 6 * * *`. Set that back if you roll back,
   and recreate the backend and worker with `up -d`.
4. Snapshot rows and `etl_run_log` rows written by the new code are valid for the old code and need no cleanup.
