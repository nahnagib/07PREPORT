"""Team-based sales hierarchy (2026-11-29, core.transforms.hierarchy + core_dims task build_org_hierarchy).

The org below mirrors the real one: a Team Leader who sells in her own team (63), a Manager with two teams (34), a
manager change in July (TK-EST-BB: 37 -> 38), a team with no leader and no manager (MJ-DR-BC-01 -> Director 42), a
person who is Manager and Team Leader of the same team (53), a vacant seat (9002) and a leaver (25, LeftMonth 2026-08).
"""

from __future__ import annotations

import datetime as dt
from dataclasses import replace

import pandas as pd
import pytest
from sqlalchemy import text

from core.transforms import hierarchy as h
from core.transforms import org

YEAR = 2026
B2B, B2C = (3, 1), (1, 2)  # (CompanyKey, SegmentKey) of the Tika B2B / Majaal B2C teams below


def _org_row(team, company, segment, leader=None, manager=None, director=None, valid_from="2025-01", valid_to="9999-12"):
    return {"TeamKey": team, "CompanyKey": company, "SegmentKey": segment, "TeamLeaderKey": leader, "ManagerKey": manager,
            "DirectorKey": director, "ValidFrom": valid_from, "ValidTo": valid_to}


ORG = pd.DataFrame([
    _org_row("MJ-BEN-BC-01", *B2C, leader=63, director=42),
    _org_row("MJ-DR-BC-01", *B2C, director=42),                       # no leader, no manager: rolls straight to 42
    _org_row("TK-BEN-BC-05", *B2C, director=42),                      # the vacant seat's team
    _org_row("TK-WST-BB", *B2B, manager=34, director=54),
    _org_row("TK-CNT-BB", *B2B, manager=34, director=54),             # 34 manages two teams
    _org_row("TK-EST-BB", *B2B, manager=37, director=54, valid_to="2026-06"),
    _org_row("TK-EST-BB", *B2B, manager=38, director=54, valid_from="2026-07"),  # new manager from July
    _org_row("MJ-EST-BB", 1, 1, leader=53, manager=53, director=54),  # 53: leader and manager of one team
])
# (person, team, monthly target, months)
SELLERS = [
    (63, "MJ-BEN-BC-01", 100, range(1, 13)), (19, "MJ-BEN-BC-01", 200, range(1, 13)),
    (35, "MJ-DR-BC-01", 800, range(1, 13)), (9002, "TK-BEN-BC-05", 50, range(1, 13)),
    (34, "TK-WST-BB", 300, range(1, 13)), (33, "TK-WST-BB", 400, range(1, 13)), (71, "TK-CNT-BB", 500, range(1, 13)),
    (37, "TK-EST-BB", 600, range(1, 13)), (25, "TK-EST-BB", 700, range(1, 9)),
    (53, "MJ-EST-BB", 900, range(1, 13)), (3, "MJ-EST-BB", 1000, range(1, 13)),
]
SEGMENT_OF = {"MJ-BEN-BC-01": "B2C", "MJ-DR-BC-01": "B2C", "TK-BEN-BC-05": "B2C"}
PEOPLE = pd.DataFrame({
    "SalespersonKey": [63, 19, 35, 9002, 34, 33, 71, 37, 38, 25, 53, 3, 42, 54],
    "salesperson": ["Samar", "Balqeis", "Islam", "Vacant", "Ibrahim", "Hussian", "abdulmuhaymin", "Marwan", "New Manager",
                    "Firas", "Muhaned", "Abdelraheam", "Mohamed Eljhawi", "Mustapha Shaddad"],
    "status": ["Active"] * 9 + ["Left"] + ["Active"] * 4,
    "left_month": [None] * 9 + ["2026-08"] + [None] * 4,
})


