# Sales targets: team-based hierarchy model

Status: 2026-11-29. ETL and model on main (Step 3), dashboard API `GET /sales-people-performance/hierarchy` (Step 4).
Code: `data/etl/src/core/transforms/hierarchy.py`, `core/transforms/org.py`, `core/excel_inputs.py`, `core/jobs.py`
(core_dims tasks `load_org_file`, `build_org_dims`, `build_org_hierarchy`), `backend/src/measures/salesHierarchy.ts`.
Migration: `data/warehouse/migrations/0083_sales_hierarchy.sql` (undo: `data/warehouse/down/0083_sales_hierarchy_down.sql`).

## 1. Structure

```
Salesperson  ->  Team Leader  ->  Manager  ->  Director
```

- Every salesperson belongs to one **team** (`SalesTeamKey`) in a given month: their `Assignments` row in effect that
  month (which also gives their Salesperson target rows that month their team) (`fact_salesperson_team_month`), else the team on their Odoo document.
- A team **may** have a Team Leader and **may** have a Manager. A team **always** has a Director.
- One Manager can hold several teams; one Director covers many teams.
- Leaders, Managers and Directors can also have their own Salesperson target rows (dual role).
- The person key is `SalespersonKey` everywhere, so a manager's own quota and their manager role are one person.

## 2. Roll-up rule

A team reports to its **Team Leader**. With no leader, to its **Manager**. With no manager, straight to its
**Director**. This is `ReportsToKey` / `ReportsToLevel` in `dim_sales_team_period` and `fact_org_month`, and
`is_direct = 1` in `fact_sales_scope_targets` (no lower role between the team and the person).

## 3. Statuses (People sheet)

| Status | Meaning |
|---|---|
| Active | A real salesperson. A Manager or Director may be Active with no home team. |
| Inactive | Not a salesperson (admin, back office, placeholder). Their Odoo sales count in company and channel totals but never as a person (team -1). An Active person with no team is treated as Inactive, except for managers and directors. |
| Left | A former salesperson (a `Left` row in Assignments; `LeftMonth` = the month before its FromMonth, the last month worked). They keep their last team and channel, so their past documents still roll up there. |

