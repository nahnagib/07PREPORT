"""Sales_Target_Structure.xlsx as the org file (2026-11-29): People + Org (one row per team per validity period) read
into the same raw_excel_* rows as SalesTeam.xlsx, the team row valid this month, Status Left, and the legacy reader."""

from __future__ import annotations

import logging
from pathlib import Path

import pandas as pd
import pytest

from core import excel_inputs as xl
from core.transforms import org
from etl_platform.sources.excel import ExcelSchemaError, ExcelSource
from sales_pipeline.legacy_transform import SalesOrgRepository

PEOPLE = pd.DataFrame({
    "SalespersonKey": [34, 54, 25, 11, 9002],
    "Name": ["Ibrahim Garguom", "Mustapha Shaddad", "Firas Alshami", "Ahmed Layas", "Salers Person 3"],
    "TeamKey": ["TK-WST-BB", None, "TK-EST-BB", "BMH-ALL-02", "\tTK-BEN-BC-05"],
    "Status": ["Active", "Active", "Left", "Inactive", "Active"],
    "LeftMonth": [None, None, "2026-08", None, None],
    "DistributionChannel": ["Projects", None, "Wholesales", None, "Retail"],
    "ChannelKey": [2, None, 4, None, 3],
    "Notes": [None, "B2B Director", None, None, "Vacant seat"],
    "RowCheck": ["OK"] * 5,  # a formula column of the workbook: ignored
})
TEAM = dict(Company="Tika", CompanyKey=3, City=None, Territory="West", Segment="B2B", SegmentKey=1, TeamStatus="Active",
            TeamLeaderKey=None, DirectorKey=54, Notes=None)
ORG = pd.DataFrame([
    {**TEAM, "TeamKey": "TK-WST-BB", "TeamName": "old name", "ManagerKey": 37, "ValidFrom": "2025-01", "ValidTo": "2025-12"},
    {**TEAM, "TeamKey": "TK-WST-BB", "TeamName": "مبيعات طرابلس B2B", "ManagerKey": 34, "ValidFrom": "2026-01", "ValidTo": "9999-12"},
    {**TEAM, "TeamKey": "TK-EST-BB", "TeamName": "East", "Territory": "East", "ManagerKey": 37, "ValidFrom": "2025-01", "ValidTo": "9999-12"},
    {**TEAM, "TeamKey": "BMH-ALL-02", "TeamName": "Back office", "Segment": "Backoffice", "SegmentKey": 3, "DirectorKey": None,
     "ManagerKey": None, "ValidFrom": "2025-01", "ValidTo": "2025-06"},
    {**TEAM, "TeamKey": "TK-BEN-BC-05", "TeamName": "Tripoli Road", "Segment": "B2C", "SegmentKey": 2, "DirectorKey": 42,
     "ManagerKey": None, "ValidFrom": "2025-01", "ValidTo": "9999-12"},
])
OTHER = {
    "OdooUsers": pd.DataFrame({"odoo_user_id": [99, 134], "SalespersonKey": [34, 54], "odoo_user_name": ["a", "b"], "note": [None, None]}),
    "OdooTeams": pd.DataFrame({"odoo_team_id": [21], "SalesTeamKey": ["TK-WST-BB"], "odoo_team_name": ["x"], "note": [None]}),
    "channel": pd.DataFrame({"ChannelKey": [2, 3, 4], "DistributionChannel": ["Projects", "Retail", "Wholesales"]}),
    "segment": pd.DataFrame({"SegmentKey": [1, 2, 3], "Segment": ["B2B", "B2C", "Backoffice"]}),
}


def _write(folder: Path, people: pd.DataFrame = PEOPLE, org_rows: pd.DataFrame = ORG) -> Path:
    path = folder / xl.STRUCTURE_FILE
    with pd.ExcelWriter(path) as w:
        people.to_excel(w, sheet_name="People", index=False)
        org_rows.to_excel(w, sheet_name="Org", index=False)
        for name, frame in OTHER.items():
            frame.to_excel(w, sheet_name=name, index=False)
    return path


def _spec(table: str) -> xl.ExcelInput:
    return next(s for s in xl.INPUTS if s.table == table)


