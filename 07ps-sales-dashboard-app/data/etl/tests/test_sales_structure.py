"""Sales_Target_Structure.xlsx as the one typed file (2026-11-30): Assignments drive People.TeamKey / Status / LeftMonth
and every target row's team / channel; Targets hold typed columns only; Director rows are generated; a run reads a
value-only copy and a generated sales_targets.xlsx (config.input_check.run_input_path)."""

from __future__ import annotations

import pandas as pd
import pytest

from config.input_check import run_input_path
from core import sales_structure as ss

PEOPLE = pd.DataFrame({
    "SalespersonKey": [33, 37, 25, 78, 54, 42],
    "Name": ["Hussian Makey", "Marwan Alabbar", "Firas Alshami", "Others", "Mustapha Shaddad", "Mohamed Eljhawi"],
    "TeamKey": ["formula"] * 6,  # formula columns of the workbook: never read
    "Status": ["formula"] * 6,
    "LeftMonth": [None] * 6,
    "DistributionChannel": ["Wholesales", "Projects", None, "Retail", None, "Retail"],
    "ChannelKey": [4, 2, None, 3, None, 3],
    "Seller": ["Yes", None, "Yes", "No", "Yes", "Yes"],
    "Notes": [None] * 6,
})
TEAM = dict(Company="Tika", CompanyKey=3, Territory=None, TeamStatus="Active", TeamLeaderKey=None, ManagerKey=None,
            ValidFrom="2025-01", ValidTo="9999-12", Notes=None)
ORG = pd.DataFrame([
    {**TEAM, "TeamKey": "TK-TRI-BC-02", "TeamName": "Tripoli 2", "City": "Tripoli", "Segment": "B2C", "SegmentKey": 2, "DirectorKey": 42},
    {**TEAM, "TeamKey": "TK-WST-BB", "TeamName": "West B2B", "City": None, "Segment": "B2B", "SegmentKey": 1, "DirectorKey": 54},
    {**TEAM, "TeamKey": "TK-EST-BB", "TeamName": "East B2B", "City": None, "Segment": "B2B", "SegmentKey": 1, "DirectorKey": 54},
])
ASSIGN = pd.DataFrame([
    (33, "TK-TRI-BC-02", "2025-01", "Join", "Yes", "Retail", None),
    (33, "TK-WST-BB", "2026-08", "Transfer", None, "Wholesales", None),
    (37, "TK-EST-BB", "2025-01", "Join", None, "Retail", None),
    (37, "TK-EST-BB", "2026-01", "Change", None, "Projects", None),
    (25, "TK-EST-BB", "2025-05", "Join", None, "Retail", None),
    (25, None, "2026-09", "Left", None, None, None),
    (78, "TK-TRI-BC-02", "2025-01", "Join", None, None, None),
], columns=ss.ASSIGN_TYPED)
TARGETS = pd.DataFrame([
    (2026, 7, 33, 100.0), (2026, 8, 33, 200.0), (2026, 7, 37, 50.0), (2026, 8, 37, 60.0), (2025, 12, 37, 10.0),
    (2026, 8, 25, 70.0),
], columns=["Year", "Month", "SalespersonKey", "Target_Revenue"]).assign(Target_Volume=1.0, ASP_LY=None, ASP_ThisYear=None,
                                                                          TargetLevel="Salesperson")
OTHER = {
    "OdooUsers": pd.DataFrame({"odoo_user_id": [99], "SalespersonKey": [33], "odoo_user_name": ["a"], "note": [None]}),
    "OdooTeams": pd.DataFrame({"odoo_team_id": [1], "SalesTeamKey": ["TK-WST-BB"], "odoo_team_name": ["x"], "note": [None]}),
    "channel": pd.DataFrame({"ChannelKey": [2, 3, 4], "DistributionChannel": ["Projects", "Retail", "Wholesales"]}),
    "segment": pd.DataFrame({"SegmentKey": [1, 2], "Segment": ["B2B", "B2C"]}),
}


def write(path, assign=ASSIGN, targets=TARGETS, people=PEOPLE):
    with pd.ExcelWriter(path) as xw:
        people.to_excel(xw, sheet_name="People", index=False)
        ORG.to_excel(xw, sheet_name="Org", index=False)
        assign.assign(VacantSeatKey=None).to_excel(xw, sheet_name="Assignments", index=False)
        targets.to_excel(xw, sheet_name="Targets", index=False)
        for name, df in OTHER.items():
            df.to_excel(xw, sheet_name=name, index=False)
    return path


@pytest.fixture
def book(tmp_path, monkeypatch):
    monkeypatch.setenv("ETL_STRUCTURE_CACHE_DIR", str(tmp_path / "cache"))
    return write(tmp_path / "Sales_Target_Structure.xlsx")


def test_people_team_status_and_left_month_come_from_assignments(book):
    p = ss.derive_people(ss.read(book), as_of="2026-11").set_index("SalespersonKey")
    assert p.loc[33, ["TeamKey", "Status", "LeftMonth"]].tolist() == ["TK-WST-BB", "Active", ""]
    assert p.loc[25, ["TeamKey", "Status", "LeftMonth"]].tolist() == ["TK-EST-BB", "Left", "2026-08"]  # keeps the last team
    assert p.loc[78, ["TeamKey", "Status"]].tolist() == ["TK-TRI-BC-02", "Inactive"]  # Seller = No
    assert p.loc[54, ["TeamKey", "Status"]].tolist() == ["", "Active"]  # a director without a team
    assert ss.derive_people(ss.read(book), as_of="2026-07").set_index("SalespersonKey").loc[33, "TeamKey"] == "TK-TRI-BC-02"


