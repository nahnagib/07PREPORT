"""
structure_model.py -- builds and maintains Sales_Target_Structure.xlsx, the ONE file for sales people, teams, who
owns which team (Salesperson -> Team Leader -> Manager -> Director) and the monthly targets (2026-11-30). Every fact
is typed in exactly one place; sales_targets.xlsx is generated from it.

Usage (close the workbook in Excel first; the previous file is copied to Input/_backup)
  python structure_model.py build <Sales_Target_Structure.xlsx>
      Keeps every row you typed (People, Org, Assignments, Targets, OdooUsers, OdooTeams, channel, segment), applies
      TargetFollows = No rows (vacant seat + its targets), rebuilds the formulas and the read-only sheets
      (Org_View, Targets_By_Person, Role_View, Target_Months, Checks, README).
  python structure_model.py export <Sales_Target_Structure.xlsx> <sales_targets.xlsx>
      Writes sales_targets.xlsx (the 19-column layout the ETL always read) from Targets + Assignments + People + Org,
      with the generated Director rows. A GENERATED file: never edit it. The ETL builds the same table itself from the
      structure file (core.sales_structure), so only the structure file is uploaded.
  python structure_model.py compare <new sales_targets.xlsx> <reference sales_targets.xlsx>
      Cell-by-cell comparison on (Year, Month, TargetLevel, SalespersonKey); exit code 1 when an amount, key, team or
      channel differs.
  python structure_model.py check <Sales_Target_Structure.xlsx>
      Prints every check and the target scopes per director / manager / team leader. Exit code 1 on an ERROR.
  python structure_model.py migrate-assignments <sales_targets.xlsx> <Sales_Target_Structure.xlsx>
      One-off (2026-11-30): pre-fills Assignments (each person's team / channel changes by month in sales_targets.xlsx,
      People for the rest), moves the Salesperson target rows into the Targets sheet and People.Status into Seller.

Sheets you edit: People (SalespersonKey, Name, DistributionChannel, ChannelKey, Seller, Notes), Org, Assignments,
Targets (Year, Month, SalespersonKey, amounts, TargetLevel). Grey cells are formulas or filled by this script.

Rules (see the README sheet and core.sales_structure)
  * Team membership lives only in Assignments: a person's team for a month = their latest row with FromMonth <= that
    month. Left: FromMonth = the first month the person is gone (LeftMonth = FromMonth - 1).
  * People.TeamKey / Status / LeftMonth are derived: Status = Left after a Left row, else Inactive when Seller = No,
    else Active. Inactive = not a salesperson: their Odoo sales still count in company and channel totals.
  * A target row's team, company, city, segment and channel come from Assignments + Org; Director rows are generated.
  * Roll-up: a team reports to its Team Leader; no leader -> its Manager; no manager -> its Director.
  * Org: one row per team per validity period (ValidFrom..ValidTo, YYYY-MM, both inclusive).
  * SalespersonKey is the person key everywhere. Vacant seats (SalespersonKey 9001+) never hold a role or an Odoo user.
"""
from __future__ import annotations

import shutil
import sys
from datetime import datetime
from pathlib import Path

import pandas as pd
from openpyxl import Workbook, load_workbook
from openpyxl.comments import Comment
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Font, PatternFill, Protection
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

# the shared model: the ETL reads the file with the same code
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "07ps-sales-dashboard-app" / "data" / "etl" / "src"))
from core import sales_structure as ss  # noqa: E402

VACANT_MIN_KEY = ss.VACANT_MIN_KEY
OPEN_END = "9999-12"
DEFAULT_FROM = "2025-01"
MAX_ROWS = 500  # formula / validation range of People, Org, Assignments
MAX_TARGET_ROWS = 2000  # formula / validation range of Targets
STATUSES = ("Active", "Inactive", "Left")
FOLLOWS_SALESPERSON = "SALESPERSON"

PEOPLE_INPUT = ["SalespersonKey", "Name", "TeamKey", "Status", "LeftMonth", "DistributionChannel", "ChannelKey", "Notes"]
PEOPLE_TYPED = ["SalespersonKey", "Name", "DistributionChannel", "ChannelKey", "Seller", "Notes"]
# TeamKey / Status / LeftMonth stay in columns C-E (the Org formulas read People!$D / $E)
PEOPLE_COLS = ["SalespersonKey", "Name", "TeamKey", "Status", "LeftMonth", "DistributionChannel", "ChannelKey", "Seller", "Notes",
               "RowCheck", "_Issues", "_Warn", "_LatestTargetTeam", "_LastSeq", "_LastEvent", "_SeatSeq"]
ASSIGN_SHEET_COLS = ["SalespersonKey", "Name", "SalesTeamKey", "FromMonth", "Event", "TargetFollows", "Channel", "Notes",
                     "VacantSeatKey", "RowCheck", "_Issues", "_Seq", "_Id", "_Chan"]
ASSIGN_INPUT = ["SalespersonKey", "SalesTeamKey", "FromMonth", "Event", "TargetFollows", "Channel", "Notes"]
TARGET_SHEET_COLS = ["Year", "Month", "SalespersonKey", "Target_Revenue", "Target_Volume", "ASP_LY", "ASP_ThisYear", "TargetLevel",
                     "Salesperson", "YearMonth", "TargetDate", "SalesTeamKey", "SalesTeam", "Company", "CompanyKey", "City",
                     "SalesSegment", "DistributionChannel", "RowCheck", "_Seq", "_ASeq", "_Event", "_OrgRow"]
ORG_INPUT = ["TeamKey", "TeamName", "Company", "CompanyKey", "City", "Territory", "Segment", "SegmentKey", "TeamStatus",
             "TeamLeaderKey", "ManagerKey", "DirectorKey", "ValidFrom", "ValidTo", "Notes"]
ORG_COLS = ["TeamKey", "TeamName", "Company", "CompanyKey", "City", "Territory", "Segment", "SegmentKey", "TeamStatus",
            "TeamLeaderKey", "TeamLeaderName", "ManagerKey", "ManagerName", "DirectorKey", "DirectorName",
            "ReportsToKey", "ReportsToLevel", "ValidFrom", "ValidTo", "Notes", "RowCheck", "_Issues", "_LeftRoles", "_HasTargets"]
ROLE_COLS = [("TeamLeaderKey", "Team Leader"), ("ManagerKey", "Manager"), ("DirectorKey", "Director")]
# copied as they are (same sheets and columns as SalesTeam.xlsx)
PASSTHROUGH = {"OdooUsers": ["odoo_user_id", "SalespersonKey", "odoo_user_name", "note"],
               "OdooTeams": ["odoo_team_id", "SalesTeamKey", "odoo_team_name", "note"],
               "channel": ["ChannelKey", "DistributionChannel"],
               "segment": ["SegmentKey", "Segment"]}

HEADER_FILL = PatternFill("solid", fgColor="1F4E78")
INPUT_FILL = PatternFill("solid", fgColor="FFF2CC")     # cells you edit
FORMULA_FILL = PatternFill("solid", fgColor="EDEDED")   # formulas, do not type
HEADER_FONT = Font(bold=True, color="FFFFFF")
RED_FILL = PatternFill("solid", fgColor="F8CBAD")
GREEN_FILL = PatternFill("solid", fgColor="C6EFCE")
AMBER_FILL = PatternFill("solid", fgColor="FFEB9C")


# ----------------------------------------------------------------------------------------------- small helpers
def _key(v):
    """An int key or None (blank / text that is not a number)."""
    if v is None or (isinstance(v, float) and pd.isna(v)) or (isinstance(v, str) and not v.strip()):
        return None
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return None


def _text(v) -> str:
    return "" if v is None or (isinstance(v, float) and pd.isna(v)) or v is pd.NA else str(v).strip()


def _ym(v) -> str:
    """YYYY-MM from text, an Excel date or a datetime. '' when blank, the raw text when it can't be read."""
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return ""
    if isinstance(v, (datetime, pd.Timestamp)):
        return f"{v.year:04d}-{v.month:02d}"
    s = str(v).strip()
    if len(s) >= 7 and s[4] in "-/" and s[:4].isdigit() and s[5:7].isdigit():
        return f"{s[:4]}-{s[5:7]}"
    return s


def _valid_ym(s: str) -> bool:
    return len(s) == 7 and s[4] == "-" and s[:4].isdigit() and s[5:].isdigit() and 1 <= int(s[5:]) <= 12


def _this_month() -> str:
    return f"{datetime.now():%Y-%m}"


# ----------------------------------------------------------------------------------------------- reading
def read_targets(path: str) -> pd.DataFrame:
    """Rows of sales_targets.xlsx with a clean YearMonth (from Year and Month)."""
    t = pd.read_excel(path, sheet_name="Targets")
    t = t[t["Year"].notna() & t["Month"].notna()].copy()
    t["YearMonth"] = t["Year"].astype(int).astype(str) + "-" + t["Month"].astype(int).astype(str).str.zfill(2)
    t["SalesTeamKey"] = t["SalesTeamKey"].map(_text)
    t["Level"] = t["TargetLevel"].map(_text).str.lower()
    return t


def salesperson_targets(t: pd.DataFrame) -> pd.DataFrame:
    s = t[t["Level"].eq("salesperson") & t["SalespersonKey"].notna()].copy()
    s["SalespersonKey"] = s["SalespersonKey"].astype(int)
    return s


def _sheet_rows(ws, cols: list[str], keycols: list[str]) -> pd.DataFrame:
    header = [_text(c.value) for c in ws[1]]
    rows = []
    for r in ws.iter_rows(min_row=2, values_only=True):
        rec = {h: r[i] for i, h in enumerate(header) if h and i < len(r)}
        if all(_text(rec.get(c)) == "" for c in keycols):
            continue
        rows.append({c: rec.get(c) for c in cols})
    return pd.DataFrame(rows, columns=cols)


def read_structure(path: str) -> dict[str, pd.DataFrame]:
    """The edited sheets, as typed. One-file layout (Assignments + Targets): People.TeamKey / Status / LeftMonth are
    derived (core.sales_structure). The earlier layout (typed People.TeamKey / Status / LeftMonth, no Assignments) is
    read as it is, for migrate-assignments."""
    wb = load_workbook(path, data_only=False)
    if "Org" not in wb.sheetnames:
        raise SystemExit(f"{path} has the earlier People + Teams layout: not supported any more.")
    if "Assignments" not in wb.sheetnames:
        out = {"People": _sheet_rows(wb["People"], PEOPLE_INPUT, ["SalespersonKey", "Name"])}
    else:
        typed = ss.read(path)
        people = ss.derive_people(typed)
        out = {"People": people[PEOPLE_INPUT + ["Seller"]].copy(), "Assignments": typed["Assignments"], "Targets": typed["Targets"]}
    out["Org"] = _sheet_rows(wb["Org"], ORG_INPUT, ["TeamKey", "TeamName"])
    for name, cols in PASSTHROUGH.items():
        out[name] = _sheet_rows(wb[name], cols, cols[:1])
    return _normalize(out)


def model_sheets(s: dict[str, pd.DataFrame]) -> dict[str, pd.DataFrame]:
    """The sheets in the shape core.sales_structure expects."""
    p = s["People"]
    people = pd.DataFrame({"SalespersonKey": ss.keys(p["SalespersonKey"]), "Name": p["Name"], "Seller": p["Seller"],
                           "DistributionChannel": p["DistributionChannel"], "ChannelKey": ss.keys(p["ChannelKey"]), "Notes": p["Notes"]})
    org = s["Org"].copy()
    for c in ("CompanyKey", "SegmentKey", "TeamLeaderKey", "ManagerKey", "DirectorKey"):
        org[c] = ss.keys(org[c])
    return {"People": people, "Org": org, "Assignments": s["Assignments"], "Targets": s["Targets"],
            "channel": s["channel"], "segment": s["segment"], "OdooUsers": s["OdooUsers"], "OdooTeams": s["OdooTeams"]}