def _sheet(sellers=SELLERS, director_rows: dict | None = None) -> pd.DataFrame:
    rows = [{"Year": YEAR, "Month": m, "TargetLevel": "Salesperson", "SalespersonKey": k, "SalesTeamKey": team,
             "CompanyKey": 1 if team.startswith("MJ") else 3, "SalesSegment": SEGMENT_OF.get(team, "B2B"),
             "Target_Revenue": float(v), "Target_Volume": 1.0}
            for k, team, v, months in sellers for m in months]
    for (k, segment), by_month in (director_rows or {}).items():
        rows += [{"Year": YEAR, "Month": m, "TargetLevel": "Director", "SalespersonKey": k, "SalesTeamKey": "-1", "CompanyKey": -1,
                  "SalesSegment": segment, "Target_Revenue": float(v), "Target_Volume": 0.0} for m, v in by_month.items()]
    return pd.DataFrame(rows)


def _build(org_rows=ORG, sheet=None):
    sheet = _sheet() if sheet is None else sheet
    targets = h.salesperson_targets(sheet)
    periods = h.team_periods(org_rows)
    months = h.org_month(periods, "2026-12")
    teams = org_rows.drop_duplicates("TeamKey").rename(columns={"TeamKey": "SalesTeamKey"})[["SalesTeamKey", "CompanyKey", "SegmentKey"]]
    scope = h.scope_targets(targets, months, teams)
    return targets, periods, months, scope, h.scope_summary(scope), sheet


def _cell(summary, ym, person, level, col="Scope"):
    row = summary[(summary["YearMonth"] == ym) & (summary["PersonKey"] == person) & (summary["RoleLevel"] == level)]
    return float(row[col].sum()) if len(row) else 0.0


# -- the three invariants -----------------------------------------------------------------------------------------------
def test_every_month_the_directors_scopes_are_the_segment_totals_and_the_group_total():
    targets, _, _, _, summary, _ = _build()
    for ym, g in targets.groupby("YearMonth"):
        segment_total = g.groupby("SalesSegment")["Target_Revenue"].sum()
        assert _cell(summary, ym, 54, "Director") == pytest.approx(segment_total["B2B"])
        assert _cell(summary, ym, 42, "Director") == pytest.approx(segment_total["B2C"])
        directors = summary[(summary["YearMonth"] == ym) & (summary["RoleLevel"] == "Director")]["Scope"].sum()
        assert directors == pytest.approx(g["Target_Revenue"].sum())  # = sum of the Salesperson rows, nothing added


def test_no_team_rolls_up_to_two_directors_in_a_month():
    _, periods, months, scope, _, _ = _build()
    assert not months.duplicated(["YearMonth", "SalesTeamKey"]).any()
    directors = scope[scope["RoleLevel"] == "Director"]
    assert not directors.duplicated(["YearMonth", "SalesTeamKey"]).any()
    overlapping = pd.concat([ORG, pd.DataFrame([_org_row("TK-WST-BB", *B2B, director=42, valid_from="2026-03", valid_to="2026-04")])])
    errors, _ = h.hierarchy_checks(h.team_periods(overlapping), months, h.salesperson_targets(_sheet()), scope, PEOPLE, None)
    assert errors and "TK-WST-BB" in errors[0] and "overlap" in errors[0]


def test_personal_plus_team_excluding_own_is_the_scope_for_every_dual_role_person():
    targets, _, _, _, summary, _ = _build()
    for person in (63, 34, 37, 53):
        rows = summary[summary["PersonKey"] == person]
        assert (rows["OwnQuota"] + rows["Team_ExclOwn"]).round(2).tolist() == rows["Scope"].round(2).tolist()
        assert rows["OwnQuota"].gt(0).any()
    personal = targets.groupby(["YearMonth", "SalespersonKey"])["Target_Revenue"].sum()
    assert _cell(summary, "2026-03", 63, "Team Leader", "OwnQuota") == personal[("2026-03", 63)] == 100  # personal is part of scope
    assert _cell(summary, "2026-03", 63, "Team Leader") == 300  # 100 own + 200 team, never 400


# -- edge cases ---------------------------------------------------------------------------------------------------------
def test_team_without_leader_or_manager_rolls_straight_to_the_director():
    _, periods, _, scope, _, _ = _build()
    dr = periods.set_index("SalesTeamKey").loc["MJ-DR-BC-01"]
    assert (dr["ReportsToKey"], dr["ReportsToLevel"]) == (42, "Director")
    direct = scope[(scope["PersonKey"] == 42) & (scope["RoleLevel"] == "Director") & (scope["YearMonth"] == "2026-01")]
    assert dict(zip(direct["SalesTeamKey"], direct["is_direct"])) == {"MJ-BEN-BC-01": 0, "MJ-DR-BC-01": 1, "TK-BEN-BC-05": 1}