def test_target_rows_get_team_channel_and_org_columns_by_month(book):
    t = ss.build_targets(ss.read(book))
    assert list(t.columns) == ss.TARGET_COLS
    sp = t[t["TargetLevel"].eq("Salesperson")].set_index(["YearMonth", "SalespersonKey"])
    assert sp.loc[("2026-07", 33), ["SalesTeamKey", "SalesTeam", "City", "SalesSegment", "DistributionChannel"]].tolist() == \
        ["TK-TRI-BC-02", "Tripoli 2", "Tripoli", "B2C", "Retail"]
    assert sp.loc[("2026-08", 33), ["SalesTeamKey", "DistributionChannel", "Company", "CompanyKey"]].tolist() == \
        ["TK-WST-BB", "Wholesales", "Tika", 3]
    assert sp.loc[("2025-12", 37), "DistributionChannel"] == "Retail"  # before the Change row
    assert sp.loc[("2026-07", 37), "DistributionChannel"] == "Projects"
    assert sp.loc[("2026-08", 37), "Salesperson"] == "Marwan Alabbar"


def test_director_rows_are_generated_per_month_and_segment_from_2026(book):
    t = ss.build_targets(ss.read(book))
    d = t[t["TargetLevel"].eq("Director")].set_index(["YearMonth", "SalesSegment"])
    assert d.loc[("2026-08", "B2B"), ["SalespersonKey", "Target_Revenue", "SalesTeamKey", "CompanyKey"]].tolist() == [54, 330.0, "-1", -1]
    assert d.loc[("2026-07", "B2C"), ["SalespersonKey", "Target_Revenue"]].tolist() == [42, 100.0]
    assert not t[t["TargetLevel"].eq("Director") & t["Year"].eq(2025)].shape[0]  # none before DIRECTOR_ROWS_FROM


def test_checks_catch_target_after_left_no_assignment_two_rows_and_unapplied_target_follows(tmp_path):
    assign = pd.concat([ASSIGN, pd.DataFrame([(33, "TK-TRI-BC-02", "2026-11", "Transfer", "No", None, None),
                                              (37, "TK-WST-BB", "2026-01", "Transfer", None, None, None)], columns=ss.ASSIGN_TYPED)])
    targets = pd.concat([TARGETS, TARGETS.iloc[[0]].assign(Month=10, SalespersonKey=25),  # after Left
                         TARGETS.iloc[[0]].assign(Year=2024, SalespersonKey=37)])  # before the first assignment
    s = ss.read(write(tmp_path / "bad.xlsx", assign, targets))
    found = {name: details for name, level, details in ss.checks(s) if level == "ERROR"}
    assert "No target after Left" in found
    assert "Every target row has an assignment (a team) for its month" in found
    assert found["No person in two teams in the same month (one Assignments row per person per FromMonth)"] == ["37 2026-01: rows 5, 10"]
    assert "TargetFollows = No is applied (VacantSeatKey filled by structure_model.py build)" in found
    with pytest.raises(ss.StructureFileError):
        ss.materialize(tmp_path / "bad.xlsx", tmp_path / "cache")


def test_a_run_reads_the_value_copy_and_the_generated_targets(book):
    from etl_platform.sources.excel import ExcelSource
    from core import excel_inputs as xl
    from sales_pipeline.legacy_transform import Logger, TargetsLoader

    folder = book.parent
    structure, targets = run_input_path(folder, "Sales_Target_Structure.xlsx"), run_input_path(folder, "sales_targets.xlsx")
    assert structure != book and targets.parent == structure.parent
    people = ExcelSource(folder).read("Sales_Target_Structure.xlsx", xl.PEOPLE).set_index("SalespersonKey")
    assert people.loc[25, ["TeamKey", "Status", "LeftMonth"]].tolist() == ["TK-EST-BB", "Left", "2026-08"]
    loaded = TargetsLoader(Logger(enabled=False)).load(targets)
    assert len(loaded) == len(ss.build_targets(ss.read(book)))
    assert run_input_path(folder, "sales_targets.xlsx") == targets  # cached: same file, same month
    assert run_input_path(folder, "OffDays.xlsx") == folder / "OffDays.xlsx"


def test_without_assignments_the_files_are_read_as_they_are(tmp_path):
    PEOPLE.to_excel(tmp_path / "Sales_Target_Structure.xlsx", sheet_name="People", index=False)
    assert run_input_path(tmp_path, "Sales_Target_Structure.xlsx") == tmp_path / "Sales_Target_Structure.xlsx"
    assert run_input_path(tmp_path, "sales_targets.xlsx") == tmp_path / "sales_targets.xlsx"


def test_an_upload_with_errors_is_refused(tmp_path, monkeypatch):
    from api import input_files

    monkeypatch.setenv("ETL_STRUCTURE_CACHE_DIR", str(tmp_path / "cache"))
    targets = pd.concat([TARGETS, TARGETS.iloc[[0]].assign(Month=10, SalespersonKey=25)])
    with pytest.raises(input_files.UploadRejected) as err:
        input_files._parse_structure(write(tmp_path / "bad.xlsx", targets=targets))
    assert any("No target after Left" in p for p in err.value.problems)
    counts = input_files._parse_structure(write(tmp_path / "good.xlsx"))
    assert counts["rows"] == len(ss.build_targets(ss.read(tmp_path / "good.xlsx")))
