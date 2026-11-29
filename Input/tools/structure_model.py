"""
structure_model.py -- builds and maintains Sales_Target_Structure.xlsx, the one file for sales people, teams and the
team-based hierarchy (Salesperson -> Team Leader -> Manager -> Director). It replaces SalesTeam.xlsx.

Usage
  python structure_model.py migrate <sales_targets.xlsx> <SalesTeam.xlsx> <Sales_Target_Structure.xlsx>
      One-off: builds the merged layout from SalesTeam.xlsx (people, teams, Odoo maps, channel, segment) and the
      roles / Left decisions already typed in Sales_Target_Structure.xlsx (the earlier People + Teams layout).
  python structure_model.py build <sales_targets.xlsx> <Sales_Target_Structure.xlsx>
      Keeps every row you typed in People, Org, OdooUsers, OdooTeams, channel and segment; appends people and
      target teams that are new in sales_targets.xlsx; rebuilds the read-only sheets (Org_View, Targets_By_Person,
      Role_View, Target_Months, Checks, README). The previous file is copied to Input/_backup first.
      Close the workbook in Excel before running.
  python structure_model.py check <sales_targets.xlsx> <Sales_Target_Structure.xlsx>
      Prints every check (computed in Python) and the target scopes per director / manager / team leader.
      Exit code 1 when a check is ERROR.

Sheets you edit: People, Org (and, rarely, OdooUsers / OdooTeams / channel / segment, same columns as SalesTeam.xlsx).

Rules (see the README sheet)
  * Targets live only in sales_targets.xlsx. This file never holds money.
  * Roll-up: a team reports to its Team Leader; no leader -> its Manager; no manager -> its Director.
  * Org: one row per team per validity period (ValidFrom..ValidTo, YYYY-MM, both inclusive). A change closes the
    old row (ValidTo) and adds a new one; history is never overwritten. The ETL's dim_sales_team is the row valid
    today (else the team's latest row).
  * Status: Active = a real salesperson; Inactive = not a salesperson (admin / back office / placeholder): their Odoo
    sales still count in company and channel totals but never as a person; Left = a former salesperson, LeftMonth
    required, history kept.
  * SalespersonKey is the person key everywhere, so a manager's own quota and their manager role are one person.
  * Vacant seats (SalespersonKey 9001+) never hold a role.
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
MAX_ROWS = 500  # formula / validation range of the edited sheets
STATUSES = ("Active", "Inactive", "Left")
FOLLOWS_SALESPERSON = "SALESPERSON"

PEOPLE_INPUT = ["SalespersonKey", "Name", "TeamKey", "Status", "LeftMonth", "DistributionChannel", "ChannelKey", "Notes"]
PEOPLE_COLS = PEOPLE_INPUT + ["RowCheck", "_Issues", "_Warn", "_LatestTargetTeam"]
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

# Org as of 2026-11-19 (Input/sales_targets_v2_MODEL_GUIDE.md section 1b): used only for teams new to the file.
SEED_DIRECTORS = {"B2B": 54, "B2C": 42}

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
    """The edited sheets of the merged layout, as typed (formula columns ignored)."""
    wb = load_workbook(path, data_only=False)
    if "Org" not in wb.sheetnames:
        raise SystemExit(f"{path} has the earlier layout (People + Teams): run 'migrate' first.")
    out = {"People": _sheet_rows(wb["People"], PEOPLE_INPUT, ["SalespersonKey", "Name"]),
           "Org": _sheet_rows(wb["Org"], ORG_INPUT, ["TeamKey", "TeamName"])}
    for name, cols in PASSTHROUGH.items():
        out[name] = _sheet_rows(wb[name], cols, cols[:1])
    return _normalize(out)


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


def read_earlier_layout(path: str) -> tuple[pd.DataFrame, pd.DataFrame]:
    """The first layout (People: PersonKey, PersonName, Status, LeftMonth, Notes; Teams: one row per team period)."""
    wb = load_workbook(path, data_only=False)
    people = _sheet_rows(wb["People"], ["PersonKey", "PersonName", "Status", "LeftMonth", "Notes"], ["PersonKey", "PersonName"])
    teams = _sheet_rows(wb["Teams"], ["SalesTeamKey", "TeamLeaderKey", "ManagerKey", "DirectorKey", "ValidFrom", "ValidTo", "Notes"],
                        ["SalesTeamKey"])
    people["PersonKey"] = people["PersonKey"].map(_key)
    people["LeftMonth"] = people["LeftMonth"].map(_ym)
    for c in ("TeamLeaderKey", "ManagerKey", "DirectorKey"):
        teams[c] = teams[c].map(_key)
    for c in ("ValidFrom", "ValidTo"):
        teams[c] = teams[c].map(_ym)
    teams["SalesTeamKey"] = teams["SalesTeamKey"].map(_text)
    return people, teams


# ----------------------------------------------------------------------------------------------- migrate / merge
def migrate(t: pd.DataFrame, salesteam_path: str, earlier_path: str) -> tuple[dict[str, pd.DataFrame], list[str]]:
    """SalesTeam.xlsx + the earlier structure file -> the merged layout. Returns (sheets, notes of what changed)."""
    x = pd.read_excel(salesteam_path, sheet_name=None, dtype=object)
    old_people, old_teams = read_earlier_layout(earlier_path)
    notes: list[str] = []

    sp = x["salesperson"]
    people = pd.DataFrame({
        "SalespersonKey": sp["SalespersonKey"].map(_key), "Name": sp["Name"].map(_text),
        "TeamKey": sp["TeamKey"].map(_text), "Status": sp["Status"].map(_text), "LeftMonth": "",
        "DistributionChannel": sp["DistributionChannel"].map(_text), "ChannelKey": sp["ChannelKey"].map(_key), "Notes": ""})
    for k, raw in zip(sp["SalespersonKey"], sp["TeamKey"]):
        if isinstance(raw, str) and raw != raw.strip():
            notes.append(f"People {int(k)}: TeamKey {raw!r} -> {raw.strip()!r} (stray whitespace removed)")
    # decisions already confirmed in the earlier structure file (2026-11-29): Left + LeftMonth, Active, notes
    old = old_people.set_index("PersonKey")
    for i, r in people.iterrows():
        k = r["SalespersonKey"]
        if k not in old.index:
            continue
        o = old.loc[k]
        if _text(o["Notes"]):
            people.at[i, "Notes"] = _text(o["Notes"]).replace("Left per model guide 2026-11-19; LeftMonth = last target month, please check",
                                                              "Left: LeftMonth confirmed 2026-11-29")
        if _text(o["Status"]) == "Left" and r["Status"] != "Left":
            notes.append(f"People {k} {r['Name']}: Status {r['Status'] or '(blank)'} -> Left, LeftMonth {o['LeftMonth']}")
            people.at[i, "Status"], people.at[i, "LeftMonth"] = "Left", o["LeftMonth"]
    for k, why in ((54, "B2B Director: Active, no home team needed (2026-11-29)"),):
        i = people.index[people["SalespersonKey"].eq(k)][0]
        if people.at[i, "Status"] != "Active":
            notes.append(f"People {k} {people.at[i, 'Name']}: Status {people.at[i, 'Status'] or '(blank)'} -> Active")
        people.at[i, "Status"], people.at[i, "Notes"] = "Active", why

    st = x["salesteam"]
    roles = old_teams.set_index("SalesTeamKey")
    org = []
    for _, r in st.iterrows():
        key = _text(r["TeamKey"])
        seg = _text(r["Segment"])
        rows = old_teams[old_teams["SalesTeamKey"].eq(key)]
        if len(rows):
            for _, o in rows.iterrows():
                org.append(_org_row(r, o["TeamLeaderKey"], o["ManagerKey"], o["DirectorKey"], o["ValidFrom"], o["ValidTo"], _text(o["Notes"])))
        else:
            director = SEED_DIRECTORS.get(seg.upper()) if seg.upper() in SEED_DIRECTORS and key != "AT-ALL-00" else None
            note = "No targets: director by segment, please check" if director else "No targets; not a B2B/B2C sales team" if seg.upper() not in SEED_DIRECTORS else "No targets: director not assigned yet"
            org.append(_org_row(r, None, None, director, DEFAULT_FROM, OPEN_END, note))
    org = pd.DataFrame(org, columns=ORG_INPUT)
    missing_roles = sorted(set(roles.index) - set(org["TeamKey"]))
    if missing_roles:
        notes.append(f"teams in the earlier structure file but not in SalesTeam.xlsx salesteam: {missing_roles}")

    users = x["OdooUsers"][PASSTHROUGH["OdooUsers"]].copy()
    teams_by_key = dict(zip(people["SalespersonKey"], people["TeamKey"]))
    status_by_key = dict(zip(people["SalespersonKey"], people["Status"]))
    for i, u in users.iterrows():
        k = _key(u["SalespersonKey"])
        note = _text(u["note"])
        if "no team: Inactive" in note and status_by_key.get(k) == "Active" and teams_by_key.get(k):
            new = f"bootstrap: Odoo-only salesperson; now Active on {teams_by_key[k]} (note updated 2026-11-29)"
            notes.append(f"OdooUsers {int(u['odoo_user_id'])} -> {k}: note '{note}' -> '{new}'")
            users.at[i, "note"] = new
    sheets = {"People": people, "Org": org, "OdooUsers": users}
    for name in ("OdooTeams", "channel", "segment"):
        sheets[name] = x[name][PASSTHROUGH[name]].copy()
    return _normalize(sheets), notes


def _org_row(team: pd.Series, leader, manager, director, valid_from, valid_to, notes) -> dict:
    return {"TeamKey": _text(team["TeamKey"]), "TeamName": _text(team["TeamName"]), "Company": _text(team["Company"]),
            "CompanyKey": _key(team["CompanyKey"]), "City": _text(team["City"]), "Territory": _text(team.get("Territory")),
            "Segment": _text(team["Segment"]), "SegmentKey": _key(team["SegmentKey"]), "TeamStatus": _text(team["Status"]),
            "TeamLeaderKey": leader, "ManagerKey": manager, "DirectorKey": director,
            "ValidFrom": valid_from, "ValidTo": valid_to, "Notes": notes}


def append_new(t: pd.DataFrame, s: dict[str, pd.DataFrame]) -> tuple[dict[str, pd.DataFrame], dict]:
    """New SalespersonKeys and target teams of sales_targets.xlsx get a row; nothing existing is touched."""
    sp = salesperson_targets(t).sort_values("YearMonth")
    latest = sp.groupby("SalespersonKey").last()
    people, org = s["People"], s["Org"]
    new_keys = [int(k) for k in latest.index if k not in set(people["SalespersonKey"].dropna())]
    add_p = pd.DataFrame([{"SalespersonKey": k, "Name": _text(latest.at[k, "Salesperson"]), "TeamKey": latest.at[k, "SalesTeamKey"],
                           "Status": "Active", "LeftMonth": "", "DistributionChannel": _text(latest.at[k, "DistributionChannel"]),
                           "ChannelKey": None,
                           "Notes": "Vacant seat (not a person): cannot hold a role" if k >= VACANT_MIN_KEY
                           else f"Added {datetime.now():%Y-%m-%d} from sales_targets.xlsx: check channel"} for k in new_keys],
                         columns=PEOPLE_INPUT)
    team_keys = set(org["TeamKey"])
    new_teams = sorted(set(sp["SalesTeamKey"]) - team_keys - {""})
    add_o = []
    for key in new_teams:
        r = sp[sp["SalesTeamKey"].eq(key)].iloc[-1]
        seg = _text(r["SalesSegment"]).upper()
        add_o.append({"TeamKey": key, "TeamName": _text(r["SalesTeam"]), "Company": _text(r["Company"]), "CompanyKey": _key(r["CompanyKey"]),
                      "City": _text(r["City"]), "Territory": "", "Segment": seg, "SegmentKey": {"B2B": 1, "B2C": 2}.get(seg),
                      "TeamStatus": "Active", "TeamLeaderKey": None, "ManagerKey": None, "DirectorKey": SEED_DIRECTORS.get(seg),
                      "ValidFrom": DEFAULT_FROM, "ValidTo": OPEN_END,
                      "Notes": f"Added {datetime.now():%Y-%m-%d} from sales_targets.xlsx: director by segment, please check"})
    s = dict(s)
    if len(add_p):
        s["People"] = pd.concat([people.astype(object), add_p.astype(object)], ignore_index=True)
    if add_o:
        s["Org"] = pd.concat([org.astype(object), pd.DataFrame(add_o, columns=ORG_INPUT).astype(object)], ignore_index=True)
    return s, {"people": new_keys, "teams": new_teams}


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


def write_people(wb, people: pd.DataFrame, latest: dict[int, str]):
    ws = wb.create_sheet("People")
    C = lambda n: _col(PEOPLE_COLS, n)
    O = lambda n: f"Org!${_col(ORG_COLS, n)}$2:${_col(ORG_COLS, n)}${LAST}"
    _header(ws, PEOPLE_COLS, {"Name": 24, "TeamKey": 15, "DistributionChannel": 18, "Notes": 50, "RowCheck": 50}, {
        "SalespersonKey": "The person key everywhere (targets, Odoo users, roles). Never reuse a key for another person.",
        "TeamKey": "Home team (dropdown from Org). Directors and managers may leave it blank.",
        "Status": "Active = a real salesperson. Inactive = not a salesperson (admin / back office / placeholder): their Odoo "
                  "sales count in company and channel totals but never as a person. Left = a former salesperson (LeftMonth required).",
        "LeftMonth": "YYYY-MM, the last month the person worked. Required when Status = Left.",
        "ChannelKey": "From sheet channel; must match DistributionChannel.",
        "RowCheck": "Formula: OK, or what is wrong with this row."})
    for r in people.itertuples():
        ws.append([r.SalespersonKey, r.Name, r.TeamKey or None, r.Status or None, r.LeftMonth or None,
                   r.DistributionChannel or None, r.ChannelKey, r.Notes or None, None, None, None,
                   latest.get(int(r.SalespersonKey)) if r.SalespersonKey is not None else None])
    status_dv = DataValidation(type="list", formula1='"' + ",".join(STATUSES) + '"', allow_blank=True)
    team_dv = DataValidation(type="list", formula1=f"={O('TeamKey')}", allow_blank=True, showErrorMessage=False)
    channel_dv = DataValidation(type="list", formula1=f"=channel!$A$2:$A$50", allow_blank=True)
    for dv, col in ((status_dv, "Status"), (team_dv, "TeamKey"), (channel_dv, "ChannelKey")):
        ws.add_data_validation(dv)
        dv.add(f"{C(col)}2:{C(col)}{LAST}")
    A, T, S, L, D, K = (C(n) for n in ("SalespersonKey", "TeamKey", "Status", "LeftMonth", "DistributionChannel", "ChannelKey"))
    for row in range(2, LAST + 1):
        for n in PEOPLE_COLS:
            ws[f"{C(n)}{row}"].fill = INPUT_FILL if n in PEOPLE_INPUT else FORMULA_FILL
        ws[f"{L}{row}"].number_format = "@"
        mgr = (f'COUNTIF({O("ManagerKey")},${A}{row})+COUNTIF({O("DirectorKey")},${A}{row})')
        ws[f"{C('_Issues')}{row}"] = (
            f'=IF(${A}{row}="","",CONCATENATE('
            f'IF(COUNTIF({P_KEYS},${A}{row})>1,"SalespersonKey used twice; ",""),'
            f'IF(ISNA(MATCH(${S}{row},{{"Active","Inactive","Left"}},0)),"Status must be Active, Inactive or Left; ",""),'
            f'IF(AND(${S}{row}="Left",OR(LEN(${L}{row})<>7,MID(${L}{row},5,1)<>"-")),"Left needs LeftMonth YYYY-MM; ",""),'
            f'IF(AND(${T}{row}<>"",COUNTIF({O("TeamKey")},${T}{row})=0),"TeamKey not in Org; ",""),'
            f'IF(OR(LEN(${T}{row})<>LEN(TRIM(CLEAN(${T}{row}))),ISNUMBER(SEARCH(CHAR(9),${T}{row}))),"TeamKey has stray spaces or tabs; ",""),'
            f'IF(AND(${S}{row}="Active",${T}{row}="",{mgr}=0),"Active needs a home team (not a manager or director); ",""),'
            f'IF(AND(${K}{row}<>"",IFERROR(INDEX(channel!$B$2:$B$50,MATCH(${K}{row},channel!$A$2:$A$50,0)),"#")<>${D}{row},${D}{row}<>""),"ChannelKey does not match DistributionChannel; ",""),'
            f'IF(AND(${K}{row}="",${D}{row}<>""),"DistributionChannel has no ChannelKey; ","")))')
        ws[f"{C('_Warn')}{row}"] = (
            f'=IF(${A}{row}="","",CONCATENATE('
            f'IF(AND(${S}{row}="Active",${C("_LatestTargetTeam")}{row}<>"",${T}{row}<>${C("_LatestTargetTeam")}{row},{mgr}=0),'
            f'"home team is not the latest target team "&${C("_LatestTargetTeam")}{row}&"; ",""),'
            f'IF(AND(${S}{row}="Inactive",${C("_LatestTargetTeam")}{row}<>""),"has targets but is Inactive; ","")))')
        ws[f"{C('RowCheck')}{row}"] = (f'=IF(${A}{row}="","",IF(${C("_Issues")}{row}<>"","ERROR: "&${C("_Issues")}{row},'
                                      f'IF(${C("_Warn")}{row}<>"","WARNING: "&${C("_Warn")}{row},"OK")))')
    _status_formats(ws, C("RowCheck"), LAST)
    for n in ("_Issues", "_Warn", "_LatestTargetTeam"):
        ws.column_dimensions[C(n)].hidden = True
    ws.auto_filter.ref = f"A1:{C('RowCheck')}{max(2, len(people) + 1)}"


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
        ("People: every row is OK (key unique, Status, LeftMonth, home team, channel)",
         f'=IF(COUNTIF({PR},"ERROR*")=0,"OK","ERROR")', "Filter People.RowCheck on ERROR; the text says what to fix.",
         [d for n in ("SalespersonKey is unique in People", "Status is Active, Inactive or Left", "Left has a LeftMonth (YYYY-MM)",
                      "Home TeamKey exists in Org", "Active people have a home team (managers and directors exempt)",
                      "ChannelKey is in sheet channel and matches DistributionChannel") for d in detail.get(n, [])]),
        ("People warnings (home team vs latest target team, Inactive with targets)",
         f'=IF(COUNTIF({PR},"WARNING*")=0,"OK","WARNING")', "Check the person's home team or status.",
         detail.get("Warning: home team differs from the latest target team (Active people)", [])
         + detail.get("Warning: a person with targets is Inactive", [])),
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
    ("What this file is", "The one file for sales people, teams and who owns which team, month by month (Team Leader, Manager, "
     "Director). It replaces SalesTeam.xlsx. Targets are NOT entered here: they stay in sales_targets.xlsx (sheet Targets)."),
    ("Sheets you edit", "People and Org. OdooUsers, OdooTeams, channel and segment rarely change (same columns as in SalesTeam.xlsx). "
     "Everything else is read-only and rebuilt by the script."),
    ("Roll-up rule", "Salesperson -> Team Leader -> Manager -> Director. A team reports to its Team Leader. No leader: to its Manager. "
     "No manager: straight to the Director. Team Leader and Manager are optional; every team with targets needs a Director."),
    ("Scope target", "A leader / manager / director owns the Salesperson targets of every team they hold a role on in that month. "
     "Their own quota (their Salesperson rows) is part of that scope, never added on top: Scope = Own quota + Team excl. own."),
    ("Status (People)", "Active = a real salesperson. Inactive = not a salesperson (admin, back office, placeholder): their Odoo sales "
     "count in company and channel totals but never as a person. Left = a former salesperson: LeftMonth (YYYY-MM) is required, history is kept."),
    ("Home team (People.TeamKey)", "The team the person sells in now. Directors and managers may leave it blank. "
     "Targets carry their own team per month, so history never depends on this column."),
    ("Yellow vs grey cells", "Yellow = you type. Grey = formulas, don't type over them. RowCheck says OK or what is wrong."),
    ("Assign a leader, manager or director", "Org sheet: on the team's current row, pick the person's key in TeamLeaderKey, ManagerKey "
     "or DirectorKey (dropdown from People). The name appears on the right. One manager can be on many rows."),
    ("Change or end a role (keeps history)", "1) On the current row, set ValidTo to the last month of the old setup (e.g. 2026-06). "
     "2) Copy the row, set ValidFrom = the next month (2026-07), ValidTo = 9999-12, and change the people. "
     "Never overwrite an old row: past months must keep who owned them."),
    ("A new person", "Add a row to People: SalespersonKey (next free key), Name, TeamKey, Status, DistributionChannel + ChannelKey. "
     "If they sell in Odoo, add their Odoo user in OdooUsers. A person who leaves: Status = Left and LeftMonth = their last month."),
    ("A new team", "Add a row to Org with a Director. Re-running the script also appends new teams it finds in sales_targets.xlsx "
     "(director by segment; check them)."),
    ("Vacant seats", "Keys 9001+ are vacant seats, not people. Their targets count in the team's scope with 0 sales. They can't hold a role."),
    ("Dates", "ValidFrom, ValidTo and LeftMonth are YYYY-MM text, both months included. 9999-12 means still valid."),
    ("Checks", "Every result on the Checks sheet must be OK (warnings are for you to look at)."),
    ("Rebuild the read-only sheets", "python Input/tools/structure_model.py build Input/sales_targets.xlsx Input/Sales_Target_Structure.xlsx "
     "(close Excel first; your rows are kept, a backup goes to Input/_backup)."),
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
    _protect(ws)


def write_workbook(out: Path, t: pd.DataFrame, s: dict[str, pd.DataFrame]):
    if (out.parent / f"~${out.name}").exists():
        sys.exit(f"{out.name} looks open in Excel (~$ lock file). Close it and run again.")
    if out.exists():
        backup = out.parent / "_backup" / f"{out.stem}_{datetime.now():%Y%m%d_%H%M%S}{out.suffix}"
        backup.parent.mkdir(exist_ok=True)
        shutil.copy2(out, backup)
        print(f"backup: {backup}")
    s = dict(s)
    s["People"] = s["People"].sort_values("SalespersonKey", kind="stable").reset_index(drop=True)
    view = role_view(s["People"], s["Org"])
    wb = Workbook()
    wb.remove(wb.active)
    write_readme(wb)
    write_people(wb, s["People"], latest_target_team(t))
    write_org(wb, s["Org"])
    write_org_view(wb, t, s)
    write_targets_by_person(wb, t, s)
    write_role_view(wb, view)
    tm_end = write_target_months(wb, t)
    write_checks(wb, tm_end, len(view), run_checks(t, s))
    write_passthrough(wb, s)
    wb.active = wb.sheetnames.index("Org")
    wb.save(out)
    print(f"wrote {out}: {len(s['People'])} people, {len(s['Org'])} Org rows, {len(view)} role rows")


def check(targets_path: str, structure_path: str) -> int:
    t = read_targets(targets_path)
    s = read_structure(structure_path)
    worst = 0
    for name, result, details in run_checks(t, s):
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


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "migrate" and len(sys.argv) == 5:
        targets = read_targets(sys.argv[2])
        sheets, notes = migrate(targets, sys.argv[3], sys.argv[4])
        print("\n".join(notes) or "no changes to SalesTeam.xlsx values")
        write_workbook(Path(sys.argv[4]), targets, sheets)
        sys.exit(check(sys.argv[2], sys.argv[4]))
    if cmd == "build" and len(sys.argv) == 4:
        targets = read_targets(sys.argv[2])
        sheets, added = append_new(targets, read_structure(sys.argv[3]))
        print(f"added people: {added['people'] or 'none'}; added teams: {added['teams'] or 'none'}")
        write_workbook(Path(sys.argv[3]), targets, sheets)
        sys.exit(check(sys.argv[2], sys.argv[3]))
    if cmd == "check" and len(sys.argv) == 4:
        sys.exit(check(sys.argv[2], sys.argv[3]))
    sys.exit(__doc__)