def test_manager_with_two_teams():
    _, _, _, scope, summary, _ = _build()
    jan = scope[(scope["PersonKey"] == 34) & (scope["RoleLevel"] == "Manager") & (scope["YearMonth"] == "2026-01")]
    assert sorted(jan["SalesTeamKey"]) == ["TK-CNT-BB", "TK-WST-BB"] and jan["is_direct"].eq(1).all()
    assert _cell(summary, "2026-01", 34, "Manager") == 1200 and _cell(summary, "2026-01", 34, "Manager", "OwnQuota") == 300


def test_role_change_in_the_middle_of_the_year_splits_the_scope():
    _, _, months, _, summary, _ = _build()
    est = months[months["SalesTeamKey"] == "TK-EST-BB"].set_index("YearMonth")["ManagerKey"]
    assert est["2026-06"] == 37 and est["2026-07"] == 38
    old = sum(_cell(summary, f"2026-{m:02d}", 37, "Manager") for m in range(1, 13))
    new = sum(_cell(summary, f"2026-{m:02d}", 38, "Manager") for m in range(1, 13))
    assert old == 6 * 1300 and new == 2 * 1300 + 4 * 600  # Firas (700) left after August
    assert _cell(summary, "2026-07", 38, "Manager", "OwnQuota") == 0  # 37's own quota is not the new manager's


def test_two_roles_on_one_team_count_the_team_once():
    _, _, _, _, summary, _ = _build()
    for level in ("Team Leader", "Manager", "Any"):
        assert _cell(summary, "2026-05", 53, level) == 1900
    assert summary[(summary["PersonKey"] == 53) & (summary["RoleLevel"] == "Any")]["Teams"].max() == 1


def test_vacant_seat_counts_in_the_scope_target():
    _, _, _, scope, _, _ = _build()
    seat = scope[(scope["SalesTeamKey"] == "TK-BEN-BC-05") & (scope["PersonKey"] == 42) & (scope["RoleLevel"] == "Director")]
    assert seat["Target_Revenue"].tolist() == [50.0] * 12


def test_a_leaver_keeps_the_months_they_were_here_and_is_flagged_after():
    targets, periods, months, scope, summary, sheet = _build()
    assert targets[targets["SalespersonKey"] == 25]["YearMonth"].max() == "2026-08"
    assert _cell(summary, "2026-08", 54, "Director") == 300 + 400 + 500 + 600 + 700 + 900 + 1000  # Firas still counted
    late = _sheet(SELLERS + [(25, "TK-EST-BB", 10, [10])])
    t2 = h.salesperson_targets(late)
    _, warn = h.hierarchy_checks(periods, months, t2, h.scope_targets(t2, months, ORG.rename(columns={"TeamKey": "SalesTeamKey"})), PEOPLE, late)
    assert warn["target month after LeftMonth"] == ["2026-10 25 Firas (left 2026-08)"]
    role = pd.concat([ORG, pd.DataFrame([_org_row("TK-ZZ", *B2B, manager=25, director=54)])])
    _, warn = h.hierarchy_checks(h.team_periods(role), months, targets, scope, PEOPLE, None)
    assert warn["a person who left holds a role after LeftMonth"] == ["25 Firas: Manager of TK-ZZ until 9999-12 (left 2026-08)"]


def test_hand_entered_director_rows_are_checked_against_the_computed_scope():
    b2b = {m: 300 + 400 + 500 + 600 + (700 if m <= 8 else 0) + 900 + 1000 for m in range(1, 13)}
    b2c = {m: 100 + 200 + 800 + 50 for m in range(1, 13)}
    sheet = _sheet(director_rows={(54, "B2B"): b2b, (42, "B2C"): {**b2c, 3: b2c[3] + 5}})
    targets, periods, months, scope, _, _ = _build(sheet=sheet)
    assert targets["SalespersonKey"].isin([54, 42]).sum() == 0  # Director rows never enter the totals
    errors, warn = h.hierarchy_checks(periods, months, targets, scope, PEOPLE, sheet)
    assert errors == [] and warn["hand-entered level row <> computed scope"] == ["2026-03 Director 42: sheet 1,155.00, computed 1,150.00"]
    assert "directors' scopes <> sum of the Salesperson rows" not in warn