def targets_frame(s: dict[str, pd.DataFrame]) -> pd.DataFrame:
    """The generated sales_targets rows (Director rows included) in the shape read_targets gives. Rows without a team
    are kept (no team), so the views still build while Checks shows the error."""
    t = ss.build_targets(model_sheets(s), strict=False)
    t["YearMonth"] = t["Year"].astype(int).astype(str) + "-" + t["Month"].astype(int).astype(str).str.zfill(2)
    t["SalesTeamKey"] = t["SalesTeamKey"].map(_text)
    t["Level"] = t["TargetLevel"].map(_text).str.lower()
    return t


# ----------------------------------------------------------------------------------------------- one-off pre-fill
def migrate_assignments(t: pd.DataFrame, s: dict[str, pd.DataFrame]) -> dict[str, pd.DataFrame]:
    """Earlier layout + sales_targets.xlsx -> Assignments, Targets and People.Seller, with nothing changed in the numbers:
    each person's (team, channel) changes by month in the Salesperson target rows become Join / Transfer / Change rows;
    people without targets join their People.TeamKey in 2025-01 (or in their LeftMonth when earlier); Left people get a
    Left row the month after LeftMonth. Stops when the derived People.TeamKey / Status / LeftMonth would change."""
    p = s["People"]
    sp = salesperson_targets(t).sort_values("YearMonth", kind="stable")
    rows = []
    for r in p.sort_values("SalespersonKey").itertuples():
        k = int(r.SalespersonKey)
        x = sp[sp["SalespersonKey"].eq(k)]
        if len(x):
            prev = None
            for month, g in x.groupby("YearMonth"):
                cur = (g["SalesTeamKey"].iloc[0], _text(g["DistributionChannel"].iloc[0]))
                if prev is None:
                    rows.append((k, cur[0], month, "Join", "Yes", cur[1], "pre-filled from sales_targets.xlsx"))
                elif cur[0] != prev[0]:
                    rows.append((k, cur[0], month, "Transfer", "Yes", cur[1] if cur[1] != prev[1] else "", "pre-filled from sales_targets.xlsx"))
                elif cur[1] != prev[1]:
                    rows.append((k, cur[0], month, "Change", "Yes", cur[1], "pre-filled: channel change in sales_targets.xlsx"))
                prev = cur
        elif r.TeamKey:
            start = min(DEFAULT_FROM, r.LeftMonth) if r.Status == "Left" and r.LeftMonth else DEFAULT_FROM
            rows.append((k, r.TeamKey, start, "Join", "Yes", "", "pre-filled from People (start month unknown)"))
        if r.Status == "Left":
            rows.append((k, "", ss.add_months(r.LeftMonth, 1), "Left", "Yes", "", "pre-filled from People.LeftMonth"))
    a = pd.DataFrame(rows, columns=ss.ASSIGN_TYPED)
    a["SalespersonKey"] = ss.keys(a["SalespersonKey"])
    a["VacantSeatKey"] = None
    a["SheetRow"] = range(2, len(a) + 2)
    x = t[t["Level"].eq("salesperson")]
    targets = pd.DataFrame({"Year": ss.keys(x["Year"]), "Month": ss.keys(x["Month"]), "SalespersonKey": ss.keys(x["SalespersonKey"]),
                            **{c: x[c] for c in ("Target_Revenue", "Target_Volume", "ASP_LY", "ASP_ThisYear")},
                            "TargetLevel": x["TargetLevel"].map(_text)}).reset_index(drop=True)
    targets["SheetRow"] = range(2, len(targets) + 2)
    out = dict(s)
    out["People"] = p.assign(Seller=p["Status"].map(lambda v: "No" if v == "Inactive" else "Yes"))
    out["Assignments"], out["Targets"] = a, targets
    derived = ss.derive_people(model_sheets(out))
    for c in ("TeamKey", "Status", "LeftMonth"):
        differ = [f"{k}: {x!r} -> {y!r}" for k, x, y in zip(p["SalespersonKey"], p[c], derived[c]) if _text(x) != _text(y)]
        if differ:
            raise SystemExit(f"pre-fill would change People.{c}: {differ}")
    return out


# ----------------------------------------------------------------------------------------------- TargetFollows = No
def apply_target_follows(s: dict[str, pd.DataFrame]) -> tuple[dict[str, pd.DataFrame], list[str]]:
    """Each Transfer / Left row with TargetFollows = No and no VacantSeatKey yet: a new vacant seat (next 9001+ key)
    joins the person's old team from FromMonth, and the person's target rows from FromMonth on move to that seat. The
    person starts with no target in the new team. Running build again changes nothing (VacantSeatKey is set)."""
    s = {k: (v.copy() if isinstance(v, pd.DataFrame) else v) for k, v in s.items()}
    notes = []
    while True:
        a, p, t = s["Assignments"], s["People"], s["Targets"]
        todo = a[a["TargetFollows"].eq("No") & a["Event"].isin(["Transfer", "Left"]) & a["VacantSeatKey"].map(lambda v: v is None)]
        if todo.empty:
            break
        i = todo.index[0]
        r = a.loc[i]
        model = model_sheets(s)
        tl = ss.timeline(model["Assignments"], model["People"])
        before = ss.at_month(tl, r["SalespersonKey"], ss.add_months(r["FromMonth"], -1))
        if before is None or not before["Team"]:
            raise SystemExit(f"Assignments row {r['SheetRow']}: TargetFollows = No but {r['SalespersonKey']} has no team before {r['FromMonth']}")
        used = [k for k in ss.keys(p["SalespersonKey"]) if k is not None and k >= VACANT_MIN_KEY]
        seat = max(used, default=VACANT_MIN_KEY - 1) + 1
        name = dict(zip(p["SalespersonKey"], p["Name"])).get(r["SalespersonKey"], "?")
        channel = before["EffChannel"]
        channel_key = next((ss.key(k) for k, c in zip(s["channel"]["ChannelKey"], s["channel"]["DistributionChannel"]) if _text(c) == channel), None)
        seat_row = {"SalespersonKey": seat, "Name": f"Vacant seat {seat} ({before['Team']})", "TeamKey": before["Team"], "Status": "Active",
                    "LeftMonth": "", "DistributionChannel": channel, "ChannelKey": channel_key, "Seller": "Yes",
                    "Notes": f"Vacant seat: targets of {name} ({r['SalespersonKey']}) from {r['FromMonth']} (TargetFollows = No, {datetime.now():%Y-%m-%d})"}
        join = {"SalespersonKey": seat, "SalesTeamKey": before["Team"], "FromMonth": r["FromMonth"], "Event": "Join", "TargetFollows": "Yes",
                "Channel": channel, "Notes": f"vacant seat for the targets of {name}", "VacantSeatKey": None, "SheetRow": int(a["SheetRow"].max()) + 1}
        a = a.copy()
        a.at[i, "VacantSeatKey"] = seat
        month = [f"{y:04d}-{m:02d}" if y is not None and m is not None else "" for y, m in zip(t["Year"], t["Month"])]
        moved = t["SalespersonKey"].eq(r["SalespersonKey"]) & pd.Series(month, index=t.index).ge(r["FromMonth"])
        t = t.copy()
        t.loc[moved, "SalespersonKey"] = seat
        s["People"] = pd.concat([p.astype(object), pd.DataFrame([seat_row]).astype(object)], ignore_index=True)
        s["Assignments"] = pd.concat([a.astype(object), pd.DataFrame([join]).astype(object)], ignore_index=True)
        s["Targets"] = t
        notes.append(f"{name} ({r['SalespersonKey']}) {r['Event']} {r['FromMonth']}: vacant seat {seat} in {before['Team']}, "
                     f"{int(moved.sum())} target rows moved to it")
    return s, notes


def _normalize(s: dict[str, pd.DataFrame]) -> dict[str, pd.DataFrame]:
    p, o = s["People"].copy(), s["Org"].copy()
    p["SalespersonKey"] = p["SalespersonKey"].map(_key)
    p["ChannelKey"] = p["ChannelKey"].map(_key)
    for c in ("Name", "TeamKey", "Status", "DistributionChannel", "Notes"):
        p[c] = p[c].map(_text)
    p["LeftMonth"] = p["LeftMonth"].map(_ym)
    for c in ("CompanyKey", "SegmentKey", "TeamLeaderKey", "ManagerKey", "DirectorKey"):
        o[c] = o[c].map(_key)
    for c in ("TeamKey", "TeamName", "Company", "City", "Territory", "Segment", "TeamStatus", "Notes"):
        o[c] = o[c].map(_text)
    for c in ("ValidFrom", "ValidTo"):
        o[c] = o[c].map(_ym)
    s = dict(s)
    s["People"], s["Org"] = p, o
    return s


# ----------------------------------------------------------------------------------------------- the model
def reports_to(r) -> int | None:
    for col in ("TeamLeaderKey", "ManagerKey", "DirectorKey"):
        v = r[col]
        if v is not None and not pd.isna(v):
            return int(v)
    return None


def current_rows(org: pd.DataFrame, as_of: str) -> pd.DataFrame:
    """Per team the row valid in month ``as_of``, else its latest row (the same rule as the ETL's dim_sales_team)."""
    out = []
    for _, g in org.groupby("TeamKey", sort=False):
        now = g[(g["ValidFrom"] <= as_of) & (g["ValidTo"] >= as_of)]
        out.append(now.iloc[0] if len(now) else g.sort_values(["ValidFrom", "ValidTo"]).iloc[-1])
    return pd.DataFrame(out).reset_index(drop=True)


def _valid_org(org: pd.DataFrame) -> pd.DataFrame:
    return org[org["ValidFrom"].map(_valid_ym) & org["ValidTo"].map(_valid_ym)]


def org_month(t: pd.DataFrame, org: pd.DataFrame) -> pd.DataFrame:
    """YearMonth x SalesTeamKey -> roles, for every team-month that has Salesperson targets."""
    s = salesperson_targets(t)
    tm = s[s["SalesTeamKey"].ne("")][["SalesTeamKey", "YearMonth"]].drop_duplicates()
    m = tm.merge(_valid_org(org).rename(columns={"TeamKey": "SalesTeamKey"}), on="SalesTeamKey", how="left")
    m = m[(m["ValidFrom"] <= m["YearMonth"]) & (m["ValidTo"] >= m["YearMonth"])]
    m = m.assign(ReportsToKey=m.apply(reports_to, axis=1))
    return m[["YearMonth", "SalesTeamKey", "TeamLeaderKey", "ManagerKey", "DirectorKey", "ReportsToKey"]]


def scope_targets(t: pd.DataFrame, org: pd.DataFrame, year: int) -> pd.DataFrame:
    """Per person and level: scope target (each team once per person), own quota inside the scope, team excl. own."""
    s = salesperson_targets(t)
    s = s[s["SalesTeamKey"].ne("") & s["Year"].eq(year)]
    om = org_month(t, org)
    rows = []
    for col, role in ROLE_COLS:
        x = om[om[col].notna()].assign(PersonKey=lambda d, c=col: d[c].astype(int))[["YearMonth", "SalesTeamKey", "PersonKey"]]
        j = s.merge(x, on=["YearMonth", "SalesTeamKey"])
        j["own"] = j["SalespersonKey"].eq(j["PersonKey"]) * j["Target_Revenue"]
        g = j.groupby("PersonKey").agg(Scope=("Target_Revenue", "sum"), OwnQuota=("own", "sum"),
                                       Teams=("SalesTeamKey", "nunique")).reset_index()
        g["Role"] = role
        rows.append(g)
    out = pd.concat(rows, ignore_index=True)
    out["Team_ExclOwn"] = out["Scope"] - out["OwnQuota"]
    return out[["Role", "PersonKey", "Teams", "OwnQuota", "Team_ExclOwn", "Scope"]]


