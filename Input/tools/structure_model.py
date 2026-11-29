"""
structure_model.py -- builds and maintains Sales_Target_Structure.xlsx: who owns which sales team, month by month.

Usage
  python structure_model.py build <sales_targets.xlsx> <Sales_Target_Structure.xlsx> [SalesTeam.xlsx]
      First run: creates the workbook, pre-filled with the org as known on 2026-11-19.
      Later runs: keeps every People and Teams row you typed, appends people and teams that are new in
      sales_targets.xlsx, then rebuilds Role_View, Target_Months, Checks and README. The previous file is
      copied to Input/_backup first. Close the workbook in Excel before running.
  python structure_model.py check <sales_targets.xlsx> <Sales_Target_Structure.xlsx>
      Prints the same checks as the Checks sheet (computed in Python, no Excel needed) and the target
      totals per director / manager / team leader scope. Exit code 1 when a check is ERROR.

Rules (see the README sheet)
  * Targets live only in sales_targets.xlsx. This file never holds money.
  * Roll-up: a team reports to its Team Leader; no leader -> its Manager; no manager -> its Director.
  * Team Leader and Manager are optional, Director is required. One person may hold roles on many teams.
  * Point-in-time: one Teams row per team per validity period (ValidFrom..ValidTo, YYYY-MM, both inclusive).
    A change closes the old row (ValidTo) and adds a new one; history is never overwritten.
  * PersonKey = SalespersonKey, so a manager's own quota and their manager role are the same person.
  * Vacant seats (SalespersonKey 9001+) can never hold a role.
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
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

VACANT_MIN_KEY = 9001
OPEN_END = "9999-12"
DEFAULT_FROM = "2025-01"
MAX_ROWS = 500  # formula / validation range of People and Teams

PEOPLE_COLS = ["PersonKey", "PersonName", "Status", "LeftMonth", "Notes"]
TEAM_COLS = ["SalesTeamKey", "SalesTeam", "Company", "SalesSegment", "Region", "City",
             "TeamLeaderKey", "TeamLeaderName", "ManagerKey", "ManagerName", "DirectorKey", "DirectorName",
             "ReportsToKey", "ReportsToLevel", "ValidFrom", "ValidTo", "Notes", "RowCheck", "_Issues", "_LeftRoles"]
TEAM_INPUT = ["SalesTeamKey", "SalesTeam", "Company", "SalesSegment", "Region", "City",
              "TeamLeaderKey", "ManagerKey", "DirectorKey", "ValidFrom", "ValidTo", "Notes"]
ROLE_COLS = [("TeamLeaderKey", "Team Leader"), ("ManagerKey", "Manager"), ("DirectorKey", "Director")]

# Org as of 2026-11-19 (Input/sales_targets_v2_MODEL_GUIDE.md section 1b), valid from 2025-01.
SEED_DIRECTORS = {"B2B": 54, "B2C": 42}
SEED_MANAGERS = {"TK-WST-BB": 34, "TK-CNT-BB": 34, "TK-EST-BB": 37, "MJ-EST-BB": 53}
SEED_LEADERS = {"MJ-BEN-BC-01": 63}
SEED_LEFT = {25: "Firas Alshami", 2: "Abdala Baitelmal", 18: "Ashraf", 69: "Yousuf Mousa",
             15: "Anas Alshlmany", 44: "Mohamed Qataf"}

HEADER_FILL = PatternFill("solid", fgColor="1F4E78")
INPUT_FILL = PatternFill("solid", fgColor="FFF2CC")     # cells you edit
FORMULA_FILL = PatternFill("solid", fgColor="EDEDED")   # formulas, do not type
HEADER_FONT = Font(bold=True, color="FFFFFF")
RED_FILL = PatternFill("solid", fgColor="F8CBAD")
GREEN_FILL = PatternFill("solid", fgColor="C6EFCE")
AMBER_FILL = PatternFill("solid", fgColor="FFEB9C")


# ----------------------------------------------------------------------------------------------- reading
def _key(v):
    """An int key or None (blank / text that is not a number)."""
    if v is None or (isinstance(v, float) and pd.isna(v)) or (isinstance(v, str) and not v.strip()):
        return None
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return None


def _text(v) -> str:
    return "" if v is None or (isinstance(v, float) and pd.isna(v)) else str(v).strip()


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


def read_targets(path: str) -> pd.DataFrame:
    """TargetLevel = Salesperson rows of sales_targets.xlsx with a clean YearMonth (from Year and Month)."""
    t = pd.read_excel(path, sheet_name="Targets")
    t = t[t["Year"].notna() & t["Month"].notna()].copy()
    t["YearMonth"] = t["Year"].astype(int).astype(str) + "-" + t["Month"].astype(int).astype(str).str.zfill(2)
    t["SalesTeamKey"] = t["SalesTeamKey"].map(_text)
    t["Level"] = t["TargetLevel"].map(_text).str.lower()
    return t


def read_salesteam(path: str | None) -> pd.DataFrame | None:
    if not path or not Path(path).exists():
        return None
    st = pd.read_excel(path, sheet_name="salesteam")
    st["TeamKey"] = st["TeamKey"].map(_text)
    return st


def read_structure(path: str) -> tuple[pd.DataFrame, pd.DataFrame]:
    """People and Teams as typed (formula columns ignored)."""
    wb = load_workbook(path, data_only=False)
    out = []
    for sheet, cols in (("People", PEOPLE_COLS), ("Teams", TEAM_INPUT)):
        ws = wb[sheet]
        header = [_text(c.value) for c in ws[1]]
        rows = []
        for r in ws.iter_rows(min_row=2, values_only=True):
            rec = {h: r[i] for i, h in enumerate(header) if h and i < len(r)}
            if all(_text(rec.get(c)) == "" for c in cols[:2]):
                continue
            rows.append({c: rec.get(c) for c in cols})
        out.append(pd.DataFrame(rows, columns=cols))
    people, teams = out
    people["PersonKey"] = people["PersonKey"].map(_key)
    people["LeftMonth"] = people["LeftMonth"].map(_ym)
    for c in ("TeamLeaderKey", "ManagerKey", "DirectorKey"):
        teams[c] = teams[c].map(_key)
    for c in ("ValidFrom", "ValidTo"):
        teams[c] = teams[c].map(_ym)
    teams["SalesTeamKey"] = teams["SalesTeamKey"].map(_text)
    return people, teams


# ----------------------------------------------------------------------------------------------- seeding / merging
def latest_names(t: pd.DataFrame) -> pd.Series:
    """Per SalespersonKey the name on its latest target month."""
    s = t[t["SalespersonKey"].notna()].sort_values("YearMonth")
    s = s.assign(SalespersonKey=s["SalespersonKey"].astype(int))
    return s.groupby("SalespersonKey")["Salesperson"].last().map(_text)


def seed_people(t: pd.DataFrame) -> pd.DataFrame:
    names = latest_names(t)
    last_month = t[t["Level"].eq("salesperson") & t["SalespersonKey"].notna()].assign(
        SalespersonKey=lambda d: d["SalespersonKey"].astype(int)).groupby("SalespersonKey")["YearMonth"].max()
    rows = []
    for key, name in names.sort_index().items():
        left = key in SEED_LEFT
        note = ""
        if key >= VACANT_MIN_KEY:
            note = "Vacant seat (not a person): cannot hold a role"
        elif left:
            note = "Left per model guide 2026-11-19; LeftMonth = last target month, please check"
        rows.append({"PersonKey": int(key), "PersonName": name, "Status": "Left" if left else "Active",
                     "LeftMonth": last_month.get(key, "") if left else "", "Notes": note})
    return pd.DataFrame(rows, columns=PEOPLE_COLS)


def team_attributes(t: pd.DataFrame, salesteam: pd.DataFrame | None) -> pd.DataFrame:
    """One row per SalesTeamKey of the Salesperson targets: the most common name, company, segment and city."""
    s = t[t["Level"].eq("salesperson") & t["SalesTeamKey"].ne("")]
    mode = lambda v: v.map(_text).replace("", pd.NA).dropna().mode().iloc[0] if v.map(_text).ne("").any() else ""
    a = s.groupby("SalesTeamKey").agg(SalesTeam=("SalesTeam", mode), Company=("Company", mode),
                                      SalesSegment=("SalesSegment", mode), City=("City", mode)).reset_index()
    region = {}
    if salesteam is not None and "Territory" in salesteam:
        region = {k: _text(v) for k, v in zip(salesteam["TeamKey"], salesteam["Territory"])}
    a["Region"] = a["SalesTeamKey"].map(lambda k: region.get(k, ""))
    return a


def default_team_row(attr: pd.Series, seeded: bool) -> dict:
    key = attr["SalesTeamKey"]
    return {"SalesTeamKey": key, "SalesTeam": attr["SalesTeam"], "Company": attr["Company"],
            "SalesSegment": attr["SalesSegment"], "Region": attr["Region"], "City": attr["City"],
            "TeamLeaderKey": SEED_LEADERS.get(key) if seeded else None,
            "ManagerKey": SEED_MANAGERS.get(key) if seeded else None,
            "DirectorKey": SEED_DIRECTORS.get(_text(attr["SalesSegment"]).upper()),
            "ValidFrom": DEFAULT_FROM, "ValidTo": OPEN_END,
            "Notes": "" if seeded else f"Added {datetime.now():%Y-%m-%d}: director by segment, please check"}


def merge(t: pd.DataFrame, salesteam, existing: tuple[pd.DataFrame, pd.DataFrame] | None):
    """(people, teams, added) -- existing rows kept as typed, new people / teams appended."""
    attrs = team_attributes(t, salesteam)
    if existing is None:
        people = seed_people(t)
        teams = pd.DataFrame([default_team_row(r, True) for _, r in attrs.iterrows()], columns=TEAM_INPUT)
        return people, teams, {"people": list(people["PersonKey"]), "teams": list(teams["SalesTeamKey"])}
    people, teams = existing
    names = latest_names(t)
    new_keys = [k for k in names.index if k not in set(people["PersonKey"].dropna().astype(int))]
    add_p = pd.DataFrame([{"PersonKey": int(k), "PersonName": names[k], "Status": "Active", "LeftMonth": "",
                           "Notes": ("Vacant seat (not a person): cannot hold a role" if k >= VACANT_MIN_KEY
                                     else f"Added {datetime.now():%Y-%m-%d} from sales_targets.xlsx")} for k in new_keys],
                         columns=PEOPLE_COLS)
    new_teams = attrs[~attrs["SalesTeamKey"].isin(set(teams["SalesTeamKey"]))]
    add_t = pd.DataFrame([default_team_row(r, False) for _, r in new_teams.iterrows()], columns=TEAM_INPUT)
    people = pd.concat([people.astype(object), add_p.astype(object)], ignore_index=True) if len(add_p) else people
    teams = pd.concat([teams.astype(object), add_t.astype(object)], ignore_index=True) if len(add_t) else teams
    return people, teams, {"people": new_keys, "teams": list(new_teams["SalesTeamKey"])}


# ----------------------------------------------------------------------------------------------- the model (shared with check)
def months_between(a: str, b: str) -> list[str]:
    y, m = int(a[:4]), int(a[5:7])
    out = []
    while f"{y:04d}-{m:02d}" <= b:
        out.append(f"{y:04d}-{m:02d}")
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def role_view(people: pd.DataFrame, teams: pd.DataFrame) -> pd.DataFrame:
    names = dict(zip(people["PersonKey"], people["PersonName"]))
    rows = []
    for _, r in teams.iterrows():
        seen = set()
        for col, role in ROLE_COLS:
            k = r[col]
            if k is None or pd.isna(k):
                continue
            k = int(k)
            rows.append({"PersonKey": k, "PersonName": names.get(k, "?? not in People"), "Role": role,
                         "SalesTeamKey": r["SalesTeamKey"], "SalesTeam": r["SalesTeam"],
                         "ReportsHere": "Yes" if reports_to(r) == k and k not in seen else "",
                         "ValidFrom": r["ValidFrom"], "ValidTo": r["ValidTo"]})
            seen.add(k)
    order = {"Director": 0, "Manager": 1, "Team Leader": 2}
    v = pd.DataFrame(rows, columns=["PersonKey", "PersonName", "Role", "SalesTeamKey", "SalesTeam", "ReportsHere",
                                    "ValidFrom", "ValidTo"])
    return v.sort_values(["Role", "PersonName", "SalesTeamKey", "ValidFrom"], key=lambda s: s.map(order) if s.name == "Role" else s)


def reports_to(r) -> int | None:
    for col in ("TeamLeaderKey", "ManagerKey", "DirectorKey"):
        if r[col] is not None and not pd.isna(r[col]):
            return int(r[col])
    return None


def run_checks(t: pd.DataFrame, people: pd.DataFrame, teams: pd.DataFrame) -> list[tuple[str, str, list[str]]]:
    """[(check, OK / ERROR / WARNING, details)] -- the same rules as the Checks sheet."""
    out = []
    pk = people["PersonKey"].dropna().astype(int)
    known = set(pk)
    status = dict(zip(people["PersonKey"], people["Status"].map(_text)))
    left_month = dict(zip(people["PersonKey"], people["LeftMonth"].map(_text)))

    bad_dates = [f"{r.SalesTeamKey} {r.ValidFrom!r}..{r.ValidTo!r}" for r in teams.itertuples()
                 if len(r.ValidFrom) != 7 or len(r.ValidTo) != 7 or r.ValidFrom[4] != "-" or r.ValidTo[4] != "-"
                 or r.ValidFrom > r.ValidTo]
    out.append(("ValidFrom / ValidTo are YYYY-MM and From <= To", "ERROR" if bad_dates else "OK", bad_dates))
    ok_teams = teams[~teams.apply(lambda r: f"{r.SalesTeamKey} {r.ValidFrom!r}..{r.ValidTo!r}" in bad_dates, axis=1)]

    s = t[t["Level"].eq("salesperson")]
    no_team = s[s["SalesTeamKey"].eq("")]
    out.append(("Every Salesperson target row has a SalesTeamKey", "ERROR" if len(no_team) else "OK",
                [f"{r.YearMonth} {r.Salesperson} ({r.SalespersonKey})" for r in no_team.itertuples()]))
    tm = s[s["SalesTeamKey"].ne("")][["SalesTeamKey", "YearMonth"]].drop_duplicates()
    coverage = []
    for r in tm.itertuples():
        n = int(((ok_teams["SalesTeamKey"] == r.SalesTeamKey) & (ok_teams["ValidFrom"] <= r.YearMonth)
                 & (ok_teams["ValidTo"] >= r.YearMonth)).sum())
        if n != 1:
            coverage.append(f"{r.SalesTeamKey} {r.YearMonth}: {n} Teams rows")
    out.append(("Every target team has exactly one Teams row valid in each target month", "ERROR" if coverage else "OK", coverage))

    no_dir = [f"{r.SalesTeamKey} {r.ValidFrom}..{r.ValidTo}" for r in teams.itertuples() if r.DirectorKey is None or pd.isna(r.DirectorKey)]
    out.append(("Every Teams row has a DirectorKey", "ERROR" if no_dir else "OK", no_dir))

    overlap = []
    for key, g in ok_teams.groupby("SalesTeamKey"):
        g = g.sort_values("ValidFrom").reset_index(drop=True)
        for i in range(1, len(g)):
            if g.loc[i, "ValidFrom"] <= g.loc[i - 1, "ValidTo"]:
                overlap.append(f"{key}: {g.loc[i-1,'ValidFrom']}..{g.loc[i-1,'ValidTo']} and {g.loc[i,'ValidFrom']}..{g.loc[i,'ValidTo']}")
    out.append(("Validity ranges of the same team don't overlap", "ERROR" if overlap else "OK", overlap))

    unknown, vacant = [], []
    for r in teams.itertuples():
        for col, role in ROLE_COLS:
            k = getattr(r, col)
            if k is None or pd.isna(k):
                continue
            if int(k) not in known:
                unknown.append(f"{r.SalesTeamKey} {role} {int(k)}")
            if int(k) >= VACANT_MIN_KEY:
                vacant.append(f"{r.SalesTeamKey} {role} {int(k)}")
    out.append(("Every key in Teams exists in People", "ERROR" if unknown else "OK", unknown))
    out.append(("No vacant seat (9001+) holds a role", "ERROR" if vacant else "OK", vacant))

    dup = sorted(set(pk[pk.duplicated()]))
    out.append(("PersonKey is unique in People", "ERROR" if dup else "OK", [str(k) for k in dup]))
    missing = sorted(set(s["SalespersonKey"].dropna().astype(int)) - known)
    out.append(("Every SalespersonKey of the targets is in People", "ERROR" if missing else "OK", [str(k) for k in missing]))

    left = []
    for r in teams.itertuples():
        for col, role in ROLE_COLS:
            k = getattr(r, col)
            if k is None or pd.isna(k) or status.get(int(k)) != "Left":
                continue
            lm = left_month.get(int(k), "")
            if not lm or r.ValidTo > lm:
                left.append(f"{int(k)} {role} of {r.SalesTeamKey} until {r.ValidTo} (left {lm or 'month not given'})")
    out.append(("A person who left holds no role after their LeftMonth", "WARNING" if left else "OK", left))
    return out


def org_month(t: pd.DataFrame, teams: pd.DataFrame) -> pd.DataFrame:
    """YearMonth x SalesTeamKey -> roles, for every team-month that has Salesperson targets."""
    s = t[t["Level"].eq("salesperson") & t["SalesTeamKey"].ne("")]
    tm = s[["SalesTeamKey", "YearMonth"]].drop_duplicates()
    m = tm.merge(teams, on="SalesTeamKey", how="left")
    m = m[(m["ValidFrom"] <= m["YearMonth"]) & (m["ValidTo"] >= m["YearMonth"])]
    m = m.assign(ReportsToKey=m.apply(reports_to, axis=1))
    return m[["YearMonth", "SalesTeamKey", "TeamLeaderKey", "ManagerKey", "DirectorKey", "ReportsToKey"]]


def scope_targets(t: pd.DataFrame, teams: pd.DataFrame, year: int) -> pd.DataFrame:
    """Per person and level: scope target (each team once per person), own quota inside the scope, team excl. own."""
    s = t[t["Level"].eq("salesperson") & t["SalesTeamKey"].ne("") & t["Year"].eq(year)].copy()
    s["SalespersonKey"] = s["SalespersonKey"].astype(int)
    om = org_month(t, teams)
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


def write_people(wb, people: pd.DataFrame):
    ws = wb.create_sheet("People")
    _header(ws, PEOPLE_COLS, {"PersonName": 26, "Notes": 60}, {
        "PersonKey": "= SalespersonKey in sales_targets.xlsx. Never reuse a key for another person.",
        "Status": "Active or Left (dropdown).",
        "LeftMonth": "YYYY-MM, the last month the person worked. Used for the 'left but still holds a role' warning."})
    for r in people.itertuples():
        ws.append([r.PersonKey, r.PersonName, r.Status, r.LeftMonth or None, r.Notes or None])
    last = MAX_ROWS + 1
    dv = DataValidation(type="list", formula1='"Active,Left"', allow_blank=True)
    ws.add_data_validation(dv)
    dv.add(f"C2:C{last}")
    for row in range(2, last + 1):
        for c in range(1, len(PEOPLE_COLS) + 1):
            ws.cell(row, c).fill = INPUT_FILL
        ws.cell(row, 4).number_format = "@"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(PEOPLE_COLS))}{max(2, len(people) + 1)}"


def write_teams(wb, teams: pd.DataFrame):
    ws = wb.create_sheet("Teams")
    C = lambda n: _col(TEAM_COLS, n)
    _header(ws, TEAM_COLS, {"SalesTeamKey": 15, "SalesTeam": 30, "TeamLeaderName": 22, "ManagerName": 22,
                            "DirectorName": 22, "ReportsToLevel": 15, "Notes": 40, "RowCheck": 45}, {
        "TeamLeaderKey": "Optional. Pick a PersonKey from the dropdown (People sheet); the name appears on the right.",
        "ManagerKey": "Optional. The same person can manage many teams.",
        "DirectorKey": "Required.",
        "ReportsToKey": "Formula: Team Leader if set, else Manager, else Director.",
        "ValidFrom": "YYYY-MM, first month of this row (inclusive). Typed as text.",
        "ValidTo": "YYYY-MM, last month of this row (inclusive). 9999-12 = still valid. To change a role: set ValidTo "
                   "on the old row and add a new row from the next month.",
        "RowCheck": "Formula: OK, or what is wrong with this row."})
    for r in teams.itertuples():
        ws.append([r.SalesTeamKey, r.SalesTeam, r.Company, r.SalesSegment, r.Region, r.City,
                   r.TeamLeaderKey, None, r.ManagerKey, None, r.DirectorKey, None, None, None,
                   r.ValidFrom, r.ValidTo, r.Notes or None, None, None, None])
    last = MAX_ROWS + 1
    people_keys = f"People!$A$2:$A${last}"
    people_names = f"People!$B$2:$B${last}"
    key_dv = DataValidation(type="list", formula1=f"={people_keys}", allow_blank=True, showErrorMessage=True,
                            errorTitle="Unknown person", error="Pick a PersonKey from the People sheet (add the person there first).")
    key_dv.promptTitle, key_dv.prompt, key_dv.showInputMessage = "PersonKey", "Pick a key from People; the name shows on the right.", True
    ws.add_data_validation(key_dv)
    seg_dv = DataValidation(type="list", formula1='"B2B,B2C"', allow_blank=True)
    ws.add_data_validation(seg_dv)
    comp_dv = DataValidation(type="list", formula1='"Majaal,Tika"', allow_blank=True)
    ws.add_data_validation(comp_dv)
    for n in ("TeamLeaderKey", "ManagerKey", "DirectorKey"):
        key_dv.add(f"{C(n)}2:{C(n)}{last}")
    seg_dv.add(f"{C('SalesSegment')}2:{C('SalesSegment')}{last}")
    comp_dv.add(f"{C('Company')}2:{C('Company')}{last}")
    A, F, T, L, M, D = C("SalesTeamKey"), C("ValidFrom"), C("ValidTo"), C("TeamLeaderKey"), C("ManagerKey"), C("DirectorKey")
    rng = lambda col: f"${col}$2:${col}${last}"
    for row in range(2, last + 1):
        for n in TEAM_COLS:
            ws[f"{C(n)}{row}"].fill = INPUT_FILL if n in TEAM_INPUT else FORMULA_FILL
        ws[f"{F}{row}"].number_format = ws[f"{T}{row}"].number_format = "@"
        name = lambda k: f'=IF(${k}{row}="","",IFERROR(INDEX({people_names},MATCH(${k}{row},{people_keys},0)),"?? not in People"))'
        ws[f"{C('TeamLeaderName')}{row}"] = name(L)
        ws[f"{C('ManagerName')}{row}"] = name(M)
        ws[f"{C('DirectorName')}{row}"] = name(D)
        ws[f"{C('ReportsToKey')}{row}"] = f'=IF(${A}{row}="","",IF(${L}{row}<>"",${L}{row},IF(${M}{row}<>"",${M}{row},${D}{row})))'
        ws[f"{C('ReportsToLevel')}{row}"] = (f'=IF(${A}{row}="","",IF(${L}{row}<>"","Team Leader",'
                                            f'IF(${M}{row}<>"","Manager",IF(${D}{row}<>"","Director",""))))')
        unknown = lambda k: f'IF(AND(${k}{row}<>"",COUNTIF({people_keys},${k}{row})=0),"{k}{row} not in People; ","")'
        ws[f"{C('_Issues')}{row}"] = (
            f'=IF(${A}{row}="","",CONCATENATE('
            f'IF(${D}{row}="","no Director; ",""),'
            f'IF(OR(LEN(${F}{row})<>7,MID(${F}{row},5,1)<>"-",LEN(${T}{row})<>7,MID(${T}{row},5,1)<>"-"),'
            f'"ValidFrom/ValidTo must be YYYY-MM text; ",IF(${F}{row}>${T}{row},"ValidFrom after ValidTo; ","")),'
            f'IF(SUMPRODUCT(({rng(A)}=${A}{row})*({rng(F)}<=${T}{row})*({rng(T)}>=${F}{row}))>1,"overlaps another row of this team; ",""),'
            f'{unknown(L)},{unknown(M)},{unknown(D)},'
            f'IF(OR(N(${L}{row})>={VACANT_MIN_KEY},N(${M}{row})>={VACANT_MIN_KEY},N(${D}{row})>={VACANT_MIN_KEY}),"a vacant seat holds a role; ","")))')
        # roles held by someone with Status = Left past their LeftMonth (a blank LeftMonth counts: month not given)
        left = lambda k: (f'IF(AND(${k}{row}<>"",COUNTIFS({people_keys},${k}{row},People!$C$2:$C${last},"Left")>0,'
                          f'${T}{row}>IFERROR(INDEX(People!$D$2:$D${last},MATCH(${k}{row},{people_keys},0))&"","")),1,0)')
        ws[f"{C('_LeftRoles')}{row}"] = f'=IF(${A}{row}="",0,{left(L)}+{left(M)}+{left(D)})'
        ws[f"{C('RowCheck')}{row}"] = (f'=IF(${A}{row}="","",IF(${C("_Issues")}{row}<>"","ERROR: "&${C("_Issues")}{row},'
                                      f'IF(${C("_LeftRoles")}{row}>0,"WARNING: a person who left holds a role after their LeftMonth","OK")))')
    rc = C("RowCheck")
    ws.conditional_formatting.add(f"{rc}2:{rc}{last}", FormulaRule(formula=[f'${rc}2="OK"'], fill=GREEN_FILL))
    ws.conditional_formatting.add(f"{rc}2:{rc}{last}", FormulaRule(formula=[f'LEFT(${rc}2,5)="ERROR"'], fill=RED_FILL))
    ws.conditional_formatting.add(f"{rc}2:{rc}{last}", FormulaRule(formula=[f'LEFT(${rc}2,7)="WARNING"'], fill=AMBER_FILL))
    for n in ("_Issues", "_LeftRoles"):
        ws.column_dimensions[C(n)].hidden = True
    ws.auto_filter.ref = f"A1:{C('RowCheck')}{max(2, len(teams) + 1)}"


def write_role_view(wb, view: pd.DataFrame):
    ws = wb.create_sheet("Role_View")
    cols = list(view.columns)
    _header(ws, cols, {"PersonName": 26, "SalesTeam": 30, "ReportsHere": 13}, {
        "ReportsHere": "Yes = the team rolls up directly to this person (no lower role on the team).",
        "PersonKey": "Read-only. Rebuilt by structure_model.py build; re-run it after editing Teams."})
    for r in view.itertuples(index=False):
        ws.append(list(r))
    ws.auto_filter.ref = f"A1:{get_column_letter(len(cols))}{max(2, len(view) + 1)}"


def write_target_months(wb, t: pd.DataFrame):
    """Every team x month with Salesperson targets, with a formula count of the Teams rows valid that month."""
    ws = wb.create_sheet("Target_Months")
    cols = ["SalesTeamKey", "YearMonth", "Target_Revenue", "ValidTeamsRows", "Status"]
    _header(ws, cols, {"Target_Revenue": 16, "ValidTeamsRows": 16}, {
        "SalesTeamKey": "Read-only: copied from sales_targets.xlsx by structure_model.py build.",
        "ValidTeamsRows": "Formula: Teams rows of this team valid in this month. Must be exactly 1."})
    s = t[t["Level"].eq("salesperson")].assign(SalesTeamKey=lambda d: d["SalesTeamKey"].replace("", "(no team)"))
    g = s.groupby(["SalesTeamKey", "YearMonth"])["Target_Revenue"].sum().reset_index()
    last = MAX_ROWS + 1
    for i, r in enumerate(g.itertuples(), start=2):
        ws.append([r.SalesTeamKey, r.YearMonth, round(float(r.Target_Revenue), 2), None, None])
        tk, vf, vt = (_col(TEAM_COLS, n) for n in ("SalesTeamKey", "ValidFrom", "ValidTo"))
        ws[f"D{i}"] = (f"=SUMPRODUCT((Teams!${tk}$2:${tk}${last}=A{i})*(Teams!${vf}$2:${vf}${last}<=B{i})"
                       f"*(Teams!${vt}$2:${vt}${last}>=B{i}))")
        ws[f"E{i}"] = f'=IF(D{i}=1,"OK","ERROR")'
        ws[f"C{i}"].number_format = "#,##0"
    end = len(g) + 1
    ws.conditional_formatting.add(f"E2:E{end}", FormulaRule(formula=['$E2="OK"'], fill=GREEN_FILL))
    ws.conditional_formatting.add(f"E2:E{end}", FormulaRule(formula=['$E2="ERROR"'], fill=RED_FILL))
    ws.auto_filter.ref = f"A1:E{max(2, end)}"
    return end


def _roles_text(per_month: list[tuple[str, int | None]], names: dict) -> str:
    """'Name' when one person held the role all year; 'A (2026-01..2026-06) / B (2026-07..2026-12)' when it changed."""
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


def write_targets_by_person(wb, t: pd.DataFrame, people: pd.DataFrame, teams: pd.DataFrame):
    """Read-only: Salesperson targets per year x person x team, Jan..Dec, with who the team rolled up to that year."""
    ws = wb.create_sheet("Targets_By_Person")
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    cols = ["Year", "PersonKey", "Name", "SalesTeamKey", "Company", "Segment", "TeamLeader", "Manager", "Director",
            "ReportsTo", *months, "Annual"]
    _header(ws, cols, {"Name": 24, "SalesTeamKey": 15, "TeamLeader": 24, "Manager": 24, "Director": 24, "ReportsTo": 24,
                       **{m: 11 for m in months}, "Annual": 14}, {
        "Year": "Read-only. Rebuilt from sales_targets.xlsx (TargetLevel = Salesperson rows) and the Teams sheet by "
                "structure_model.py build. Use the filter arrows for year and person.",
        "TeamLeader": "Who held the role on this team in this year; 'A .. / B ..' when it changed during the year.",
        "ReportsTo": "Team Leader if any, else Manager, else Director (per month, as in Teams)."})
    names = {int(k): v for k, v in zip(people["PersonKey"], people["PersonName"]) if k is not None and not pd.isna(k)}
    s = t[t["Level"].eq("salesperson") & t["SalespersonKey"].notna()].copy()
    s["SalespersonKey"] = s["SalespersonKey"].astype(int)
    s["Year"] = s["Year"].astype(int)
    s["Month"] = s["Month"].astype(int)
    valid = teams[teams["ValidFrom"].str.len().eq(7) & teams["ValidTo"].str.len().eq(7)]
    def team_row(key: str, ym: str):
        m = valid[(valid["SalesTeamKey"] == key) & (valid["ValidFrom"] <= ym) & (valid["ValidTo"] >= ym)]
        return m.iloc[0] if len(m) == 1 else None
    g = s.groupby(["Year", "SalespersonKey", "SalesTeamKey"], dropna=False)
    row_i = 1
    for (year, key, team), x in sorted(g, key=lambda kv: (kv[0][0], names.get(kv[0][1], ""), kv[0][2])):
        per_month = {}
        for ym in sorted(x["YearMonth"].unique()):
            per_month[ym] = team_row(team, ym) if team else None
        roles = []
        for col in ("TeamLeaderKey", "ManagerKey", "DirectorKey"):
            roles.append(_roles_text([(ym, None if r is None or pd.isna(r[col]) else int(r[col])) for ym, r in per_month.items()], names))
        roles.append(_roles_text([(ym, None if r is None else reports_to(r)) for ym, r in per_month.items()], names))
        monthly = x.groupby("Month")["Target_Revenue"].sum()
        values = [round(float(monthly[m]), 2) if m in monthly.index else None for m in range(1, 13)]
        ws.append([year, key, names.get(key, _text(x["Salesperson"].iloc[-1])), team or "(no team)",
                   _text(x["Company"].iloc[0]), _text(x["SalesSegment"].iloc[0]), *roles, *values,
                   round(float(x["Target_Revenue"].sum()), 2)])
        row_i += 1
    for row in ws.iter_rows(min_row=2, min_col=11, max_col=len(cols)):
        for c in row:
            c.number_format = "#,##0"
    for c in range(1, len(cols) + 1):
        ws.cell(1, c).fill = HEADER_FILL
    ws.freeze_panes = "D2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(cols))}{max(2, row_i)}"
    # read-only: protected without a password; filtering and sorting stay allowed
    ws.protection.sheet = True
    ws.protection.autoFilter = False
    ws.protection.sort = False
    ws.protection.formatColumns = False


def write_checks(wb, tm_end: int, role_rows: int):
    ws = wb.create_sheet("Checks")
    _header(ws, ["Check", "Result", "How to fix"], {"Check": 62, "Result": 12, "How to fix": 80})
    last = MAX_ROWS + 1
    T = lambda n: f"Teams!${_col(TEAM_COLS, n)}$2:${_col(TEAM_COLS, n)}${last}"
    checks = [
        ("Every target team has exactly one Teams row valid in each month with targets (sheet Target_Months)",
         f'=IF(COUNTIF(Target_Months!$E$2:$E${tm_end},"ERROR")=0,"OK","ERROR")',
         "Filter Target_Months on ERROR. 0 = no Teams row covers that month: add a row or widen ValidFrom/ValidTo. "
         "2+ = two rows overlap. '(no team)' = a target row in sales_targets.xlsx has no SalesTeamKey."),
        ("Every team has a DirectorKey",
         f'=IF(SUMPRODUCT(({T("SalesTeamKey")}<>"")*({T("DirectorKey")}=""))=0,"OK","ERROR")',
         "Teams: fill DirectorKey on every row (RowCheck says 'no Director')."),
        ("Validity ranges of the same team don't overlap",
         f'=IF(COUNTIF({T("RowCheck")},"*overlaps*")=0,"OK","ERROR")',
         "Teams: close the old row (ValidTo = the month before) before the new row's ValidFrom."),
        ("ValidFrom / ValidTo are YYYY-MM text and From <= To",
         f'=IF(COUNTIF({T("RowCheck")},"*ValidFrom*")=0,"OK","ERROR")',
         "Type e.g. 2026-07. If Excel turned it into a date, retype it (the columns are formatted as text)."),
        ("Every key in Teams exists in People", f'=IF(COUNTIF({T("RowCheck")},"*not in People*")=0,"OK","ERROR")',
         "Add the person to People first, then pick the key."),
        ("No vacant seat (9001+) holds a role", f'=IF(COUNTIF({T("RowCheck")},"*vacant*")=0,"OK","ERROR")',
         "A vacant seat is not a person: leave the role blank or pick a real person."),
        ("PersonKey is unique in People",
         f'=IF(SUMPRODUCT((People!$A$2:$A${last}<>"")*(COUNTIF(People!$A$2:$A${last},People!$A$2:$A${last})>1))=0,"OK","ERROR")',
         "Never give two people the same key."),
        ("Warning: a person who left still holds a role after their LeftMonth", f'=IF(SUM({T("_LeftRoles")})=0,"OK","WARNING")',
         "Teams: set ValidTo on that person's rows to their LeftMonth and add a new row with the replacement."),
        ("Role_View is up to date",
         f'=IF(SUMPRODUCT(({T("TeamLeaderKey")}<>"")+({T("ManagerKey")}<>"")+({T("DirectorKey")}<>""))={role_rows},"OK","WARNING")',
         "Role_View is rebuilt by: python structure_model.py build ... (close Excel first)."),
    ]
    for c in checks:
        ws.append(list(c))
    for row in range(2, len(checks) + 2):
        ws.cell(row, 3).alignment = Alignment(wrap_text=True, vertical="top")
        ws.cell(row, 1).alignment = Alignment(wrap_text=True, vertical="top")
    ws.conditional_formatting.add(f"B2:B{len(checks)+1}", FormulaRule(formula=['$B2="OK"'], fill=GREEN_FILL))
    ws.conditional_formatting.add(f"B2:B{len(checks)+1}", FormulaRule(formula=['$B2="ERROR"'], fill=RED_FILL))
    ws.conditional_formatting.add(f"B2:B{len(checks)+1}", FormulaRule(formula=['$B2="WARNING"'], fill=AMBER_FILL))


README = [
    ("Sales Target Structure", None),
    ("What this file is", "Who owns which sales team, month by month: Team Leader, Manager and Director. "
     "Targets are NOT entered here: they stay in sales_targets.xlsx (sheet Targets). This file never holds money."),
    ("Roll-up rule", "Salesperson -> Team Leader -> Manager -> Director. A team reports to its Team Leader. "
     "No leader: to its Manager. No manager: straight to the Director. Team Leader and Manager are optional, Director is required."),
    ("Scope target", "A leader / manager / director owns the Salesperson targets of every team they hold a role on in that month. "
     "Their own quota (their Salesperson rows) is part of that scope, never added on top: Scope = Own quota + Team excl. own."),
    ("Yellow vs grey cells", "Yellow = you type. Grey = formulas, don't type over them."),
    ("Assign a leader, manager or director", "Teams sheet: on the team's current row, pick the person's key in TeamLeaderKey, "
     "ManagerKey or DirectorKey (dropdown from People). The name appears on the right. One manager can be on many rows."),
    ("Change or end a role (keeps history)", "1) On the current row, set ValidTo to the last month of the old setup (e.g. 2026-06). "
     "2) Add a new row for the same SalesTeamKey with ValidFrom = the next month (2026-07), ValidTo = 9999-12, and the new people. "
     "Never overwrite an old row: past months must keep who owned them."),
    ("Remove a role", "Same as a change: close the row and add a new one with that key left blank."),
    ("A new person", "Add a row to People (PersonKey = the SalespersonKey in sales_targets.xlsx / SalesTeam.xlsx). "
     "If they left: Status = Left and LeftMonth = their last month."),
    ("A new team", "Add it to Teams with a Director. Re-running structure_model.py also appends new teams it finds in sales_targets.xlsx "
     "(director by segment; check them)."),
    ("Vacant seats", "Keys 9001+ are vacant seats, not people. Their targets count in the team's scope with 0 sales. They can't hold a role."),
    ("Dates", "ValidFrom and ValidTo are YYYY-MM text, both months included. 9999-12 means still valid."),
    ("Checks", "Every result on the Checks sheet must be OK. RowCheck on Teams tells you what is wrong with a row."),
    ("Targets_By_Person", "Read-only (protected, no password needed to filter): every person's Salesperson targets per year and team, "
     "Jan..Dec and the annual total, with the team's leader / manager / director / reports-to in that year. Use the filter arrows "
     "on Year and Name / PersonKey."),
    ("Role_View / Target_Months / Targets_By_Person", "Read-only, rebuilt by: python Input/tools/structure_model.py build Input/sales_targets.xlsx "
     "Input/Sales_Target_Structure.xlsx Input/SalesTeam.xlsx (close Excel first; your People and Teams rows are kept)."),
]


def write_readme(wb):
    ws = wb.create_sheet("README", 0)
    ws.column_dimensions["A"].width = 34
    ws.column_dimensions["B"].width = 120
    for i, (a, b) in enumerate(README, start=1):
        ws.cell(i, 1, a).font = Font(bold=True, size=14 if b is None else 11)
        if b:
            ws.cell(i, 2, b).alignment = Alignment(wrap_text=True, vertical="top")
            ws.cell(i, 1).alignment = Alignment(vertical="top")


def build(targets_path: str, out_path: str, salesteam_path: str | None = None):
    out = Path(out_path)
    if (out.parent / f"~${out.name}").exists():
        sys.exit(f"{out.name} looks open in Excel (~$ lock file). Close it and run again.")
    t = read_targets(targets_path)
    existing = read_structure(out_path) if out.exists() else None
    people, teams, added = merge(t, read_salesteam(salesteam_path), existing)
    if out.exists():
        backup = out.parent / "_backup" / f"{out.stem}_{datetime.now():%Y%m%d_%H%M%S}{out.suffix}"
        backup.parent.mkdir(exist_ok=True)
        shutil.copy2(out, backup)
        print(f"backup: {backup}")
    people = people.sort_values("PersonKey", kind="stable").reset_index(drop=True)
    view = role_view(people, teams)
    wb = Workbook()
    wb.remove(wb.active)
    write_readme(wb)
    write_people(wb, people)
    write_teams(wb, teams)
    write_role_view(wb, view)
    tm_end = write_target_months(wb, t)
    write_targets_by_person(wb, t, people, teams)
    write_checks(wb, tm_end, len(view))
    wb.active = wb.sheetnames.index("Teams")
    wb.save(out)
    print(f"wrote {out}: {len(people)} people, {len(teams)} team rows, {len(view)} role rows")
    print(f"added people: {added['people'] or 'none'}; added teams: {added['teams'] or 'none'}")
    return check(targets_path, out_path)


def check(targets_path: str, structure_path: str) -> int:
    t = read_targets(targets_path)
    people, teams = read_structure(structure_path)
    worst = 0
    for name, result, details in run_checks(t, people, teams):
        print(f"[{result:7}] {name}")
        for d in details[:15]:
            print(f"            {d}")
        if len(details) > 15:
            print(f"            ... {len(details) - 15} more")
        worst = max(worst, {"OK": 0, "WARNING": 0, "ERROR": 1}[result])
    names = dict(zip(people["PersonKey"], people["PersonName"]))
    s = t[t["Level"].eq("salesperson")]
    for year in sorted(s["Year"].dropna().astype(int).unique()):
        sy = s[s["Year"].eq(year)]
        print(f"\n{year}: group {sy['Target_Revenue'].sum():,.2f}; " + "; ".join(
            f"{c} {v:,.2f}" for c, v in sy.groupby("Company")["Target_Revenue"].sum().items()))
        sc = scope_targets(t, teams, year)
        seg = sy.groupby(sy["SalesSegment"].map(_text).str.upper())["Target_Revenue"].sum()
        for r in sc.sort_values(["Role", "Scope"], ascending=[True, False]).itertuples():
            print(f"  {r.Role:11} {r.PersonKey:>4} {names.get(r.PersonKey, '?'):22} teams {r.Teams:>2}  own {r.OwnQuota:>14,.2f}"
                  f"  team excl. own {r.Team_ExclOwn:>14,.2f}  scope {r.Scope:>14,.2f}")
        d = sc[sc["Role"].eq("Director")]["Scope"].sum()
        print(f"  directors' scopes {d:,.2f} vs group {sy['Target_Revenue'].sum():,.2f} "
              f"({'OK' if abs(d - sy['Target_Revenue'].sum()) < 1 else 'DIFFERENT'}); segments " +
              "; ".join(f"{k} {v:,.2f}" for k, v in seg.items()))
    return worst


if __name__ == "__main__":
    if len(sys.argv) < 4 or sys.argv[1] not in ("build", "check"):
        sys.exit(__doc__)
    if sys.argv[1] == "build":
        sys.exit(build(sys.argv[2], sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else None))
    sys.exit(check(sys.argv[2], sys.argv[3]))