def test_targets_outside_every_org_row_are_reported():
    sheet = _sheet(SELLERS + [(99, "TK-NEW", 10, [2])])
    targets, periods, months, scope, _, _ = _build(sheet=sheet)
    _, warn = h.hierarchy_checks(periods, months, targets, scope, PEOPLE, sheet)
    assert warn["target team-month without an Org row (outside every scope)"] == ["2026-02 TK-NEW: 10.00"]
    assert warn["directors' scopes <> sum of the Salesperson rows"] == ["2026-02: directors 5,550.00, salespeople 5,560.00"]


def test_salesperson_team_month_takes_the_team_with_the_largest_target():
    t = h.salesperson_targets(_sheet([(32, "MJ-BEN-BC-04", 10, [1]), (32, "MJ-BEN-BC-01", 30, [1]), (32, "MJ-BEN-BC-04", 5, [2])]))
    assert h.salesperson_team_month(t).values.tolist() == [["2026-01", 32, "MJ-BEN-BC-01"], ["2026-02", 32, "MJ-BEN-BC-04"]]


def test_active_director_without_a_home_team_stays_active():
    people = pd.DataFrame({"SalespersonKey": [54, 63], "Name": ["Director", "No team"], "TeamKey": [None, None],
                           "Status": ["Active", "Active"], "DistributionChannel": [None, None], "ChannelKey": [None, None]})
    dim = org.build_salespeople(people, org.role_holders(ORG)).set_index("SalespersonKey")
    assert dim.loc[54, ["status", "SalesTeamKey"]].tolist() == ["Active", "-1"]
    assert dim.loc[63, "status"] == "Inactive"  # a team leader is not exempt; no role at all is not either
    assert org.active_without_team(people, org.role_holders(ORG))["SalespersonKey"].tolist() == [63]