def role_view(people: pd.DataFrame, org: pd.DataFrame) -> pd.DataFrame:
    names = dict(zip(people["SalespersonKey"], people["Name"]))
    rows = []
    for _, r in org.iterrows():
        seen = set()
        for col, role in ROLE_COLS:
            k = r[col]
            if k is None or pd.isna(k):
                continue
            k = int(k)
            rows.append({"SalespersonKey": k, "Name": names.get(k, "?? not in People"), "Role": role,
                         "TeamKey": r["TeamKey"], "TeamName": r["TeamName"],
                         "ReportsHere": "Yes" if reports_to(r) == k and k not in seen else "",
                         "ValidFrom": r["ValidFrom"], "ValidTo": r["ValidTo"]})
            seen.add(k)
    order = {"Director": 0, "Manager": 1, "Team Leader": 2}
    v = pd.DataFrame(rows, columns=["SalespersonKey", "Name", "Role", "TeamKey", "TeamName", "ReportsHere", "ValidFrom", "ValidTo"])
    return v.sort_values(["Role", "Name", "TeamKey", "ValidFrom"], key=lambda c: c.map(order) if c.name == "Role" else c)


def latest_target_team(t: pd.DataFrame) -> dict[int, str]:
    s = salesperson_targets(t).sort_values("YearMonth")
    return {int(k): v for k, v in s.groupby("SalespersonKey")["SalesTeamKey"].last().items()}


def role_holders(org: pd.DataFrame, cols=("ManagerKey", "DirectorKey")) -> set[int]:
    return {int(v) for c in cols for v in org[c] if v is not None and not pd.isna(v)}


def run_checks(t: pd.DataFrame, s: dict[str, pd.DataFrame]) -> list[tuple[str, str, list[str]]]:
    """[(check, OK / ERROR / WARNING, details)] -- the same rules as the Checks sheet."""
    people, org = s["People"], s["Org"]
    out = []
    add = lambda name, level, details: out.append((name, level if details else "OK", details))
    keys = people["SalespersonKey"].dropna().astype(int)
    known = set(keys)
    status = dict(zip(people["SalespersonKey"], people["Status"]))
    left_month = dict(zip(people["SalespersonKey"], people["LeftMonth"]))
    org_keys = set(org["TeamKey"])
    channels = {_key(k): _text(v) for k, v in zip(s["channel"]["ChannelKey"], s["channel"]["DistributionChannel"])}
    segments = {_key(k): _text(v) for k, v in zip(s["segment"]["SegmentKey"], s["segment"]["Segment"])}
    sp = salesperson_targets(t)
    target_teams = set(sp["SalesTeamKey"]) - {""}
    managers_directors = role_holders(org)

    # People
    add("SalespersonKey is unique in People", "ERROR", [str(k) for k in sorted(set(keys[keys.duplicated()]))])
    add("Status is Active, Inactive or Left", "ERROR",
        [f"{int(r.SalespersonKey)} {r.Name}: {r.Status or '(blank)'}" for r in people.itertuples() if r.Status not in STATUSES])
    add("Left has a LeftMonth (YYYY-MM)", "ERROR",
        [f"{int(r.SalespersonKey)} {r.Name}" for r in people.itertuples() if r.Status == "Left" and not _valid_ym(r.LeftMonth)])
    add("Home TeamKey exists in Org", "ERROR",
        [f"{int(r.SalespersonKey)} {r.Name}: {r.TeamKey}" for r in people.itertuples() if r.TeamKey and r.TeamKey not in org_keys])
    add("Active people have a home team (managers and directors exempt)", "ERROR",
        [f"{int(r.SalespersonKey)} {r.Name}" for r in people.itertuples()
         if r.Status == "Active" and not r.TeamKey and int(r.SalespersonKey) not in managers_directors])
    add("ChannelKey is in sheet channel and matches DistributionChannel", "ERROR",
        [f"{int(r.SalespersonKey)} {r.Name}: {r.ChannelKey} / {r.DistributionChannel}" for r in people.itertuples()
         if (r.ChannelKey is not None and not pd.isna(r.ChannelKey) and (int(r.ChannelKey) not in channels
             or (r.DistributionChannel and channels[int(r.ChannelKey)] != r.DistributionChannel)))
         or ((r.ChannelKey is None or pd.isna(r.ChannelKey)) and r.DistributionChannel)])
    add("Every SalespersonKey of the targets is in People", "ERROR", [str(k) for k in sorted(set(sp["SalespersonKey"]) - known)])
    latest = latest_target_team(t)
    add("Warning: home team differs from the latest target team (Active people)", "WARNING",
        [f"{int(r.SalespersonKey)} {r.Name}: home {r.TeamKey or '(blank)'}, targets {latest[int(r.SalespersonKey)]}"
         for r in people.itertuples() if r.Status == "Active" and int(r.SalespersonKey) in latest
         and r.TeamKey != latest[int(r.SalespersonKey)] and int(r.SalespersonKey) not in managers_directors])
    add("Warning: a person with targets is Inactive", "WARNING",
        [f"{int(r.SalespersonKey)} {r.Name}" for r in people.itertuples() if r.Status == "Inactive" and int(r.SalespersonKey) in latest])

    # Org
    bad_dates = [f"{r.TeamKey} {r.ValidFrom!r}..{r.ValidTo!r}" for r in org.itertuples()
                 if not _valid_ym(r.ValidFrom) or not _valid_ym(r.ValidTo) or r.ValidFrom > r.ValidTo]
    add("ValidFrom / ValidTo are YYYY-MM and From <= To", "ERROR", bad_dates)
    vorg = _valid_org(org)
    no_team = sp[sp["SalesTeamKey"].eq("")]
    add("Every Salesperson target row has a SalesTeamKey", "ERROR",
        [f"{r.YearMonth} {r.Salesperson} ({r.SalespersonKey})" for r in no_team.itertuples()])
    coverage = []
    for r in sp[sp["SalesTeamKey"].ne("")][["SalesTeamKey", "YearMonth"]].drop_duplicates().itertuples():
        n = int(((vorg["TeamKey"] == r.SalesTeamKey) & (vorg["ValidFrom"] <= r.YearMonth) & (vorg["ValidTo"] >= r.YearMonth)).sum())
        if n != 1:
            coverage.append(f"{r.SalesTeamKey} {r.YearMonth}: {n} Org rows")
    add("Every target team has exactly one Org row valid in each target month", "ERROR", coverage)
    add("Teams with targets have a DirectorKey", "ERROR",
        [f"{r.TeamKey} {r.ValidFrom}..{r.ValidTo}" for r in org.itertuples() if r.TeamKey in target_teams and (r.DirectorKey is None or pd.isna(r.DirectorKey))])
    add("Warning: an active B2B / B2C team has no DirectorKey", "WARNING",
        [f"{r.TeamKey} {r.TeamName}" for r in org.itertuples() if r.TeamKey not in target_teams and r.TeamStatus.upper() == "ACTIVE"
         and r.Segment.upper() in ("B2B", "B2C") and (r.DirectorKey is None or pd.isna(r.DirectorKey))])
    overlap = []
    for key, g in vorg.groupby("TeamKey"):
        g = g.sort_values("ValidFrom").reset_index(drop=True)
        for i in range(1, len(g)):
            if g.loc[i, "ValidFrom"] <= g.loc[i - 1, "ValidTo"]:
                overlap.append(f"{key}: {g.loc[i-1,'ValidFrom']}..{g.loc[i-1,'ValidTo']} and {g.loc[i,'ValidFrom']}..{g.loc[i,'ValidTo']}")
    add("Validity ranges of the same team don't overlap", "ERROR", overlap)
    add("A team's name, company and segment are the same on all its rows", "ERROR",
        [k for k, g in org.groupby("TeamKey") if len(g[["TeamName", "Company", "CompanyKey", "Segment", "SegmentKey"]].astype(str).drop_duplicates()) > 1])
    add("SegmentKey is in sheet segment and matches Segment", "ERROR",
        [f"{r.TeamKey}: {r.SegmentKey} / {r.Segment}" for r in org.itertuples() if r.SegmentKey not in segments or segments[r.SegmentKey] != r.Segment])
    add("No stray spaces or tabs in keys", "ERROR",
        [f"{n} {v!r}" for n, vals in (("People.TeamKey", s["People"]["TeamKey"]), ("Org.TeamKey", org["TeamKey"]),
                                     ("OdooTeams.SalesTeamKey", s["OdooTeams"]["SalesTeamKey"]))
         for v in vals if isinstance(v, str) and v != v.strip()])
    unknown, vacant, left = [], [], []
    for r in org.itertuples():
        for col, role in ROLE_COLS:
            k = getattr(r, col)
            if k is None or pd.isna(k):
                continue
            k = int(k)
            if k not in known:
                unknown.append(f"{r.TeamKey} {role} {k}")
            if k >= VACANT_MIN_KEY:
                vacant.append(f"{r.TeamKey} {role} {k}")
            if status.get(k) in ("Left", "Inactive"):
                lm = left_month.get(k, "")
                if status.get(k) == "Inactive" or not lm or r.ValidTo > lm:
                    left.append(f"{k} {role} of {r.TeamKey} until {r.ValidTo} ({status.get(k)}{' ' + lm if lm else ''})")
    add("Every role key in Org exists in People", "ERROR", unknown)
    add("No vacant seat (9001+) holds a role", "ERROR", vacant)
    add("Warning: a person who left (or is Inactive) holds a role", "WARNING", left)

    # Odoo maps
    u = s["OdooUsers"]
    add("OdooUsers point to a SalespersonKey in People", "ERROR",
        [f"user {r.odoo_user_id} -> {r.SalespersonKey}" for r in u.itertuples() if _key(r.SalespersonKey) not in known])
    by_key = u.groupby(u["SalespersonKey"].map(_key))["odoo_user_id"].apply(lambda v: sorted(int(x) for x in v))
    names = dict(zip(people["SalespersonKey"], people["Name"]))
    add("Warning: a person has more than one Odoo user", "WARNING",
        [f"{k} {names.get(k, '?')}: Odoo users {', '.join(map(str, v))}" for k, v in by_key.items() if len(v) > 1])
    ot = s["OdooTeams"]
    add("OdooTeams point to a TeamKey in Org (or SALESPERSON)", "ERROR",
        [f"team {r.odoo_team_id} -> {r.SalesTeamKey}" for r in ot.itertuples() if _text(r.SalesTeamKey) not in org_keys | {FOLLOWS_SALESPERSON}])
    by_team = ot[ot["SalesTeamKey"].map(_text).ne(FOLLOWS_SALESPERSON)].groupby(ot["SalesTeamKey"].map(_text))["odoo_team_id"].apply(
        lambda v: sorted(int(x) for x in v))
    add("Warning: two Odoo teams point to the same team", "WARNING",
        [f"{k}: Odoo teams {', '.join(map(str, v))}" for k, v in by_team.items() if len(v) > 1])
    return out


# ----------------------------------------------------------------------------------------------- writing
def _header(ws, cols, widths=None, notes=None):
    ws.append(cols)
    for i, c in enumerate(cols, 1):
        cell = ws.cell(1, i)
        cell.fill, cell.font = HEADER_FILL, HEADER_FONT
        cell.alignment = Alignment(vertical="center", wrap_text=True)
        if notes and c in notes:
            cell.comment = Comment(notes[c], "structure_model.py")
        ws.column_dimensions[get_column_letter(i)].width = (widths or {}).get(c, max(12, len(c) + 2))
    ws.freeze_panes = "A2"
    ws.row_dimensions[1].height = 30


def _col(cols, name) -> str:
    return get_column_letter(cols.index(name) + 1)


def _protect(ws):
    """Read-only: protected without a password; filtering and sorting stay allowed."""
    ws.protection.sheet = True
    ws.protection.autoFilter = False
    ws.protection.sort = False
    ws.protection.formatColumns = False


def _status_formats(ws, col: str, last: int):
    rng = f"{col}2:{col}{last}"
    ws.conditional_formatting.add(rng, FormulaRule(formula=[f'${col}2="OK"'], fill=GREEN_FILL))
    ws.conditional_formatting.add(rng, FormulaRule(formula=[f'LEFT(${col}2,5)="ERROR"'], fill=RED_FILL))
    ws.conditional_formatting.add(rng, FormulaRule(formula=[f'LEFT(${col}2,7)="WARNING"'], fill=AMBER_FILL))


