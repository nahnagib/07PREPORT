# Sales targets: team-based hierarchy model

Status: 2026-11-29. ETL and model on main (Step 3), dashboard API `GET /sales-people-performance/hierarchy` (Step 4).
Code: `data/etl/src/core/transforms/hierarchy.py`, `core/transforms/org.py`, `core/excel_inputs.py`, `core/jobs.py`
(core_dims tasks `load_org_file`, `build_org_dims`, `build_org_hierarchy`), `backend/src/measures/salesHierarchy.ts`.
Migration: `data/warehouse/migrations/0083_sales_hierarchy.sql` (undo: `data/warehouse/down/0083_sales_hierarchy_down.sql`).

## 1. Structure

```
Salesperson  ->  Team Leader  ->  Manager  ->  Director
```

- Every salesperson belongs to one **team** (`SalesTeamKey`) in a given month: the team of their Salesperson target
  rows that month (`fact_salesperson_team_month`), else the team on their Odoo document.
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
| Left | A former salesperson. `LeftMonth` (YYYY-MM, the last month worked) is required. They keep their last team and channel, so their past documents still roll up there. |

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

## 8. Editing `Sales_Target_Structure.xlsx`

The file replaces `SalesTeam.xlsx` (the ETL reads it when it is in the input folder or uploaded, else falls back to
`SalesTeam.xlsx`). Targets are **not** entered here; they stay in `sales_targets.xlsx`.

- **Sheets you edit:** `People` and `Org`. `OdooUsers`, `OdooTeams`, `channel`, `segment` rarely change (same columns
  as SalesTeam.xlsx). Everything else (`Org_View`, `Targets_By_Person`, `Role_View`, `Target_Months`, `Checks`,
  `README`) is rebuilt by the script. Yellow cells are typed, grey cells are formulas.
- **Assign a leader, manager or director:** on the team's current Org row, pick the key in `TeamLeaderKey`,
  `ManagerKey` or `DirectorKey` (dropdown from People). The name appears next to it. One manager can be on many rows.
- **Change or end a role (keeps history):** set `ValidTo` on the current row to the last month of the old setup (e.g.
  `2026-06`), copy the row, set `ValidFrom` to the next month (`2026-07`), `ValidTo = 9999-12`, change the people.
  Never overwrite an old row.
- **A new person:** add a People row (next free key, Name, TeamKey, Status, DistributionChannel + ChannelKey). If they
  sell in Odoo, add their Odoo user in `OdooUsers`.
- **A person leaves:** Status = Left and LeftMonth = the last month worked. Keep their TeamKey.
- **A new team:** add an Org row with a Director. Re-running the script also appends teams it finds in
  `sales_targets.xlsx` (director by segment; check them).
- **Dates:** ValidFrom, ValidTo and LeftMonth are YYYY-MM text, both months included; `9999-12` = still valid.
- **Rebuild the read-only sheets** (close Excel first; your rows are kept, a backup goes to `Input/_backup`):

  ```
  python Input/tools/structure_model.py build Input/sales_targets.xlsx Input/Sales_Target_Structure.xlsx
  python Input/tools/structure_model.py check Input/sales_targets.xlsx Input/Sales_Target_Structure.xlsx
  ```

Every check must be OK before the file is uploaded.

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