# -- core_dims end to end ------------------------------------------------------------------------------------------------
@pytest.fixture
def core(platform_engine, platform_config, tmp_path):
    from core_fixtures import CHANNEL, ODOO_TEAMS, ODOO_USERS, SEGMENT, TEAMS, FakeOdooSource, write_inputs
    from etl_platform.registry import REGISTRY, load_definitions
    from etl_platform.runner import Runner
    from sqlite_schema import apply_migration_sqlite

    for m in ("0029_core_dimensions.sql", "0030_core_team_map.sql", "0032_core_odoo_labels.sql",
              "0064_product_odoo_source_of_truth.sql", "0083_sales_hierarchy.sql"):
        apply_migration_sqlite(platform_engine, m)
    load_definitions()
    inputs = write_inputs(tmp_path / "inputs")
    people = pd.DataFrame([
        {"SalespersonKey": 49, "Name": "Moftah Test", "TeamKey": "TK-BEN-BC-03", "Status": "Active", "LeftMonth": None, "DistributionChannel": "Retail", "ChannelKey": 3},
        {"SalespersonKey": 60, "Name": "Sara Seller", "TeamKey": "MJ-EST-BB", "Status": "Active", "LeftMonth": None, "DistributionChannel": "Projects", "ChannelKey": 2},
        {"SalespersonKey": 63, "Name": "Leaver", "TeamKey": "MJ-EST-BB", "Status": "Left", "LeftMonth": "2026-06", "DistributionChannel": "Projects", "ChannelKey": 2},
        {"SalespersonKey": 54, "Name": "Director B2B", "TeamKey": None, "Status": "Active", "LeftMonth": None, "DistributionChannel": None, "ChannelKey": None},
        {"SalespersonKey": 42, "Name": "Director B2C", "TeamKey": None, "Status": "Active", "LeftMonth": None, "DistributionChannel": None, "ChannelKey": None},
    ])
    base = TEAMS.rename(columns={"Status": "TeamStatus"}).set_index("TeamKey")
    org_rows = pd.DataFrame([
        {**base.loc["TK-BEN-BC-03"].to_dict(), "TeamKey": "TK-BEN-BC-03", "TeamLeaderKey": None, "ManagerKey": None, "DirectorKey": 42,
         "ValidFrom": "2025-01", "ValidTo": "9999-12"},
        {**base.loc["MJ-EST-BB"].to_dict(), "TeamKey": "MJ-EST-BB", "TeamLeaderKey": None, "ManagerKey": 60, "DirectorKey": 54,
         "ValidFrom": "2025-01", "ValidTo": "9999-12"},
    ])
    with pd.ExcelWriter(inputs / "Sales_Target_Structure.xlsx") as w:
        people.to_excel(w, sheet_name="People", index=False)
        org_rows.to_excel(w, sheet_name="Org", index=False)
        ODOO_USERS.to_excel(w, sheet_name="OdooUsers", index=False)
        ODOO_TEAMS.to_excel(w, sheet_name="OdooTeams", index=False)
        CHANNEL.to_excel(w, sheet_name="channel", index=False)
        SEGMENT.to_excel(w, sheet_name="segment", index=False)
    rows = [(49, "TK-BEN-BC-03", "B2C", 3, 100.0), (60, "MJ-EST-BB", "B2B", 1, 200.0), (63, "MJ-EST-BB", "B2B", 1, 50.0)]
    pd.DataFrame([{"Year": YEAR, "Month": m, "TargetLevel": "Salesperson", "SalespersonKey": k, "SalesTeamKey": team, "SalesSegment": seg,
                   "CompanyKey": c, "Target_Revenue": v, "Target_Volume": 1.0}
                  for k, team, seg, c, v in rows for m in range(1, 7)]).to_excel(inputs / "sales_targets.xlsx", sheet_name="Targets", index=False)
    runner = Runner(REGISTRY, platform_engine, replace(platform_config, input_dir=inputs))
    runner._sources["odoo:default"] = FakeOdooSource()
    runner.run("core_dims", as_of=dt.date(2026, 10, 1), full_refresh=True, trigger_source="test")
    return platform_engine


def _q(engine, sql):
    with engine.connect() as conn:
        return [tuple(r) for r in conn.execute(text(sql))]


def test_core_dims_builds_the_hierarchy_from_the_structure_file(core):
    assert _q(core, "SELECT SalesTeamKey, ManagerKey, DirectorKey, ReportsToKey, ReportsToLevel FROM dim_sales_team_period ORDER BY 1") == [
        ("MJ-EST-BB", 60, 54, 60, "Manager"), ("TK-BEN-BC-03", None, 42, 42, "Director")]
    assert _q(core, "SELECT COUNT(*) FROM raw_excel_org") == [(2,)]
    assert _q(core, "SELECT SalespersonKey, status, SalesTeamKey, left_month FROM dim_salesperson WHERE SalespersonKey IN (54, 63) ORDER BY 1") == [
        (54, "Active", "-1", None), (63, "Left", "MJ-EST-BB", "2026-06")]
    # 54 and 42 are Active with no home team but direct teams: not flagged (an Org Manager / Director needs no team)
    assert _q(core, "SELECT status, failing_rows FROM etl_dq_result WHERE check_name = 'warn:salesperson_active_status_without_team'") == [
        ("pass", 0)]
    scope = _q(core, "SELECT PersonKey, RoleLevel, SUM(Target_Revenue), SUM(Own_Target_Revenue) FROM fact_sales_scope_targets "
                     "WHERE YearMonth LIKE '2026-%' GROUP BY 1, 2 ORDER BY 1, 2")
    assert scope == [(42, "Any", 600, 0), (42, "Director", 600, 0), (54, "Any", 1500, 0), (54, "Director", 1500, 0),
                     (60, "Any", 1500, 1200), (60, "Manager", 1500, 1200)]
    assert _q(core, "SELECT COUNT(*) FROM fact_salesperson_team_month") == [(18,)]
    assert _q(core, "SELECT MIN(YearMonth), MAX(YearMonth) FROM fact_org_month") == [("2025-01", max(dt.date.today().strftime("%Y-%m"), "2026-06"))]