LAST = MAX_ROWS + 1
P_KEYS = f"People!$A$2:$A${LAST}"
P_NAMES = f"People!$B$2:$B${LAST}"


def _unlock(ws, cols: list[str], typed: list[str], last: int):
    """Typed cells yellow and unlocked; formula cells grey and locked (the sheet is protected)."""
    for row in range(2, last + 1):
        for n in cols:
            cell = ws[f"{_col(cols, n)}{row}"]
            cell.fill = INPUT_FILL if n in typed else FORMULA_FILL
            if n in typed:
                cell.protection = Protection(locked=False)


def _protect_edited(ws):
    """Protected so the grey formula cells can't be typed over; filter, sort and row insert stay allowed."""
    _protect(ws)
    ws.protection.insertRows = False
    ws.protection.formatCells = False


def _now_seq() -> str:
    return "(YEAR(TODAY())*12+MONTH(TODAY())-1)"


A_LAST = MAX_ROWS + 1
T_LAST = MAX_TARGET_ROWS + 1


def _a(n: str) -> str:
    """An Assignments column range."""
    c = _col(ASSIGN_SHEET_COLS, n)
    return f"Assignments!${c}$2:${c}${A_LAST}"


def write_people(wb, people: pd.DataFrame, latest: dict[int, str]):
    ws = wb.create_sheet("People")
    C = lambda n: _col(PEOPLE_COLS, n)
    O = lambda n: f"Org!${_col(ORG_COLS, n)}$2:${_col(ORG_COLS, n)}${LAST}"
    _header(ws, PEOPLE_COLS, {"Name": 24, "TeamKey": 15, "DistributionChannel": 18, "Notes": 50, "RowCheck": 50}, {
        "SalespersonKey": "The person key everywhere (targets, Odoo users, roles). Never reuse a key for another person.",
        "TeamKey": "Formula (do not type): the team of the person's latest Assignments row up to this month. A leaver keeps "
                   "their last team. Change it in Assignments.",
        "Status": "Formula (do not type): Left after a Left row in Assignments, else Inactive when Seller = No, else Active.",
        "LeftMonth": "Formula (do not type): the month before the Left row's FromMonth (the last month worked).",
        "Seller": "Yes (default) = a real salesperson. No = not a salesperson (admin / back office / placeholder): their Odoo "
                  "sales count in company and channel totals but never as a person (Status Inactive).",
        "DistributionChannel": "The person's channel today (Odoo sales). The channel of a target month comes from Assignments.Channel.",
        "ChannelKey": "From sheet channel; must match DistributionChannel.",
        "RowCheck": "Formula: OK, or what is wrong with this row."})
    for r in people.itertuples():
        k = None if r.SalespersonKey is None or pd.isna(r.SalespersonKey) else int(r.SalespersonKey)
        ws.append([k, r.Name, None, None, None, r.DistributionChannel or None, None if pd.isna(r.ChannelKey) else int(r.ChannelKey),
                   r.Seller or None, r.Notes or None, None, None, None, latest.get(k) if k is not None else None])
    seller_dv = DataValidation(type="list", formula1='"Yes,No"', allow_blank=True)
    channel_dv = DataValidation(type="list", formula1="=channel!$A$2:$A$50", allow_blank=True)
    for dv, col in ((seller_dv, "Seller"), (channel_dv, "ChannelKey")):
        ws.add_data_validation(dv)
        dv.add(f"{C(col)}2:{C(col)}{LAST}")
    A, T, S, L, D, K, H = (C(n) for n in ("SalespersonKey", "TeamKey", "Status", "LeftMonth", "DistributionChannel", "ChannelKey", "Seller"))
    LS, LE, SS = C("_LastSeq"), C("_LastEvent"), C("_SeatSeq")
    _unlock(ws, PEOPLE_COLS, PEOPLE_TYPED, LAST)
    for row in range(2, LAST + 1):
        ws[f"{LS}{row}"] = f'=IF(${A}{row}="","",_xlfn.MAXIFS({_a("_Seq")},{_a("SalespersonKey")},${A}{row}))'
        ws[f"{LE}{row}"] = (f'=IF(N(${LS}{row})=0,"",IFERROR(INDEX({_a("Event")},MATCH(${A}{row}&"|"&${LS}{row},{_a("_Id")},0)),""))')
        seat_now = f'_xlfn.MAXIFS({_a("_Seq")},{_a("SalespersonKey")},${A}{row},{_a("_Seq")},"<="&{_now_seq()},{_a("Event")},"<>Left")'
        seat_first = f'_xlfn.MINIFS({_a("_Seq")},{_a("SalespersonKey")},${A}{row},{_a("Event")},"<>Left")'
        ws[f"{SS}{row}"] = f'=IF(${A}{row}="","",IF({seat_now}>0,{seat_now},{seat_first}))'
        ws[f"{T}{row}"] = (f'=IF(N(${SS}{row})=0,"",IFERROR(INDEX({_a("SalesTeamKey")},MATCH(${A}{row}&"|"&${SS}{row},{_a("_Id")},0))&"",""))')
        ws[f"{S}{row}"] = f'=IF(${A}{row}="","",IF(${LE}{row}="Left","Left",IF(${H}{row}="No","Inactive","Active")))'
        ws[f"{L}{row}"] = (f'=IF(${LE}{row}="Left",TEXT(INT((${LS}{row}-1)/12),"0000")&"-"&TEXT(MOD(${LS}{row}-1,12)+1,"00"),"")')
        mgr = f'COUNTIF({O("ManagerKey")},${A}{row})+COUNTIF({O("DirectorKey")},${A}{row})'
        ws[f"{C('_Issues')}{row}"] = (
            f'=IF(${A}{row}="","",CONCATENATE('
            f'IF(COUNTIF({P_KEYS},${A}{row})>1,"SalespersonKey used twice; ",""),'
            f'IF(AND(${H}{row}<>"",${H}{row}<>"Yes",${H}{row}<>"No"),"Seller must be Yes or No; ",""),'
            f'IF(AND(${S}{row}="Active",${T}{row}="",{mgr}=0),"Active needs a team: add a Join row in Assignments (or Seller = No); ",""),'
            f'IF(AND(${K}{row}<>"",IFERROR(INDEX(channel!$B$2:$B$50,MATCH(${K}{row},channel!$A$2:$A$50,0)),"#")<>${D}{row},${D}{row}<>""),"ChannelKey does not match DistributionChannel; ",""),'
            f'IF(AND(${K}{row}="",${D}{row}<>""),"DistributionChannel has no ChannelKey; ","")))')
        ws[f"{C('_Warn')}{row}"] = (
            f'=IF(${A}{row}="","",CONCATENATE('
            f'IF(AND(${S}{row}="Inactive",${C("_LatestTargetTeam")}{row}<>""),"has targets but Seller = No; ","")))')
        ws[f"{C('RowCheck')}{row}"] = (f'=IF(${A}{row}="","",IF(${C("_Issues")}{row}<>"","ERROR: "&${C("_Issues")}{row},'
                                      f'IF(${C("_Warn")}{row}<>"","WARNING: "&${C("_Warn")}{row},"OK")))')
    _status_formats(ws, C("RowCheck"), LAST)
    for n in ("_Issues", "_Warn", "_LatestTargetTeam", "_LastSeq", "_LastEvent", "_SeatSeq"):
        ws.column_dimensions[C(n)].hidden = True
    ws.auto_filter.ref = f"A1:{C('RowCheck')}{max(2, len(people) + 1)}"
    _protect_edited(ws)


def write_assignments(wb, a: pd.DataFrame):
    ws = wb.create_sheet("Assignments")
    C = lambda n: _col(ASSIGN_SHEET_COLS, n)
    _header(ws, ASSIGN_SHEET_COLS, {"Name": 24, "SalesTeamKey": 15, "FromMonth": 11, "Event": 10, "TargetFollows": 13, "Channel": 13,
                                    "Notes": 50, "VacantSeatKey": 13, "RowCheck": 50}, {
        "SalespersonKey": "The ONLY place for team membership. A person's team in a month = their latest row with FromMonth <= that month.",
        "SalesTeamKey": "The team from FromMonth on (dropdown from Org). Blank on a Left row. A Change row repeats the current team.",
        "FromMonth": "YYYY-MM (text): the first month of this row. Left: the first month the person is gone.",
        "Event": "Join = first team (or back after Left). Transfer = another team. Change = same team, new channel. Left = gone "
                 "(Status Left, LeftMonth = the month before).",
        "TargetFollows": "Yes (default): the person's target rows stay theirs. No (Transfer / Left): run build -- their targets from "
                         "FromMonth move to a new vacant seat (9001+) in the old team; they start with no target in the new team.",
        "Channel": "Distribution channel from FromMonth on (blank = unchanged). Used for the target rows of these months.",
        "VacantSeatKey": "Filled by structure_model.py build when TargetFollows = No: the vacant seat that took the targets."})
    for r in a.itertuples():
        ws.append([r.SalespersonKey, None, r.SalesTeamKey or None, r.FromMonth, r.Event, r.TargetFollows or None, r.Channel or None,
                   r.Notes or None, r.VacantSeatKey])
    key_dv = DataValidation(type="list", formula1=f"={P_KEYS}", allow_blank=True)
    team_dv = DataValidation(type="list", formula1=f"=Org!${_col(ORG_COLS, 'TeamKey')}$2:${_col(ORG_COLS, 'TeamKey')}${LAST}", allow_blank=True)
    event_dv = DataValidation(type="list", formula1='"' + ",".join(ss.EVENTS) + '"', allow_blank=True)
    follows_dv = DataValidation(type="list", formula1='"Yes,No"', allow_blank=True)
    channel_dv = DataValidation(type="list", formula1="=channel!$B$2:$B$50", allow_blank=True)
    for dv, col in ((key_dv, "SalespersonKey"), (team_dv, "SalesTeamKey"), (event_dv, "Event"), (follows_dv, "TargetFollows"),
                    (channel_dv, "Channel")):
        ws.add_data_validation(dv)
        dv.add(f"{C(col)}2:{C(col)}{A_LAST}")
    K, N, TM, F, E, TF, CH, V, SQ, ID = (C(n) for n in ("SalespersonKey", "Name", "SalesTeamKey", "FromMonth", "Event", "TargetFollows",
                                                         "Channel", "VacantSeatKey", "_Seq", "_Id"))
    rng = lambda c: f"${c}$2:${c}${A_LAST}"
    _unlock(ws, ASSIGN_SHEET_COLS, ASSIGN_INPUT, A_LAST)
    for row in range(2, A_LAST + 1):
        ws[f"{F}{row}"].number_format = "@"
        ws[f"{N}{row}"] = f'=IF(${K}{row}="","",IFERROR(INDEX({P_NAMES},MATCH(${K}{row},{P_KEYS},0)),"?? not in People"))'
        ws[f"{SQ}{row}"] = f'=IF(${K}{row}="","",IFERROR(VALUE(LEFT(${F}{row},4))*12+VALUE(MID(${F}{row},6,2))-1,""))'
        ws[f"{ID}{row}"] = f'=IF(${SQ}{row}="","",${K}{row}&"|"&${SQ}{row})'
        earlier = (f'INDEX({rng(CH)},MATCH(${K}{row}&"|"&_xlfn.MAXIFS({rng(SQ)},{rng(K)},${K}{row},{rng(SQ)},"<"&${SQ}{row},{rng(CH)},"<>"),{rng(ID)},0))')
        people_channel = f'IFERROR(INDEX(People!$F$2:$F${LAST},MATCH(${K}{row},{P_KEYS},0))&"","")'
        ws[f"{C('_Chan')}{row}"] = (f'=IF(OR(${K}{row}="",${E}{row}="Left"),"",IF(${CH}{row}<>"",${CH}{row},IFERROR({earlier},{people_channel})))')
        ws[f"{C('_Issues')}{row}"] = (
            f'=IF(${K}{row}="","",CONCATENATE('
            f'IF(COUNTIF({P_KEYS},${K}{row})=0,"SalespersonKey not in People; ",""),'
            f'IF(${SQ}{row}="","FromMonth must be YYYY-MM; ",""),'
            f'IF(ISNA(MATCH(${E}{row},{{"Join","Transfer","Change","Left"}},0)),"Event must be Join, Transfer, Change or Left; ",""),'
            f'IF(AND(${TF}{row}<>"",${TF}{row}<>"Yes",${TF}{row}<>"No"),"TargetFollows must be Yes or No; ",""),'
            f'IF(AND(${E}{row}<>"Left",${TM}{row}=""),"needs a SalesTeamKey; ",""),'
            f'IF(AND(${E}{row}="Left",${TM}{row}<>""),"a Left row has no team; ",""),'
            f'IF(AND(${TM}{row}<>"",COUNTIF(Org!${_col(ORG_COLS, "TeamKey")}$2:${_col(ORG_COLS, "TeamKey")}${LAST},${TM}{row})=0),"team not in Org; ",""),'
            f'IF(COUNTIFS({rng(K)},${K}{row},{rng(F)},${F}{row})>1,"two rows for this person in the same month; ",""),'
            f'IF(AND(${TF}{row}="No",${V}{row}="",OR(${E}{row}="Transfer",${E}{row}="Left")),"TargetFollows = No: run structure_model.py build; ",""),'
            f'IF(AND(${TF}{row}="No",${E}{row}<>"Transfer",${E}{row}<>"Left"),"TargetFollows = No only on Transfer or Left; ",""),'
            f'IF(AND(${CH}{row}<>"",COUNTIF(channel!$B$2:$B$50,${CH}{row})=0),"Channel not in sheet channel; ","")))')
        ws[f"{C('RowCheck')}{row}"] = f'=IF(${K}{row}="","",IF(${C("_Issues")}{row}="","OK","ERROR: "&${C("_Issues")}{row}))'
    _status_formats(ws, C("RowCheck"), A_LAST)
    for n in ("_Issues", "_Seq", "_Id", "_Chan"):
        ws.column_dimensions[C(n)].hidden = True
    ws.auto_filter.ref = f"A1:{C('RowCheck')}{max(2, len(a) + 1)}"
    _protect_edited(ws)