Vacant seats are keys **9001+**. They have targets (counted in the team's scope, with 0 sales) and can't hold a role.

## 4. Scope rules

1. **Only Salesperson rows add up.** Every total is a sum of `TargetLevel = Salesperson` rows of
   `sales_targets.xlsx`. Leader / manager / director targets are derived from the Org sheet and never stored as extra
   money. The hand-entered `TargetLevel = Director` rows are a validation only (check "hand-entered level row <>
   computed scope"); the dashboard never adds them.
2. **Point in time.** Every target month and every sales month is joined to the Org row valid for that team and month
   (`ValidFrom <= month <= ValidTo`, both included). A team that changes manager in July counts for the old manager
   Jan-Jun and the new one Jul-Dec.
3. **Scope target** of person P at level L in month M = the Salesperson targets of every team where P holds role L in
   M. Stored per level (`RoleLevel` = Team Leader / Manager / Director). `RoleLevel = Any` = every team P holds any
   role on, **each team once** (a manager who also leads one of the teams does not count it twice).
4. **Own quota** = P's own Salesperson rows inside those teams. It is **part of** the scope, never added on top:

   ```
   Scope = OwnQuota + Team_ExclOwn
   ```

5. **Actuals** follow the same path: a sale counts for the team of its seller's target rows that month
   (`fact_salesperson_team_month`), else the document's own team, then rolls up through `fact_org_month` of that
   month.
6. **Proration** (dashboard): like the Tachometer, completed months count in full and the anchor month by its elapsed
   days. The full-year target is shown as well.

## 5. Leavers and YTD

- A leaver's months **before and up to** `LeftMonth` stay in their team's, manager's and director's scope and YTD,
  for targets and sales alike. History is never rewritten.
- After `LeftMonth` they have no targets (check "target month after LeftMonth" warns if they do).
- In the dashboard they are hidden from **current** people lists once the period is after `LeftMonth`, and still
  shown when the selected period includes months they worked.
- A leaver who still holds a role after `LeftMonth` is a warning ("a person who left holds a role after LeftMonth").

## 6. Tables (migration 0083)

| Table | Grain | What |
|---|---|---|
| `raw_excel_salesperson.LeftMonth` | column | People.LeftMonth as read |
| `dim_salesperson.left_month` | column | YYYY-MM, Status Left only |
| `raw_excel_org` | TeamKey x ValidFrom | every Org row of the structure file (empty when the run reads SalesTeam.xlsx) |
| `dim_sales_team_period` | SalesTeamKey x ValidFrom | SCD2: Team Leader / Manager / Director and the roll-up per validity period |
| `fact_org_month` | YearMonth x SalesTeamKey | the roles valid that month (point in time) |
| `fact_sales_scope_targets` | YearMonth x PersonKey x RoleLevel x SalesTeamKey | scope target (`Target_Revenue` / `Target_Volume`), own quota (`Own_Target_*`), `is_direct` |
| `fact_salesperson_team_month` | YearMonth x SalespersonKey | the team a seller's sales roll up to that month |

`dim_sales_team` keeps one row per team: the Org row valid today, else the team's latest row.

## 7. Checks (`build_org_hierarchy`)

Errors stop the task (the hierarchy would be ambiguous):
- ValidFrom / ValidTo not YYYY-MM, or From after To.
- Two Org periods of the same team overlap (a team rolls up to one Director a month).

Warnings (in the task details and the run log):
- a role key not in People; an Inactive person holds a role; a leaver holds a role after LeftMonth;
- a target team-month without an Org row, or without a Director;
- a Salesperson target row without a SalesTeamKey;
- for any month, the directors' scopes differ from the sum of the Salesperson rows;
- a hand-entered Director row differs from the computed scope (rounding tolerance only);
- a target month after LeftMonth.

The same checks are in the workbook's `Checks` sheet and in `python Input/tools/structure_model.py check ...`.

## 8. Editing `Sales_Target_Structure.xlsx` (one file, 2026-11-30)

The file replaces `SalesTeam.xlsx` **and** `sales_targets.xlsx`: every fact is typed in exactly one place, and only this
file is uploaded. `sales_targets.xlsx` is **generated** (`structure_model.py export`) and never edited.

| Fact | Typed in |
|---|---|
| Team membership and channel by month | `Assignments` (SalespersonKey, SalesTeamKey, FromMonth, Event, TargetFollows, Channel, Notes) |
| Target amounts | `Targets` (Year, Month, SalespersonKey, Target_Revenue, Target_Volume, ASP_LY, ASP_ThisYear, TargetLevel) |
| Team name, company, city, segment, leader / manager / director | `Org` (one row per team per validity period) |
| Name, Seller (Yes / No), today's channel | `People` |

Computed, never typed (grey, protected): `People.TeamKey / Status / LeftMonth`; every target row's Salesperson,
YearMonth, TargetDate, SalesTeamKey, SalesTeam, Company, CompanyKey, City, SalesSegment, DistributionChannel; the
`TargetLevel = Director` rows (per month and segment B2B / B2C from 2026: the segment's Salesperson total, owned by the
Org DirectorKey). Code: `data/etl/src/core/sales_structure.py`; the script and the ETL use the same module.

**Rules.** A person's team (and channel) in a month = their latest `Assignments` row with FromMonth <= that month.
Events: `Join` (first team, or back after Left), `Transfer` (another team), `Change` (same team, new channel), `Left`
(FromMonth = the first month gone; LeftMonth = the month before). Channel blank = unchanged. Status = Left after a Left
row, else Inactive when Seller = No, else Active. `TargetFollows = No` on a Transfer / Left row: `build` creates the next
vacant seat (9001+) in the old team from FromMonth and moves the person's target rows from FromMonth to it (the seat key
is written in `VacantSeatKey`, so build never applies it twice); the person starts with no target in the new team.

**How-tos** (also on the README sheet):

1. **Change a target:** in `Targets`, type the new amounts on the row (or add a row: Year, Month, SalespersonKey,
   amounts). Team, company, city, segment and channel fill in; the Director rows follow.
2. **Move a person:** add an `Assignments` row: SalespersonKey, new SalesTeamKey, FromMonth, Event = Transfer
   (Channel only if it changes). TargetFollows = Yes: their targets go with them. TargetFollows = No: run `build`; their
   targets from FromMonth stay in the old team on a vacant seat and they start with none in the new team.
3. **A person leaves + replacement:** `Assignments` row with Event = Left and FromMonth = the first month gone (no team).
   Their targets from that month: TargetFollows = No + `build` moves them to a vacant seat (or delete those rows). The
   replacement: a People row (next free key), a Join row in Assignments, then in `Targets` replace the vacant seat key
   by the new key for the months they cover.
4. **A new joiner:** People row (key, Name, Seller = Yes, DistributionChannel + ChannelKey, and their Odoo user in
   `OdooUsers`), one Join row in `Assignments`, their rows in `Targets`.

Org edits are unchanged: assign a leader / manager / director on the team's current row; to change a role, set
`ValidTo` on the current row and add a new row from the next month (never overwrite history). Dates are YYYY-MM text.

**Checks** (the `Checks` sheet, `structure_model.py check`, and refused at upload / run time): every target row has an
assignment for its month; no person in two teams in the same month; no target after Left; vacant seats have no Odoo
user or role; one target row per person per month; TargetFollows = No applied; plus the People / Org checks.

```
python Input/tools/structure_model.py build  Input/Sales_Target_Structure.xlsx      # close Excel first; backup in Input/_backup
python Input/tools/structure_model.py check  Input/Sales_Target_Structure.xlsx
python Input/tools/structure_model.py export Input/Sales_Target_Structure.xlsx Input/sales_targets.xlsx
python Input/tools/structure_model.py compare Input/sales_targets.xlsx <previous sales_targets.xlsx>
```

**How the ETL reads it.** When the structure file has the `Assignments` and `Targets` sheets, a run reads a value-only
copy of it (People.TeamKey / Status / LeftMonth computed, because a script-saved workbook has no cached formula values)
and a `sales_targets.xlsx` generated from it (`config.input_check.run_input_path` -> `core.sales_structure.materialize`,
cached per file and month in `ETL_STRUCTURE_CACHE_DIR`, default the temp folder). `TargetsLoader`, conform and the
hierarchy are unchanged. A file with an ERROR is refused at upload (Admin -> Input Files) and fails the run. Without
those sheets the files are read as before.

## 8b. Role rows and the Salesperson filter (2026-12-01)

- **People table (Salesforce Performance):** every Director, Manager and Team Leader is one main row = their scope
  (`RoleLevel = Any`: every team they hold a role on, each team once), for target, actual, LY, variance, achievement and
  tier, with the badge `Name · Manager · 2 teams`. A role holder with their own Salesperson rows gets a second row with
  the grey `Personal` chip right under it: their own target and sales. The Personal row is a breakdown of the main row
  (`Scope = Own + Team excl. own`) and is never in `people`, so never in a count, card, chart, ranking or total
  (backend `roleRows` / `scopePersonRow` in `measures/salesPeoplePerformance.ts`).
- **LY** of a scope = last year's sales through last year's org, month by month (`fact_org_month` of last year).
- **Admin target overrides** apply to the scope as the Tachometer applies them (`applyTargetOverrides`), so the main row
  equals the Salesperson filter's scope pick. Without overrides the directors' scopes add up to the Salesperson rows.
- **Salesperson filter (every page with the shared filter bar):** `Name · Manager` = `scopeKeys` (the scope:
  rows whose team, by the seller's team that month, is the person's in that month; `measures/filters.ts scopeClause`),
  `Name (Personal)` = `salespersonKeys`. Picks are OR-ed. Point in time on sales lines and targets (DateKey / Year-Month);
  other facts (CRM, NPS) count a team held in any month. Callers limited to some salespeople get neither the entries
  nor the clause. URL on the People page: `?person=34&view=scope|personal`.

## 9. Deploy

Order matters: the new ETL always writes `dim_salesperson.left_month`, so **0083 must be applied before the new ETL
code runs**, with or without the structure file.

1. Back up the production database.
2. Apply `0083_sales_hierarchy.sql` (additive and idempotent; it checks `information_schema` before each ALTER).
3. Deploy the new code: rebuild **etl-api / etl-worker** and **backend** (and **frontend** once Step 4's page ships).
4. Upload `Sales_Target_Structure.xlsx` on the Admin **Input Files** page (Upload / Replace).
5. Run **core_dims** (or the Full Refresh). Check its run log: `build_org_hierarchy` succeeded and its warnings are
   the expected ones.
6. Verify:
   - `SELECT COUNT(*)` of `raw_excel_org`, `dim_sales_team_period`, `fact_org_month`, `fact_sales_scope_targets`,
     `fact_salesperson_team_month` are non-zero;
   - for every month, the Director rows of `fact_sales_scope_targets` add up to the Salesperson targets of
     `fact_sales_targets`;
   - the Salesforce Performance page shows the role toggle for a manager (e.g. 34) and the same numbers as before for
     a plain salesperson.

Roll back: run `data/warehouse/down/0083_sales_hierarchy_down.sql` after rolling the ETL back to a build without 0083.