def test_current_org_rows_takes_the_row_valid_this_month_else_the_latest():
    now = org.current_org_rows(ORG, "2026-11")
    assert now["TeamKey"].tolist() == ["TK-WST-BB", "TK-EST-BB", "BMH-ALL-02", "TK-BEN-BC-05"]
    assert now.set_index("TeamKey").loc["TK-WST-BB", "ManagerKey"] == 34
    assert now.set_index("TeamKey").loc["BMH-ALL-02", "ValidTo"] == "2025-06"  # ended team: its latest row
    assert org.current_org_rows(ORG, "2025-07").set_index("TeamKey").loc["TK-WST-BB", "TeamName"] == "old name"
    dated = ORG.assign(ValidFrom=pd.to_datetime(ORG["ValidFrom"]))  # Excel turned the text into a date
    assert org.current_org_rows(dated, "2026-11").set_index("TeamKey").loc["TK-WST-BB", "ManagerKey"] == 34


def test_structure_file_is_preferred_and_fills_the_salesteam_raw_tables(tmp_path, monkeypatch):
    source = ExcelSource(tmp_path)
    assert xl.org_file(source) == xl.ORG_FILE  # nothing there yet: SalesTeam.xlsx
    _write(tmp_path)
    assert xl.org_file(source) == xl.STRUCTURE_FILE
    monkeypatch.setattr(xl, "this_month", lambda: "2026-11")
    team = xl.read_input(source, _spec("raw_excel_sales_team"))
    assert list(team.columns) == [c.name for c in xl.SALES_TEAM.columns] + ["_excel_row"]
    assert team["TeamKey"].tolist() == ["TK-WST-BB", "TK-EST-BB", "BMH-ALL-02", "TK-BEN-BC-05"]
    assert team.set_index("TeamKey").loc["TK-WST-BB", ["TeamName", "Status", "_excel_row"]].tolist() == ["مبيعات طرابلس B2B", "Active", 3]
    people = xl.read_input(source, _spec("raw_excel_salesperson"))
    assert list(people.columns) == [c.name for c in xl.SALESPERSON.columns] + ["LeftMonth", "_excel_row"]
    assert people.set_index("SalespersonKey").loc[25, "LeftMonth"] == "2026-08"
    assert people.set_index("SalespersonKey").loc[9002, "TeamKey"] == "TK-BEN-BC-05"  # the tab is stripped
    assert xl.read_input(source, _spec("raw_excel_odoo_users"))["SalespersonKey"].tolist() == [34, 54]


def test_left_keeps_team_and_channel_and_needs_a_left_month(tmp_path):
    _write(tmp_path)
    people = xl.read_input(ExcelSource(tmp_path), _spec("raw_excel_salesperson"))
    dim = org.build_salespeople(org.normalize_org(people, ORG.rename(columns={"TeamStatus": "Status"}), OTHER["OdooUsers"],
                                                  OTHER["channel"], OTHER["segment"])[0]).set_index("SalespersonKey")
    assert dim.loc[25, ["status", "SalesTeamKey", "ChannelKey", "left_month"]].tolist() == ["Left", "TK-EST-BB", 4, "2026-08"]
    assert dim.loc[34, ["status", "SalesTeamKey"]].tolist() == ["Active", "TK-WST-BB"]
    assert dim.loc[11, "SalesTeamKey"] == "-1"  # Inactive: never a person's team
    _write(tmp_path, people=PEOPLE.assign(LeftMonth=None))
    with pytest.raises(ExcelSchemaError, match="Left needs a LeftMonth"):
        xl.read_input(ExcelSource(tmp_path), _spec("raw_excel_salesperson"))


def test_legacy_reader_uses_the_current_org_row_and_skips_people_without_a_team(tmp_path):
    path = _write(tmp_path)
    maps = SalesOrgRepository(logging.getLogger("test")).load(path)
    assert maps.teamkey_to_meta["TK-WST-BB"]["team_name"] == "مبيعات طرابلس B2B"
    assert maps.teamkey_to_meta["TK-WST-BB"]["status"] == "Active"
    assert "Mustapha Shaddad" not in maps.person_to_teamkey  # Active director without a home team
    assert maps.person_to_teamkey["Firas Alshami"] == "TK-EST-BB"  # Left keeps the last team (past documents)
    assert "Firas Alshami" not in set(maps.people_active["Salesperson"])  # but is not a current person
    assert maps.person_to_teamkey["Ibrahim Garguom"] == "TK-WST-BB"