def write_targets_sheet(wb, t: pd.DataFrame):
    """Targets: the typed columns (yellow) and grey formulas showing what the ETL derives for each row."""
    ws = wb.create_sheet("Targets")
    C = lambda n: _col(TARGET_SHEET_COLS, n)
    _header(ws, TARGET_SHEET_COLS, {"Target_Revenue": 15, "Target_Volume": 13, "Salesperson": 22, "SalesTeamKey": 15, "SalesTeam": 24,
                                    "DistributionChannel": 16, "TargetDate": 11, "RowCheck": 44}, {
        "Year": "Type Year, Month, SalespersonKey and the amounts. Everything grey is computed (the ETL computes the same).",
        "SalespersonKey": "The person (or vacant seat 9001+). The team comes from Assignments for that month.",
        "TargetLevel": "Salesperson. Director rows are generated (segment sums) -- never typed.",
        "SalesTeamKey": "Formula: the person's team that month (Assignments).",
        "DistributionChannel": "Formula: the person's channel that month (Assignments.Channel, else People).",
        "RowCheck": "Formula: OK, or what is wrong with this row."})
    for r in t.itertuples():
        ws.append([r.Year, r.Month, r.SalespersonKey,
                   *[None if pd.isna(v) else float(v) for v in (r.Target_Revenue, r.Target_Volume, r.ASP_LY, r.ASP_ThisYear)],
                   r.TargetLevel or None])
    key_dv = DataValidation(type="list", formula1=f"={P_KEYS}", allow_blank=True)
    level_dv = DataValidation(type="list", formula1='"Salesperson"', allow_blank=True)
    for dv, col in ((key_dv, "SalespersonKey"), (level_dv, "TargetLevel")):
        ws.add_data_validation(dv)
        dv.add(f"{C(col)}2:{C(col)}{T_LAST}")
    Y, M, K, LV, SQ, AS, EV, OR = (C(n) for n in ("Year", "Month", "SalespersonKey", "TargetLevel", "_Seq", "_ASeq", "_Event", "_OrgRow"))
    YM, TK = C("YearMonth"), C("SalesTeamKey")
    org = lambda n: f"Org!${_col(ORG_COLS, n)}$2:${_col(ORG_COLS, n)}${LAST}"
    _unlock(ws, TARGET_SHEET_COLS, ss.TARGET_TYPED, T_LAST)
    for row in range(2, T_LAST + 1):
        hit = f'MATCH(${K}{row}&"|"&${AS}{row},{_a("_Id")},0)'
        ws[f"{SQ}{row}"] = f'=IF(OR(${Y}{row}="",${M}{row}=""),"",${Y}{row}*12+${M}{row}-1)'
        ws[f"{AS}{row}"] = f'=IF(${SQ}{row}="","",_xlfn.MAXIFS({_a("_Seq")},{_a("SalespersonKey")},${K}{row},{_a("_Seq")},"<="&${SQ}{row}))'
        ws[f"{EV}{row}"] = f'=IF(N(${AS}{row})=0,"",IFERROR(INDEX({_a("Event")},{hit}),""))'
        ws[f"{YM}{row}"] = f'=IF(${SQ}{row}="","",${Y}{row}&"-"&TEXT(${M}{row},"00"))'
        ws[f"{C('TargetDate')}{row}"] = f'=IF(${SQ}{row}="","",DATE(${Y}{row},${M}{row},1))'
        ws[f"{C('TargetDate')}{row}"].number_format = "yyyy-mm-dd"
        ws[f"{C('Salesperson')}{row}"] = f'=IF(${K}{row}="","",IFERROR(INDEX({P_NAMES},MATCH(${K}{row},{P_KEYS},0)),"?? not in People"))'
        ws[f"{TK}{row}"] = f'=IF(OR(${EV}{row}="",${EV}{row}="Left"),"",IFERROR(INDEX({_a("SalesTeamKey")},{hit})&"",""))'
        ws[f"{C('DistributionChannel')}{row}"] = f'=IF(OR(${EV}{row}="",${EV}{row}="Left"),"",IFERROR(INDEX({_a("_Chan")},{hit})&"",""))'
        ws[f"{OR}{row}"] = (f'=IF(${TK}{row}="","",IFERROR(MATCH(1,INDEX(({org("TeamKey")}=${TK}{row})*({org("ValidFrom")}<=${YM}{row})'
                            f'*({org("ValidTo")}>=${YM}{row}),0),0),""))')
        for out, src in (("SalesTeam", "TeamName"), ("Company", "Company"), ("City", "City"), ("SalesSegment", "Segment")):
            ws[f"{C(out)}{row}"] = f'=IF(${OR}{row}="","",INDEX({org(src)},${OR}{row})&"")'
        ws[f"{C('CompanyKey')}{row}"] = f'=IF(${OR}{row}="","",INDEX({org("CompanyKey")},${OR}{row}))'
        ws[f"{C('RowCheck')}{row}"] = (
            f'=IF(AND(${Y}{row}="",${M}{row}="",${K}{row}=""),"",IF(${SQ}{row}="","ERROR: Year and Month are required",'
            f'IF(COUNTIF({P_KEYS},${K}{row})=0,"ERROR: SalespersonKey not in People",'
            f'IF(AND(${LV}{row}<>"",${LV}{row}<>"Salesperson"),"ERROR: TargetLevel must be Salesperson (Director rows are generated)",'
            f'IF(COUNTIFS(${Y}$2:${Y}${T_LAST},${Y}{row},${M}$2:${M}${T_LAST},${M}{row},${K}$2:${K}${T_LAST},${K}{row})>1,"ERROR: two rows for this person and month",'
            f'IF(${EV}{row}="","ERROR: no Assignments row on or before this month",IF(${EV}{row}="Left","ERROR: target after Left",'
            f'IF(${OR}{row}="","ERROR: no Org row of the team valid this month","OK"))))))))')
        for n in ("Target_Revenue", "Target_Volume"):
            ws[f"{C(n)}{row}"].number_format = "#,##0.00"
    _status_formats(ws, C("RowCheck"), T_LAST)
    for n in ("_Seq", "_ASeq", "_Event", "_OrgRow"):
        ws.column_dimensions[C(n)].hidden = True
    ws.freeze_panes = "D2"
    ws.auto_filter.ref = f"A1:{C('RowCheck')}{max(2, len(t) + 1)}"
    _protect_edited(ws)


def write_org(wb, org: pd.DataFrame):
    ws = wb.create_sheet("Org")
    C = lambda n: _col(ORG_COLS, n)
    _header(ws, ORG_COLS, {"TeamKey": 15, "TeamName": 28, "TeamLeaderName": 22, "ManagerName": 22, "DirectorName": 22,
                           "ReportsToLevel": 15, "Notes": 40, "RowCheck": 50}, {
        "TeamKey": "One row per team per validity period. The ETL's team list (dim_sales_team) uses the row valid today, "
                   "else the team's latest row.",
        "TeamName": "The official team name (shown in the app).",
        "TeamStatus": "Active / Inactive (the team itself).",
        "TeamLeaderKey": "Optional. Pick a SalespersonKey from the dropdown (People sheet); the name appears on the right.",
        "ManagerKey": "Optional. The same person can manage many teams.",
        "DirectorKey": "Required for every team with targets.",
        "ReportsToKey": "Formula: Team Leader if set, else Manager, else Director.",
        "ValidFrom": "YYYY-MM, first month of this row (inclusive). Typed as text.",
        "ValidTo": "YYYY-MM, last month of this row (inclusive). 9999-12 = still valid. To change a role: set ValidTo on the "
                   "old row and add a new row (same team columns) from the next month.",
        "RowCheck": "Formula: OK, or what is wrong with this row."})
    for r in org.itertuples():
        ws.append([r.TeamKey, r.TeamName, r.Company or None, r.CompanyKey, r.City or None, r.Territory or None, r.Segment or None,
                   r.SegmentKey, r.TeamStatus or None, r.TeamLeaderKey, None, r.ManagerKey, None, r.DirectorKey, None, None, None,
                   r.ValidFrom, r.ValidTo, r.Notes or None, None, None, None, None])
    key_dv = DataValidation(type="list", formula1=f"={P_KEYS}", allow_blank=True, showErrorMessage=True,
                            errorTitle="Unknown person", error="Pick a SalespersonKey from the People sheet (add the person there first).")
    key_dv.promptTitle, key_dv.prompt, key_dv.showInputMessage = "SalespersonKey", "Pick a key from People; the name shows on the right.", True
    ws.add_data_validation(key_dv)
    for n in ("TeamLeaderKey", "ManagerKey", "DirectorKey"):
        key_dv.add(f"{C(n)}2:{C(n)}{LAST}")
    for col, formula in (("TeamStatus", '"Active,Inactive"'), ("SegmentKey", "=segment!$A$2:$A$50")):
        dv = DataValidation(type="list", formula1=formula, allow_blank=True)
        ws.add_data_validation(dv)
        dv.add(f"{C(col)}2:{C(col)}{LAST}")
    A, F, T, L, M, D = C("TeamKey"), C("ValidFrom"), C("ValidTo"), C("TeamLeaderKey"), C("ManagerKey"), C("DirectorKey")
    SEG, SK = C("Segment"), C("SegmentKey")
    rng = lambda col: f"${col}$2:${col}${LAST}"
    for row in range(2, LAST + 1):
        for n in ORG_COLS:
            ws[f"{C(n)}{row}"].fill = INPUT_FILL if n in ORG_INPUT else FORMULA_FILL
        ws[f"{F}{row}"].number_format = ws[f"{T}{row}"].number_format = "@"
        name = lambda k: f'=IF(${k}{row}="","",IFERROR(INDEX({P_NAMES},MATCH(${k}{row},{P_KEYS},0)),"?? not in People"))'
        ws[f"{C('TeamLeaderName')}{row}"] = name(L)
        ws[f"{C('ManagerName')}{row}"] = name(M)
        ws[f"{C('DirectorName')}{row}"] = name(D)
        ws[f"{C('ReportsToKey')}{row}"] = f'=IF(${A}{row}="","",IF(${L}{row}<>"",${L}{row},IF(${M}{row}<>"",${M}{row},${D}{row})))'
        ws[f"{C('ReportsToLevel')}{row}"] = (f'=IF(${A}{row}="","",IF(${L}{row}<>"","Team Leader",'
                                            f'IF(${M}{row}<>"","Manager",IF(${D}{row}<>"","Director",""))))')
        ws[f"{C('_HasTargets')}{row}"] = f'=IF(${A}{row}="",0,COUNTIF(Target_Months!$A$2:$A${LAST * 2},${A}{row}))'
        unknown = lambda k: f'IF(AND(${k}{row}<>"",COUNTIF({P_KEYS},${k}{row})=0),"{k}{row} not in People; ","")'
        ws[f"{C('_Issues')}{row}"] = (
            f'=IF(${A}{row}="","",CONCATENATE('
            f'IF(AND(${D}{row}="",${C("_HasTargets")}{row}>0),"no Director (the team has targets); ",""),'
            f'IF(OR(LEN(${F}{row})<>7,MID(${F}{row},5,1)<>"-",LEN(${T}{row})<>7,MID(${T}{row},5,1)<>"-"),'
            f'"ValidFrom/ValidTo must be YYYY-MM text; ",IF(${F}{row}>${T}{row},"ValidFrom after ValidTo; ","")),'
            f'IF(SUMPRODUCT(({rng(A)}=${A}{row})*({rng(F)}<=${T}{row})*({rng(T)}>=${F}{row}))>1,"overlaps another row of this team; ",""),'
            f'IF(OR(LEN(${A}{row})<>LEN(TRIM(CLEAN(${A}{row}))),ISNUMBER(SEARCH(CHAR(9),${A}{row}))),"TeamKey has stray spaces or tabs; ",""),'
            f'IF(IFERROR(INDEX(segment!$B$2:$B$50,MATCH(${SK}{row},segment!$A$2:$A$50,0)),"#")<>${SEG}{row},"SegmentKey does not match Segment; ",""),'
            f'{unknown(L)},{unknown(M)},{unknown(D)},'
            f'IF(OR(N(${L}{row})>={VACANT_MIN_KEY},N(${M}{row})>={VACANT_MIN_KEY},N(${D}{row})>={VACANT_MIN_KEY}),"a vacant seat holds a role; ","")))')
        left = lambda k: (f'IF(AND(${k}{row}<>"",OR(COUNTIFS({P_KEYS},${k}{row},People!$D$2:$D${LAST},"Inactive")>0,'
                          f'AND(COUNTIFS({P_KEYS},${k}{row},People!$D$2:$D${LAST},"Left")>0,'
                          f'${T}{row}>IFERROR(INDEX(People!$E$2:$E${LAST},MATCH(${k}{row},{P_KEYS},0))&"","")))),1,0)')
        ws[f"{C('_LeftRoles')}{row}"] = f'=IF(${A}{row}="",0,{left(L)}+{left(M)}+{left(D)})'
        ws[f"{C('RowCheck')}{row}"] = (f'=IF(${A}{row}="","",IF(${C("_Issues")}{row}<>"","ERROR: "&${C("_Issues")}{row},'
                                      f'IF(${C("_LeftRoles")}{row}>0,"WARNING: a person who left (or is Inactive) holds a role",'
                                      f'IF(AND(${D}{row}="",OR(${SEG}{row}="B2B",${SEG}{row}="B2C"),${C("TeamStatus")}{row}="Active"),'
                                      f'"WARNING: no Director","OK"))))')
    _status_formats(ws, C("RowCheck"), LAST)
    for n in ("_Issues", "_LeftRoles", "_HasTargets"):
        ws.column_dimensions[C(n)].hidden = True
    ws.auto_filter.ref = f"A1:{C('RowCheck')}{max(2, len(org) + 1)}"


def write_passthrough(wb, s: dict[str, pd.DataFrame]):
    for name, cols in PASSTHROUGH.items():
        ws = wb.create_sheet(name)
        _header(ws, cols, {"odoo_user_name": 24, "odoo_team_name": 28, "note": 70, "DistributionChannel": 20})
        for r in s[name].itertuples(index=False):
            ws.append([None if (v is None or (isinstance(v, float) and pd.isna(v))) else (_key(v) if c in ("odoo_user_id", "SalespersonKey",
                       "odoo_team_id", "ChannelKey", "SegmentKey") and _key(v) is not None else v) for c, v in zip(cols, r)])


def _roles_text(per_month: list[tuple[str, int | None]], names: dict) -> str:
    """'Name (key)' when one person held the role all year; 'A (k) 2026-01..2026-06 / B (k) 2026-07..2026-12' when it changed."""
    spans: list[list] = []
    for ym, k in per_month:
        if spans and spans[-1][0] == k:
            spans[-1][2] = ym
        else:
            spans.append([k, ym, ym])
    label = lambda k: "" if k is None else f"{names.get(k, '?')} ({k})"
    if len(spans) == 1:
        return label(spans[0][0])
    return " / ".join(f"{label(k) or '(none)'} {a}..{b}" for k, a, b in spans)


def _org_row_for(org: pd.DataFrame, team: str, ym: str):
    m = org[(org["TeamKey"] == team) & (org["ValidFrom"] <= ym) & (org["ValidTo"] >= ym)]
    return m.iloc[0] if len(m) == 1 else None


def write_org_view(wb, t: pd.DataFrame, s: dict[str, pd.DataFrame]):
    """Read-only: one row per person with their home team's hierarchy today and this year's annual target."""
    ws = wb.create_sheet("Org_View")
    year = datetime.now().year
    cols = ["SalespersonKey", "Name", "Status", "LeftMonth", "TeamKey", "TeamName", "Company", "Segment", "TeamLeader", "Manager",
            "Director", "ReportsTo", "RolesToday", f"Target_{year}", "LatestTargetTeam"]
    _header(ws, cols, {"Name": 24, "TeamName": 26, "TeamLeader": 22, "Manager": 22, "Director": 22, "ReportsTo": 22, "RolesToday": 40,
                       f"Target_{year}": 16, "LatestTargetTeam": 17}, {
        "SalespersonKey": "Read-only, rebuilt by structure_model.py build. Hierarchy = the home team's Org row valid this month.",
        "RolesToday": "Roles this person holds in Org this month.",
        f"Target_{year}": f"Sum of the person's TargetLevel = Salesperson rows in {year} (sales_targets.xlsx)."})
    people, org = s["People"], _valid_org(s["Org"])
    names = {int(k): v for k, v in zip(people["SalespersonKey"], people["Name"]) if k is not None}
    teams = current_rows(s["Org"], _this_month()).set_index("TeamKey") if len(s["Org"]) else pd.DataFrame()
    sp = salesperson_targets(t)
    annual = sp[sp["Year"].eq(year)].groupby("SalespersonKey")["Target_Revenue"].sum()
    latest = latest_target_team(t)
    now = _this_month()
    today = org[(org["ValidFrom"] <= now) & (org["ValidTo"] >= now)]
    label = lambda k: "" if k is None or pd.isna(k) else f"{names.get(int(k), '?')} ({int(k)})"
    for r in people.sort_values(["Status", "Name"], key=lambda c: c.map({"Active": 0, "Left": 1, "Inactive": 2}) if c.name == "Status" else c.str.lower()).itertuples():
        k = int(r.SalespersonKey)
        row = _org_row_for(org, r.TeamKey, now) if r.TeamKey else None
        roles = [f"{role} {x.TeamKey}" for col, role in ROLE_COLS for x in today.itertuples() if getattr(x, col) == k]
        team = teams.loc[r.TeamKey] if r.TeamKey in teams.index else None
        ws.append([k, r.Name, r.Status, r.LeftMonth or None, r.TeamKey or None,
                   None if team is None else team["TeamName"], None if team is None else team["Company"],
                   None if team is None else team["Segment"],
                   *(["", "", "", ""] if row is None else [label(row["TeamLeaderKey"]), label(row["ManagerKey"]), label(row["DirectorKey"]),
                                                           label(reports_to(row))]),
                   ", ".join(roles) or None, round(float(annual.get(k, 0.0)), 2) if k in annual.index else None, latest.get(k)])
    for row in ws.iter_rows(min_row=2, min_col=cols.index(f"Target_{year}") + 1, max_col=cols.index(f"Target_{year}") + 1):
        for c in row:
            c.number_format = "#,##0"
    ws.freeze_panes = "C2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(cols))}{max(2, len(people) + 1)}"
    _protect(ws)


def write_targets_by_person(wb, t: pd.DataFrame, s: dict[str, pd.DataFrame]):
    """Read-only: Salesperson targets per year x person x team, Jan..Dec, with who the team rolled up to that year."""
    ws = wb.create_sheet("Targets_By_Person")
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    cols = ["Year", "SalespersonKey", "Name", "SalesTeamKey", "Company", "Segment", "TeamLeader", "Manager", "Director",
            "ReportsTo", *months, "Annual"]
    _header(ws, cols, {"Name": 24, "SalesTeamKey": 15, "TeamLeader": 24, "Manager": 24, "Director": 24, "ReportsTo": 24,
                       **{m: 11 for m in months}, "Annual": 14}, {
        "Year": "Read-only. Rebuilt from sales_targets.xlsx (TargetLevel = Salesperson rows) and the Org sheet by "
                "structure_model.py build. Use the filter arrows for year and person.",
        "TeamLeader": "Who held the role on this team in this year; 'A .. / B ..' when it changed during the year.",
        "ReportsTo": "Team Leader if any, else Manager, else Director (per month, as in Org)."})
    people = s["People"]
    names = {int(k): v for k, v in zip(people["SalespersonKey"], people["Name"]) if k is not None}
    org = _valid_org(s["Org"])
    sp = salesperson_targets(t)
    sp["Year"], sp["Month"] = sp["Year"].astype(int), sp["Month"].astype(int)
    g = sp.groupby(["Year", "SalespersonKey", "SalesTeamKey"], dropna=False)
    n = 1
    for (year, key, team), x in sorted(g, key=lambda kv: (kv[0][0], names.get(kv[0][1], ""), kv[0][2])):
        per_month = {ym: (_org_row_for(org, team, ym) if team else None) for ym in sorted(x["YearMonth"].unique())}
        roles = [_roles_text([(ym, None if r is None or pd.isna(r[c]) else int(r[c])) for ym, r in per_month.items()], names)
                 for c in ("TeamLeaderKey", "ManagerKey", "DirectorKey")]
        roles.append(_roles_text([(ym, None if r is None else reports_to(r)) for ym, r in per_month.items()], names))
        monthly = x.groupby("Month")["Target_Revenue"].sum()
        ws.append([year, key, names.get(key, _text(x["Salesperson"].iloc[-1])), team or "(no team)",
                   _text(x["Company"].iloc[0]), _text(x["SalesSegment"].iloc[0]), *roles,
                   *[round(float(monthly[m]), 2) if m in monthly.index else None for m in range(1, 13)],
                   round(float(x["Target_Revenue"].sum()), 2)])
        n += 1
    for row in ws.iter_rows(min_row=2, min_col=11, max_col=len(cols)):
        for c in row:
            c.number_format = "#,##0"
    ws.freeze_panes = "D2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(cols))}{max(2, n)}"
    _protect(ws)


def write_role_view(wb, view: pd.DataFrame):
    ws = wb.create_sheet("Role_View")
    cols = list(view.columns)
    _header(ws, cols, {"Name": 24, "TeamName": 28, "ReportsHere": 13}, {
        "ReportsHere": "Yes = the team rolls up directly to this person (no lower role on the team).",
        "SalespersonKey": "Read-only. Rebuilt by structure_model.py build; re-run it after editing Org."})
    for r in view.itertuples(index=False):
        ws.append(list(r))
    ws.auto_filter.ref = f"A1:{get_column_letter(len(cols))}{max(2, len(view) + 1)}"
    _protect(ws)


def write_target_months(wb, t: pd.DataFrame) -> int:
    """Every team x month with Salesperson targets, with a formula count of the Org rows valid that month."""
    ws = wb.create_sheet("Target_Months")
    cols = ["SalesTeamKey", "YearMonth", "Target_Revenue", "ValidOrgRows", "Status"]
    _header(ws, cols, {"Target_Revenue": 16, "ValidOrgRows": 15}, {
        "SalesTeamKey": "Read-only: copied from sales_targets.xlsx by structure_model.py build.",
        "ValidOrgRows": "Formula: Org rows of this team valid in this month. Must be exactly 1."})
    s = salesperson_targets(t).assign(SalesTeamKey=lambda d: d["SalesTeamKey"].replace("", "(no team)"))
    g = s.groupby(["SalesTeamKey", "YearMonth"])["Target_Revenue"].sum().reset_index()
    tk, vf, vt = (_col(ORG_COLS, n) for n in ("TeamKey", "ValidFrom", "ValidTo"))
    for i, r in enumerate(g.itertuples(), start=2):
        ws.append([r.SalesTeamKey, r.YearMonth, round(float(r.Target_Revenue), 2), None, None])
        ws[f"D{i}"] = (f"=SUMPRODUCT((Org!${tk}$2:${tk}${LAST}=A{i})*(Org!${vf}$2:${vf}${LAST}<=B{i})*(Org!${vt}$2:${vt}${LAST}>=B{i}))")
        ws[f"E{i}"] = f'=IF(D{i}=1,"OK","ERROR")'
        ws[f"C{i}"].number_format = "#,##0"
    end = len(g) + 1
    _status_formats(ws, "E", end)
    ws.auto_filter.ref = f"A1:E{max(2, end)}"
    return end


def write_checks(wb, tm_end: int, role_rows: int, results: list[tuple[str, str, list[str]]]):
    ws = wb.create_sheet("Checks")
    _header(ws, ["Check", "Result", "How to fix", "Details at last build"], {"Check": 60, "Result": 12, "How to fix": 70,
                                                                          "Details at last build": 70})
    O = lambda n: f"Org!${_col(ORG_COLS, n)}$2:${_col(ORG_COLS, n)}${LAST}"
    PR = f"People!${_col(PEOPLE_COLS, 'RowCheck')}$2:${_col(PEOPLE_COLS, 'RowCheck')}${LAST}"
    OR = O("RowCheck")
    U = f"OdooUsers!$B$2:$B${LAST}"
    OT = f"OdooTeams!$B$2:$B${LAST}"
    detail = {name: details for name, _, details in results}
    checks = [
        ("People: every row is OK (key unique, Seller, a team for Active people, channel)",
         f'=IF(COUNTIF({PR},"ERROR*")=0,"OK","ERROR")', "Filter People.RowCheck on ERROR; the text says what to fix.",
         [d for n in ("SalespersonKey is unique in People", "Status is Active, Inactive or Left", "Left has a LeftMonth (YYYY-MM)",
                      "Home TeamKey exists in Org", "Active people have a home team (managers and directors exempt)",
                      "ChannelKey is in sheet channel and matches DistributionChannel") for d in detail.get(n, [])]),
        ("People warnings (Seller = No but has targets)",
         f'=IF(COUNTIF({PR},"WARNING*")=0,"OK","WARNING")', "Check the person's home team or status.",
         detail.get("Warning: home team differs from the latest target team (Active people)", [])
         + detail.get("Warning: a person with targets is Inactive", [])),
        ("Assignments: every row is OK (key, FromMonth, Event, team, one row per person per month, TargetFollows applied)",
         f'=IF(COUNTIF(Assignments!${_col(ASSIGN_SHEET_COLS, "RowCheck")}$2:${_col(ASSIGN_SHEET_COLS, "RowCheck")}${A_LAST},"ERROR*")=0,"OK","ERROR")',
         "Filter Assignments.RowCheck on ERROR; the text says what to fix. TargetFollows = No: run structure_model.py build.",
         [d for n, _, ds in results if n.startswith("Assignments") or n.startswith("No person in two teams") or n.startswith("TargetFollows")
          for d in ds]),
        ("Targets: every row is OK (an assignment that month, not after Left, one row per person per month, Org row)",
         f'=IF(COUNTIF(Targets!${_col(TARGET_SHEET_COLS, "RowCheck")}$2:${_col(TARGET_SHEET_COLS, "RowCheck")}${T_LAST},"ERROR*")=0,"OK","ERROR")',
         "Filter Targets.RowCheck on ERROR. No assignment: add a Join / Transfer row. After Left: move the rows to a vacant seat "
         "(TargetFollows = No + build) or delete them.",
         [d for n, _, ds in results if n.startswith("Targets") or n.startswith("Every target row") or n.startswith("No target after")
          or n.startswith("Every target team has exactly one Org row valid in that month") for d in ds]),
        ("Vacant seats (9001+) have no person: no Odoo user, no role",
         f'=IF(SUMPRODUCT(ISNUMBER({U})*({U}>={VACANT_MIN_KEY}))=0,"OK","ERROR")', "Remove the Odoo user or the role from the vacant seat.",
         detail.get("Vacant seats (9001+) have no person: no Odoo user, no role", [])),
        ("Every target team has exactly one Org row valid in each month with targets (sheet Target_Months)",
         f'=IF(COUNTIF(Target_Months!$E$2:$E${tm_end},"ERROR")=0,"OK","ERROR")',
         "Filter Target_Months on ERROR. 0 = no Org row covers that month: add a row or widen ValidFrom/ValidTo. 2+ = two rows overlap. "
         "'(no team)' = a target row in sales_targets.xlsx has no SalesTeamKey.",
         detail.get("Every target team has exactly one Org row valid in each target month", [])),
        ("Org: every row is OK (director, dates, overlap, keys, segment)",
         f'=IF(COUNTIF({OR},"ERROR*")=0,"OK","ERROR")', "Filter Org.RowCheck on ERROR; the text says what to fix.",
         [d for n in ("ValidFrom / ValidTo are YYYY-MM and From <= To", "Teams with targets have a DirectorKey",
                      "Validity ranges of the same team don't overlap", "SegmentKey is in sheet segment and matches Segment",
                      "Every role key in Org exists in People", "No vacant seat (9001+) holds a role",
                      "A team's name, company and segment are the same on all its rows", "No stray spaces or tabs in keys") for d in detail.get(n, [])]),
        ("Org warnings (a leaver / Inactive person holds a role, an active B2B/B2C team without director)",
         f'=IF(COUNTIF({OR},"WARNING*")=0,"OK","WARNING")', "Close the role row at LeftMonth and add the replacement; or assign a director.",
         detail.get("Warning: a person who left (or is Inactive) holds a role", []) + detail.get("Warning: an active B2B / B2C team has no DirectorKey", [])),
        ("OdooUsers point to a SalespersonKey in People",
         f'=IF(SUMPRODUCT(({U}<>"")*(COUNTIF({P_KEYS},{U})=0))=0,"OK","ERROR")', "Add the person to People or fix the key.",
         detail.get("OdooUsers point to a SalespersonKey in People", [])),
        ("Warning: a person has more than one Odoo user",
         f'=IF(SUMPRODUCT(({U}<>"")*(COUNTIF({U},{U})>1))=0,"OK","WARNING")', "Usually fine (one person, several Odoo logins).",
         detail.get("Warning: a person has more than one Odoo user", [])),
        ("OdooTeams point to a TeamKey in Org (or SALESPERSON)",
         f'=IF(SUMPRODUCT(({OT}<>"")*({OT}<>"{FOLLOWS_SALESPERSON}")*(COUNTIF({O("TeamKey")},{OT})=0))=0,"OK","ERROR")',
         "Add the team to Org or fix the key.", detail.get("OdooTeams point to a TeamKey in Org (or SALESPERSON)", [])),
        ("Warning: two Odoo teams point to the same team",
         f'=IF(SUMPRODUCT(({OT}<>"")*({OT}<>"{FOLLOWS_SALESPERSON}")*(COUNTIF({OT},{OT})>1))=0,"OK","WARNING")',
         "Check in Odoo whether one of them is a duplicate.", detail.get("Warning: two Odoo teams point to the same team", [])),
        ("Role_View is up to date",
         f'=IF(SUMPRODUCT(({O("TeamLeaderKey")}<>"")+({O("ManagerKey")}<>"")+({O("DirectorKey")}<>""))={role_rows},"OK","WARNING")',
         "Role_View, Org_View and Targets_By_Person are rebuilt by: python structure_model.py build ... (close Excel first).", []),
    ]
    for name, formula, fix, details in checks:
        ws.append([name, formula, fix, "; ".join(details[:30]) + (f" ... {len(details) - 30} more" if len(details) > 30 else "") or None])
    for row in range(2, len(checks) + 2):
        for c in (1, 3, 4):
            ws.cell(row, c).alignment = Alignment(wrap_text=True, vertical="top")
    _status_formats(ws, "B", len(checks) + 1)
    _protect(ws)


README = [
    ("Sales Target Structure", None),
    ("What this file is", "The ONE file for sales people, teams, who owns which team (Team Leader, Manager, Director) and the "
     "monthly targets. Every fact is typed once. Upload only this file: the ETL builds the target table from it. "
     "sales_targets.xlsx is GENERATED from it (structure_model.py export) -- never edit that file."),
    ("Sheets you edit", "People, Org, Assignments, Targets. OdooUsers, OdooTeams, channel and segment rarely change. "
     "Yellow cells = you type. Grey cells = formulas or filled by the script (the sheets are protected so they can't be typed "
     "over). RowCheck says OK or what is wrong. To remove a row, clear its yellow cells."),
    ("Where each fact lives", "Team membership and channel by month: Assignments. Amounts: Targets (Year, Month, SalespersonKey, "
     "Target_Revenue, Target_Volume, ASP_LY, ASP_ThisYear). Team name / company / city / segment / leader / manager / director: Org. "
     "Name, Seller, today's channel: People. People.TeamKey, Status and LeftMonth are computed from Assignments."),
    ("Assignments rule", "A person's team for a month = their latest Assignments row with FromMonth <= that month. Events: Join "
     "(first team, or back after Left), Transfer (another team), Change (same team, new channel), Left (FromMonth = the first "
     "month they are gone; LeftMonth = the month before). Channel blank = unchanged."),
    ("HOW TO 1 - change a target", "Targets sheet: find the row (filter Year, Month, SalespersonKey) and type the new "
     "Target_Revenue (and Target_Volume / ASP). A new month: add a row with Year, Month, SalespersonKey and the amounts. Nothing "
     "else: team, company, city, segment and channel fill in. The Director rows update by themselves."),
    ("HOW TO 2 - move a person", "Assignments: add a row: SalespersonKey, the new SalesTeamKey, FromMonth = first month in the new "
     "team, Event = Transfer (Channel only if it changes). TargetFollows = Yes (default): their target rows go with them (from "
     "FromMonth their targets count in the new team). TargetFollows = No: run build -- their targets from FromMonth stay in the old "
     "team on a new vacant seat (9001+), and they start with no target in the new team; add their new rows in Targets when known."),
    ("HOW TO 3 - a person leaves + replacement", "Assignments: add a row: SalespersonKey, Event = Left, FromMonth = the first "
     "month they are gone, SalesTeamKey blank. Their targets from that month on must go: TargetFollows = No + build moves them to "
     "a vacant seat in their team (or delete those Targets rows). Replacement: add the new person in People (next free key), a "
     "Join row in Assignments (their team, FromMonth, Channel), then in Targets replace the vacant seat key by the new person's "
     "key for the months they cover."),
    ("HOW TO 4 - a new joiner", "People: add SalespersonKey (next free key), Name, Seller = Yes, DistributionChannel + ChannelKey "
     "(and their Odoo user in OdooUsers). Assignments: one Join row (SalesTeamKey, FromMonth, Channel). Targets: one row per month."),
    ("Seller (People)", "Yes = a real salesperson. No = not a salesperson (admin, back office, placeholder): Status Inactive; their "
     "Odoo sales count in company and channel totals but never as a person."),
    ("Roll-up rule", "Salesperson -> Team Leader -> Manager -> Director. A team reports to its Team Leader. No leader: to its Manager. "
     "No manager: straight to the Director. Team Leader and Manager are optional; every team with targets needs a Director."),
    ("Scope target", "A leader / manager / director owns the Salesperson targets of every team they hold a role on in that month. "
     "Their own quota (their Salesperson rows) is part of that scope, never added on top: Scope = Own quota + Team excl. own."),
    ("Change or end a role (Org)", "1) On the current row, set ValidTo to the last month of the old setup (e.g. 2026-06). "
     "2) Copy the row, set ValidFrom = the next month (2026-07), ValidTo = 9999-12, and change the people. Never overwrite an old row."),
    ("Vacant seats", "Keys 9001+ are vacant seats, not people: their targets count in the team's scope with 0 sales. They never "
     "hold a role or an Odoo user."),
    ("Dates", "FromMonth, ValidFrom, ValidTo and LeftMonth are YYYY-MM text, both months included. 9999-12 means still valid."),
    ("Checks", "Every result on the Checks sheet must be OK (warnings are for you to look at)."),
    ("Rebuild / export", "python Input/tools/structure_model.py build Input/Sales_Target_Structure.xlsx (close Excel first; your rows "
     "are kept, a backup goes to Input/_backup). Then, for the copy the ETL fallback reads: python Input/tools/structure_model.py "
     "export Input/Sales_Target_Structure.xlsx Input/sales_targets.xlsx"),
]


def write_readme(wb):
    ws = wb.create_sheet("README", 0)
    ws.column_dimensions["A"].width = 38
    ws.column_dimensions["B"].width = 130
    for i, (a, b) in enumerate(README, start=1):
        ws.cell(i, 1, a).font = Font(bold=True, size=14 if b is None else 11)
        if b:
            ws.cell(i, 2, b).alignment = Alignment(wrap_text=True, vertical="top")
            ws.cell(i, 1).alignment = Alignment(vertical="top")
    _protect(ws)


def _backup(out: Path):
    if out.exists():
        backup = out.parent / "_backup" / f"{out.stem}_{datetime.now():%Y%m%d_%H%M%S}{out.suffix}"
        backup.parent.mkdir(exist_ok=True)
        shutil.copy2(out, backup)
        print(f"backup: {backup}")


def write_workbook(out: Path, s: dict[str, pd.DataFrame]):
    if (out.parent / f"~${out.name}").exists():
        sys.exit(f"{out.name} looks open in Excel (~$ lock file). Close it and run again.")
    _backup(out)
    s = dict(s)
    s["People"] = s["People"].sort_values("SalespersonKey", kind="stable").reset_index(drop=True)
    s["Assignments"] = s["Assignments"].sort_values(["SalespersonKey", "FromMonth", "SheetRow"], kind="stable").reset_index(drop=True)
    s["Assignments"]["SheetRow"] = range(2, len(s["Assignments"]) + 2)
    t = targets_frame(s)
    view = role_view(s["People"], s["Org"])
    wb = Workbook()
    wb.remove(wb.active)
    write_readme(wb)
    write_people(wb, s["People"], latest_target_team(t))
    write_org(wb, s["Org"])
    write_assignments(wb, s["Assignments"])
    write_targets_sheet(wb, s["Targets"])
    write_org_view(wb, t, s)
    write_targets_by_person(wb, t, s)
    write_role_view(wb, view)
    tm_end = write_target_months(wb, t)
    write_checks(wb, tm_end, len(view), run_checks(t, s) + ss.checks(model_sheets(s)))
    write_passthrough(wb, s)
    wb.calculation.fullCalcOnLoad = True
    wb.active = wb.sheetnames.index("Assignments")
    wb.save(out)
    print(f"wrote {out}: {len(s['People'])} people, {len(s['Org'])} Org rows, {len(s['Assignments'])} assignments, "
          f"{len(s['Targets'])} target rows, {len(view)} role rows")


def check(structure_path: str) -> int:
    s = read_structure(structure_path)
    t = targets_frame(s)
    worst = 0
    for name, result, details in run_checks(t, s) + ss.checks(model_sheets(s)):
        print(f"[{result:7}] {name}")
        for d in details[:20]:
            print(f"            {d}")
        if len(details) > 20:
            print(f"            ... {len(details) - 20} more")
        worst = max(worst, {"OK": 0, "WARNING": 0, "ERROR": 1}[result])
    names = dict(zip(s["People"]["SalespersonKey"], s["People"]["Name"]))
    sp = salesperson_targets(t)
    for year in sorted(sp["Year"].astype(int).unique()):
        sy = sp[sp["Year"].eq(year)]
        print(f"\n{year}: group {sy['Target_Revenue'].sum():,.2f}; " + "; ".join(
            f"{c} {v:,.2f}" for c, v in sy.groupby("Company")["Target_Revenue"].sum().items()))
        sc = scope_targets(t, s["Org"], year)
        seg = sy.groupby(sy["SalesSegment"].map(_text).str.upper())["Target_Revenue"].sum()
        for r in sc.sort_values(["Role", "Scope"], ascending=[True, False]).itertuples():
            print(f"  {r.Role:11} {r.PersonKey:>4} {names.get(r.PersonKey, '?'):22} teams {r.Teams:>2}  own {r.OwnQuota:>14,.2f}"
                  f"  team excl. own {r.Team_ExclOwn:>14,.2f}  scope {r.Scope:>14,.2f}")
        d = sc[sc["Role"].eq("Director")]["Scope"].sum()
        print(f"  directors' scopes {d:,.2f} vs group {sy['Target_Revenue'].sum():,.2f} "
              f"({'OK' if abs(d - sy['Target_Revenue'].sum()) < 1 else 'DIFFERENT'}); segments " +
              "; ".join(f"{k} {v:,.2f}" for k, v in seg.items()))
    return worst


def export(structure_path: str, out_path: str) -> int:
    s = ss.read(structure_path)
    problems = ss.errors(s)
    if problems:
        print("not exported, fix these first:\n  " + "\n  ".join(problems[:40]))
        return 1
    t = ss.build_targets(s)
    out = Path(out_path)
    if (out.parent / f"~${out.name}").exists():
        sys.exit(f"{out.name} looks open in Excel (~$ lock file). Close it and run again.")
    _backup(out)
    ss.write_targets(t, out)
    print(f"wrote {out}: {len(t)} rows; " + "; ".join(
        f"{y} {lv} {v:,.2f}" for (y, lv), v in t.groupby(["Year", "TargetLevel"])["Target_Revenue"].sum().items()))
    return 0


COMPARE_KEY = ["Year", "Month", "TargetLevel", "SalespersonKey"]
NUMBERS = ["Target_Revenue", "Target_Volume", "ASP_LY", "ASP_ThisYear"]
STRICT_TEXT = ["SalesTeamKey", "DistributionChannel", "Salesperson", "Company", "SalesSegment", "Currency", "YearMonth"]
SOFT_TEXT = ["SalesTeam", "City"]  # 2025 rows had trailing spaces / blanks; the loader trims and fills blanks from Org


def compare(new_path: str, ref_path: str) -> int:
    """Cell by cell on COMPARE_KEY. Exit 1 when a row, key, team, channel or Salesperson amount differs. Director rows
    (validation only, never in a total) may differ by less than 1 LYD, the ETL's own tolerance."""
    new, ref = (pd.read_excel(p, sheet_name="Targets") for p in (new_path, ref_path))
    bad = 0
    print(f"rows: new {len(new)}, reference {len(ref)}; columns {'same' if list(new.columns) == list(ref.columns) else 'DIFFERENT'}")
    if list(new.columns) != list(ref.columns):
        print(f"  new {list(new.columns)}\n  ref {list(ref.columns)}")
        bad += 1
    for name, frame in (("new", new), ("reference", ref)):
        dup = frame.duplicated(COMPARE_KEY).sum()
        if dup:
            print(f"  {name}: {dup} duplicate keys")
            bad += 1
    m = ref.merge(new, on=COMPARE_KEY, how="outer", suffixes=("_ref", "_new"), indicator=True)
    only = m[m["_merge"].ne("both")]
    if len(only):
        print(f"  rows in one file only: {len(only)}")
        print(only[COMPARE_KEY + ["_merge"]].head(20).to_string())
        bad += 1
    both = m[m["_merge"].eq("both")]
    show = lambda v: "" if pd.isna(v) else str(v)
    for col in [c for c in ref.columns if c not in COMPARE_KEY]:
        a, b = both[f"{col}_ref"], both[f"{col}_new"]
        if col in NUMBERS or col == "CompanyKey":
            x, y = pd.to_numeric(a, errors="coerce"), pd.to_numeric(b, errors="coerce")
            differ = ~((x == y) | (x.isna() & y.isna()))
            director = both["TargetLevel"].astype(str).str.lower().eq("director")
            small = differ & director & ((x - y).abs() < 1)
            for r in both[small].itertuples():
                print(f"  note: Director check row {r.Year}-{r.Month:02d} {getattr(r, 'SalesSegment_ref')} {col}: reference "
                      f"{getattr(r, col + '_ref'):,.2f}, generated {getattr(r, col + '_new'):,.2f} (= the exact sum of its people)")
            differ = differ & ~small
        elif col == "TargetDate":
            differ = pd.to_datetime(a) != pd.to_datetime(b)
        else:
            raw = a.map(show) != b.map(show)
            differ = a.map(show).str.strip() != b.map(show).str.strip()
            if col in SOFT_TEXT:
                cosmetic = raw & ~differ
                filled = differ & a.map(show).str.strip().eq("")
                if cosmetic.any() or filled.any():
                    pairs = both[cosmetic | filled][[f"{col}_ref", f"{col}_new"]].drop_duplicates().values.tolist()
                    print(f"  note: {col}: {int(cosmetic.sum())} trailing-space fixes, {int(filled.sum())} blanks filled from Org: {pairs}")
                differ = differ & ~filled
            elif raw.any() and not differ.any():
                print(f"  note: {col}: {int(raw.sum())} trailing-space fixes")
        if differ.any():
            bad += 1
            print(f"  DIFFERENT {col}: {int(differ.sum())} rows")
            print(both[differ][COMPARE_KEY + [f"{col}_ref", f"{col}_new"]].head(15).to_string())
    for name, frame in (("reference", ref), ("new", new)):
        sp = frame[frame["TargetLevel"].astype(str).str.lower().eq("salesperson")]
        print(f"  {name}: Salesperson totals " + "; ".join(f"{y} {v:,.2f}" for y, v in sp.groupby("Year")["Target_Revenue"].sum().items())
              + f"; rows {len(sp)}; people {sp['SalespersonKey'].nunique()}; teams {sp['SalesTeamKey'].nunique()}")
    print("IDENTICAL (amounts, keys, teams, channels)" if not bad else f"{bad} difference group(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    cmd, args = (sys.argv[1] if len(sys.argv) > 1 else ""), sys.argv[2:]
    if cmd == "migrate-assignments" and len(args) == 2:
        structure = read_structure(args[1])
        if "Assignments" in structure:
            sys.exit(f"{args[1]} already has an Assignments sheet.")
        write_workbook(Path(args[1]), migrate_assignments(read_targets(args[0]), structure))
        sys.exit(check(args[1]))
    if cmd == "build" and len(args) == 1:
        sheets, notes = apply_target_follows(read_structure(args[0]))
        print("\n".join(notes) or "no TargetFollows = No rows to apply")
        write_workbook(Path(args[0]), sheets)
        sys.exit(check(args[0]))
    if cmd == "export" and len(args) == 2:
        sys.exit(export(*args))
    if cmd == "compare" and len(args) == 2:
        sys.exit(compare(*args))
    if cmd == "check" and len(args) == 1:
        sys.exit(check(args[0]))
    sys.exit(__doc__)
