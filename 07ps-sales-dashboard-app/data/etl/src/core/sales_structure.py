"""Sales_Target_Structure.xlsx as the one typed source of teams, people and targets (2026-11-30).

The workbook's typed sheets:
  People       SalespersonKey, Name, Seller (Yes / No), DistributionChannel, ChannelKey, Notes. TeamKey, Status and
               LeftMonth are formula columns DERIVED from Assignments; this module computes them (a workbook saved by a
               script has no cached formula values, so readers never trust those cells).
  Org          one row per team per validity period (unchanged).
  Assignments  SalespersonKey, SalesTeamKey, FromMonth (YYYY-MM), Event (Join / Transfer / Change / Left),
               TargetFollows (Yes / No), Channel, Notes, VacantSeatKey (filled by structure_model.py build).
  Targets      Year, Month, SalespersonKey, Target_Revenue, Target_Volume, ASP_LY, ASP_ThisYear, TargetLevel.

Rules
  * A person's team and channel in a month = their latest Assignments row with FromMonth <= that month. A blank Channel
    keeps the previous row's channel (none set: People.DistributionChannel).
  * Left: FromMonth is the first month the person is gone; LeftMonth = FromMonth - 1. No team from that month on.
  * Status = Left when the person's latest row is Left, else Inactive when Seller = No, else Active.
  * People.TeamKey = the team of the person's latest row up to this month (a leaver keeps their last team; a future
    joiner gets their first team).
  * Every target row takes its team from Assignments and its Company / City / Segment from the Org row valid that
    month. TargetLevel = Director rows are generated (segment sums, director = Org.DirectorKey) from DIRECTOR_ROWS_FROM.

``build_targets`` returns the 19-column layout of sales_targets.xlsx, so TargetsLoader and conform never change.
``materialize`` writes a value-only copy of the workbook and the generated sales_targets.xlsx for a run
(config.input_check.run_input_path). Input/tools/structure_model.py uses this same module.
"""

from __future__ import annotations

import datetime as _dt
import hashlib
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path

import pandas as pd

VACANT_MIN_KEY = 9001
EVENTS = ("Join", "Transfer", "Change", "Left")
NO_TEAM_EVENTS = ("Left",)
DIRECTOR_ROWS_FROM = "2026-01"  # TargetLevel = Director rows exist from 2026 (2026-11-17)
CURRENCY = "LYD"
DIRECTOR_TEAM_KEY = "-1"
DIRECTOR_COMPANY_KEY = -1

PEOPLE_TYPED = ["SalespersonKey", "Name", "Seller", "DistributionChannel", "ChannelKey", "Notes"]
PEOPLE_DERIVED = ["TeamKey", "Status", "LeftMonth"]
ASSIGN_TYPED = ["SalespersonKey", "SalesTeamKey", "FromMonth", "Event", "TargetFollows", "Channel", "Notes"]
ASSIGN_COLS = ASSIGN_TYPED + ["VacantSeatKey"]
TARGET_TYPED = ["Year", "Month", "SalespersonKey", "Target_Revenue", "Target_Volume", "ASP_LY", "ASP_ThisYear", "TargetLevel"]
ORG_TYPED = ["TeamKey", "TeamName", "Company", "CompanyKey", "City", "Territory", "Segment", "SegmentKey", "TeamStatus",
             "TeamLeaderKey", "ManagerKey", "DirectorKey", "ValidFrom", "ValidTo", "Notes"]
# sales_targets.xlsx, sheet Targets, in this exact order (TargetsLoader.EXPECTED minus ChannelKey, plus CompanyKey)
TARGET_COLS = ["Year", "Month", "YearMonth", "TargetDate", "TargetLevel", "Company", "SalesTeam", "SalesTeamKey", "Salesperson",
               "SalesSegment", "City", "Currency", "Target_Revenue", "Target_Volume", "ASP_LY", "ASP_ThisYear",
               "DistributionChannel", "SalespersonKey", "CompanyKey"]


class StructureFileError(ValueError):
    def __init__(self, problems: list[str]) -> None:
        self.problems = problems
        super().__init__("Sales_Target_Structure.xlsx is inconsistent:\n  - " + "\n  - ".join(problems))


# ----------------------------------------------------------------------------------------------- small helpers
def blank(v) -> bool:
    return v is None or v is pd.NA or (isinstance(v, float) and pd.isna(v)) or (isinstance(v, str) and not v.strip())


def key(v):
    """An int key or None (blank / text that is not a number)."""
    if blank(v):
        return None
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return None


def keys(series: pd.Series) -> pd.Series:
    """Int keys as Python ints / None in an object column (pandas would turn [1, None] into floats)."""
    return pd.Series([key(v) for v in series], index=series.index, dtype=object)


def text(v) -> str:
    return "" if blank(v) else str(v).strip()


def ym(v) -> str:
    """YYYY-MM from text, an Excel date or a datetime; '' when blank, the raw text when it can't be read."""
    if blank(v):
        return ""
    if isinstance(v, (_dt.date, pd.Timestamp)):
        return f"{v.year:04d}-{v.month:02d}"
    s = str(v).strip()
    if len(s) >= 7 and s[4] in "-/" and s[:4].isdigit() and s[5:7].isdigit():
        return f"{s[:4]}-{s[5:7]}"
    return s


def valid_ym(s: str) -> bool:
    return len(s) == 7 and s[4] == "-" and s[:4].isdigit() and s[5:].isdigit() and 1 <= int(s[5:]) <= 12


def add_months(month: str, n: int) -> str:
    i = int(month[:4]) * 12 + int(month[5:]) - 1 + n
    return f"{i // 12:04d}-{i % 12 + 1:02d}"


def this_month() -> str:
    return _dt.date.today().strftime("%Y-%m")


def yes_no(v, default: str) -> str:
    t = text(v).lower()
    return default if not t else "Yes" if t in ("yes", "y", "true", "1") else "No" if t in ("no", "n", "false", "0") else text(v)


# ----------------------------------------------------------------------------------------------- reading
def has_typed_layout(path) -> bool:
    """True when the workbook has the Assignments and Targets sheets (the one-file layout)."""
    try:
        names = pd.ExcelFile(path).sheet_names
    except Exception:  # noqa: BLE001 -- unreadable: the normal readers report it
        return False
    return "Assignments" in names and "Targets" in names


def _rows(sheet: pd.DataFrame, cols: list[str], keycols: list[str]) -> pd.DataFrame:
    sheet = sheet.rename(columns=lambda c: str(c).strip())
    for c in cols:
        if c not in sheet.columns:
            sheet[c] = None
    sheet = sheet[cols]
    keep = ~sheet[keycols].apply(lambda s: s.map(blank)).all(axis=1)
    return sheet[keep].reset_index(drop=True)


def read(path) -> dict[str, pd.DataFrame]:
    """The typed sheets, normalized. Formula columns are never read."""
    raw = pd.read_excel(path, sheet_name=None, dtype=object)
    p = _rows(raw["People"], PEOPLE_TYPED, ["SalespersonKey", "Name"])
    p["SalespersonKey"], p["ChannelKey"] = keys(p["SalespersonKey"]), keys(p["ChannelKey"])
    for c in ("Name", "DistributionChannel", "Notes"):
        p[c] = p[c].map(text)
    p["Seller"] = p["Seller"].map(lambda v: yes_no(v, "Yes"))
    o = _rows(raw["Org"], ORG_TYPED, ["TeamKey", "TeamName"])
    for c in ("CompanyKey", "SegmentKey", "TeamLeaderKey", "ManagerKey", "DirectorKey"):
        o[c] = keys(o[c])
    for c in ("TeamKey", "TeamName", "Company", "City", "Territory", "Segment", "TeamStatus", "Notes"):
        o[c] = o[c].map(text)
    o["ValidFrom"], o["ValidTo"] = o["ValidFrom"].map(ym), o["ValidTo"].map(ym)
    a = _rows(raw["Assignments"], ASSIGN_COLS, ["SalespersonKey", "FromMonth", "Event"])
    a["SalespersonKey"], a["VacantSeatKey"] = keys(a["SalespersonKey"]), keys(a["VacantSeatKey"])
    a["FromMonth"] = a["FromMonth"].map(ym)
    for c in ("SalesTeamKey", "Event", "Channel", "Notes"):
        a[c] = a[c].map(text)
    a["Event"] = a["Event"].map(lambda e: next((x for x in EVENTS if x.lower() == e.lower()), e))
    a["TargetFollows"] = a["TargetFollows"].map(lambda v: yes_no(v, "Yes"))
    a["SheetRow"] = range(2, len(a) + 2)
    t = _rows(raw["Targets"], TARGET_TYPED, ["Year", "Month", "SalespersonKey"])
    for c in ("Year", "Month", "SalespersonKey"):
        t[c] = keys(t[c])
    for c in ("Target_Revenue", "Target_Volume", "ASP_LY", "ASP_ThisYear"):
        t[c] = pd.to_numeric(t[c], errors="coerce")
    t["TargetLevel"] = t["TargetLevel"].map(lambda v: text(v) or "Salesperson")
    t["SheetRow"] = range(2, len(t) + 2)
    out = {"People": p, "Org": o, "Assignments": a, "Targets": t}
    for name in ("channel", "segment", "OdooUsers", "OdooTeams"):
        out[name] = raw.get(name, pd.DataFrame())
    return out


# ----------------------------------------------------------------------------------------------- the model
def timeline(assign: pd.DataFrame, people: pd.DataFrame) -> pd.DataFrame:
    """Assignments sorted per person, with the effective team (blank on Left; a Change row keeps the team when blank)
    and channel (carried forward; else People.DistributionChannel)."""
    channel0 = dict(zip(people["SalespersonKey"], people["DistributionChannel"]))
    a = assign.sort_values(["SalespersonKey", "FromMonth", "SheetRow"], kind="stable").copy()
    teams, channels = [], []
    prev_key, team, channel = None, "", ""
    for r in a.itertuples():
        if r.SalespersonKey != prev_key:
            prev_key, team, channel = r.SalespersonKey, "", channel0.get(r.SalespersonKey, "")
        if r.Event == "Left":
            team = ""
        elif r.SalesTeamKey or r.Event != "Change":
            team = r.SalesTeamKey
        channel = r.Channel or channel
        teams.append(team)
        channels.append("" if r.Event == "Left" else channel)
    a["Team"], a["EffChannel"] = teams, channels
    return a.reset_index(drop=True)


def at_month(tl: pd.DataFrame, person: int, month: str):
    """The person's timeline row in effect in ``month`` (None before their first row)."""
    rows = tl[(tl["SalespersonKey"] == person) & (tl["FromMonth"] <= month)]
    return None if rows.empty else rows.iloc[-1]


def derive_people(s: dict[str, pd.DataFrame], as_of: str | None = None) -> pd.DataFrame:
    """People with TeamKey, Status and LeftMonth computed from Assignments (see the module rules)."""
    as_of = as_of or this_month()
    p = s["People"].copy()
    tl = timeline(s["Assignments"], p)
    team, status, left = [], [], []
    for r in p.itertuples():
        rows = tl[tl["SalespersonKey"] == r.SalespersonKey]
        last = rows.iloc[-1] if len(rows) else None
        is_left = last is not None and last["Event"] == "Left"
        seated = rows[rows["Event"] != "Left"]
        upto = seated[seated["FromMonth"] <= as_of]
        pick = upto.iloc[-1] if len(upto) else (seated.iloc[0] if len(seated) else None)
        team.append("" if pick is None else pick["Team"])
        status.append("Left" if is_left else "Inactive" if r.Seller == "No" else "Active")
        left.append(add_months(last["FromMonth"], -1) if is_left and valid_ym(last["FromMonth"]) else "")
    p["TeamKey"], p["Status"], p["LeftMonth"] = team, status, left
    return p


def _org_row(org: pd.DataFrame, team: str, month: str):
    m = org[(org["TeamKey"] == team) & (org["ValidFrom"] <= month) & (org["ValidTo"] >= month)]
    return m.iloc[0] if len(m) == 1 else None


def build_targets(s: dict[str, pd.DataFrame], *, strict: bool = True) -> pd.DataFrame:
    """The sales_targets.xlsx Targets sheet (TARGET_COLS): every typed row in sheet order, then the generated Director
    rows. ``strict``: a row without a team or Org row raises (else it is written without them)."""
    p, org = s["People"], s["Org"]
    names = dict(zip(p["SalespersonKey"], p["Name"]))
    tl = timeline(s["Assignments"], p)
    out, problems = [], []
    for r in s["Targets"].itertuples():
        month = f"{r.Year:04d}-{r.Month:02d}"
        at = at_month(tl, r.SalespersonKey, month)
        team = "" if at is None else at["Team"]
        o = _org_row(org, team, month) if team else None
        if strict and (not team or o is None):
            problems.append(f"Targets row {r.SheetRow}: {month} key {r.SalespersonKey} has "
                            + ("no team in Assignments" if not team else f"no single Org row of {team} valid that month"))
            continue
        out.append({
            "Year": r.Year, "Month": r.Month, "YearMonth": month, "TargetDate": pd.Timestamp(r.Year, r.Month, 1),
            "TargetLevel": r.TargetLevel, "Company": None if o is None else (o["Company"] or None),
            "SalesTeam": None if o is None else (o["TeamName"] or None), "SalesTeamKey": team or None,
            "Salesperson": names.get(r.SalespersonKey), "SalesSegment": None if o is None else (o["Segment"] or None),
            "City": None if o is None else (o["City"] or None), "Currency": CURRENCY,
            "Target_Revenue": r.Target_Revenue, "Target_Volume": r.Target_Volume, "ASP_LY": r.ASP_LY, "ASP_ThisYear": r.ASP_ThisYear,
            "DistributionChannel": (at["EffChannel"] or None) if at is not None else None, "SalespersonKey": r.SalespersonKey,
            "CompanyKey": None if o is None else o["CompanyKey"]})
    if problems:
        raise StructureFileError(problems[:30] + ([f"... {len(problems) - 30} more"] if len(problems) > 30 else []))
    t = pd.DataFrame(out, columns=TARGET_COLS)
    d = director_rows(t, org, names, strict=strict)
    return pd.concat([t, d.dropna(axis=1, how="all")], ignore_index=True)[TARGET_COLS] if len(d) else t


def director_rows(t: pd.DataFrame, org: pd.DataFrame, names: dict, *, strict: bool = True) -> pd.DataFrame:
    """One row per month (>= DIRECTOR_ROWS_FROM) and segment B2B / B2C: the segment's Salesperson total, owned by the
    single Org.DirectorKey of that segment's teams with targets that month."""
    sp = t[t["TargetLevel"].str.lower().eq("salesperson") & t["YearMonth"].ge(DIRECTOR_ROWS_FROM)]
    rows, problems = [], []
    for seg in ("B2B", "B2C"):
        for month, g in sp[sp["SalesSegment"].str.upper().eq(seg)].groupby("YearMonth", sort=True):
            rows_now = [_org_row(org, team, month) for team in g["SalesTeamKey"].unique()]
            directors = {key(r["DirectorKey"]) for r in rows_now if r is not None} - {None}
            if len(directors) != 1:
                problems.append(f"{month} {seg}: the teams with targets have directors {sorted(directors) or 'none'} (need exactly one)")
                continue
            d = directors.pop()
            y, m = int(month[:4]), int(month[5:])
            rows.append({"Year": y, "Month": m, "YearMonth": month, "TargetDate": pd.Timestamp(y, m, 1), "TargetLevel": "Director",
                         "Company": None, "SalesTeam": None, "SalesTeamKey": DIRECTOR_TEAM_KEY, "Salesperson": names.get(d),
                         "SalesSegment": seg, "City": None, "Currency": CURRENCY, "Target_Revenue": round(float(g["Target_Revenue"].sum()), 2),
                         "Target_Volume": None, "ASP_LY": None, "ASP_ThisYear": None, "DistributionChannel": None,
                         "SalespersonKey": d, "CompanyKey": DIRECTOR_COMPANY_KEY})
    if problems and strict:
        raise StructureFileError(problems)
    return pd.DataFrame(rows, columns=TARGET_COLS)


# ----------------------------------------------------------------------------------------------- checks
def checks(s: dict[str, pd.DataFrame]) -> list[tuple[str, str, list[str]]]:
    """[(check, OK / ERROR / WARNING, details)] for Assignments and Targets (People / Org checks: structure_model.py)."""
    out = []
    add = lambda name, level, details: out.append((name, level if details else "OK", details))
    p, org, a, t = s["People"], s["Org"], s["Assignments"], s["Targets"]
    known = set(p["SalespersonKey"].dropna())
    teams = set(org["TeamKey"])
    tl = timeline(a, p)

    add("Assignments: SalespersonKey is in People", "ERROR",
        [f"row {r.SheetRow}: {r.SalespersonKey}" for r in a.itertuples() if r.SalespersonKey not in known])
    add("Assignments: FromMonth is YYYY-MM", "ERROR", [f"row {r.SheetRow}: {r.FromMonth!r}" for r in a.itertuples() if not valid_ym(r.FromMonth)])
    add("Assignments: Event is Join, Transfer, Change or Left", "ERROR",
        [f"row {r.SheetRow}: {r.Event!r}" for r in a.itertuples() if r.Event not in EVENTS])
    add("Assignments: TargetFollows is Yes or No", "ERROR",
        [f"row {r.SheetRow}: {r.TargetFollows!r}" for r in a.itertuples() if r.TargetFollows not in ("Yes", "No")])
    add("Assignments: SalesTeamKey is in Org", "ERROR",
        [f"row {r.SheetRow}: {r.SalesTeamKey}" for r in a.itertuples() if r.SalesTeamKey and r.SalesTeamKey not in teams])
    add("Assignments: a Join / Transfer row has a team, a Left row has none", "ERROR",
        [f"row {r.SheetRow}: {r.Event} {r.SalesTeamKey or '(blank)'}" for r in a.itertuples()
         if (r.Event in ("Join", "Transfer") and not r.SalesTeamKey) or (r.Event == "Left" and r.SalesTeamKey)])
    channels = {text(v) for v in s["channel"].get("DistributionChannel", [])}
    add("Assignments: Channel is in sheet channel", "ERROR",
        [f"row {r.SheetRow}: {r.Channel}" for r in a.itertuples() if r.Channel and channels and r.Channel not in channels])
    dup = a[a.duplicated(["SalespersonKey", "FromMonth"], keep=False)]
    add("No person in two teams in the same month (one Assignments row per person per FromMonth)", "ERROR",
        [f"{k} {m}: rows {', '.join(str(x) for x in g['SheetRow'])}" for (k, m), g in dup.groupby(["SalespersonKey", "FromMonth"])])
    seq = []
    for k, g in tl.groupby("SalespersonKey"):
        events = list(g["Event"])
        for i, e in enumerate(events):
            prev = events[i - 1] if i else None
            if e == "Join" and prev not in (None, "Left"):
                seq.append(f"{k} {g['FromMonth'].iloc[i]}: Join while already in a team (use Transfer)")
            if e in ("Transfer", "Change", "Left") and prev in (None, "Left"):
                seq.append(f"{k} {g['FromMonth'].iloc[i]}: {e} without a team before it (start with Join)")
            if e == "Transfer" and prev not in (None, "Left") and g["Team"].iloc[i] == g["Team"].iloc[i - 1]:
                seq.append(f"{k} {g['FromMonth'].iloc[i]}: Transfer to the same team (use Change)")
            if e == "Change" and i and g["SalesTeamKey"].iloc[i] and g["Team"].iloc[i] != g["Team"].iloc[i - 1]:
                seq.append(f"{k} {g['FromMonth'].iloc[i]}: Change to another team (use Transfer)")
    add("Assignments: Join / Transfer / Change / Left follow each other correctly", "ERROR", seq)
    add("TargetFollows = No is applied (VacantSeatKey filled by structure_model.py build)", "ERROR",
        [f"row {r.SheetRow}: {r.SalespersonKey} {r.Event} {r.FromMonth}" for r in a.itertuples()
         if r.TargetFollows == "No" and r.Event in ("Transfer", "Left") and r.VacantSeatKey is None])
    add("TargetFollows = No only on a Transfer or Left row", "ERROR",
        [f"row {r.SheetRow}: {r.Event}" for r in a.itertuples() if r.TargetFollows == "No" and r.Event not in ("Transfer", "Left")])

    # Targets
    add("Targets: Year, Month (1-12) and SalespersonKey are filled", "ERROR",
        [f"row {r.SheetRow}" for r in t.itertuples() if r.Year is None or r.Month is None or not 1 <= r.Month <= 12 or r.SalespersonKey is None])
    tt = t[[y is not None and m is not None and 1 <= m <= 12 and k is not None for y, m, k in zip(t["Year"], t["Month"], t["SalespersonKey"])]]
    add("Targets: SalespersonKey is in People", "ERROR", [f"row {r.SheetRow}: {r.SalespersonKey}" for r in tt.itertuples() if r.SalespersonKey not in known])
    add("Targets: TargetLevel is Salesperson (Director rows are generated)", "ERROR",
        [f"row {r.SheetRow}: {r.TargetLevel}" for r in tt.itertuples() if r.TargetLevel.lower() != "salesperson"])
    d = tt[tt.duplicated(["Year", "Month", "SalespersonKey"], keep=False)]
    add("Targets: one row per person per month", "ERROR",
        [f"{y}-{m:02d} {k}: rows {', '.join(str(x) for x in g['SheetRow'])}" for (y, m, k), g in d.groupby(["Year", "Month", "SalespersonKey"])])
    no_team, after_left, no_org = [], [], []
    for r in tt.itertuples():
        month = f"{r.Year:04d}-{r.Month:02d}"
        at = at_month(tl, r.SalespersonKey, month)
        if at is None:
            no_team.append(f"row {r.SheetRow}: {month} {r.SalespersonKey} (no Assignments row on or before {month})")
        elif at["Event"] == "Left":
            after_left.append(f"row {r.SheetRow}: {month} {r.SalespersonKey} (left from {at['FromMonth']})")
        elif _org_row(org, at["Team"], month) is None:
            no_org.append(f"row {r.SheetRow}: {month} {at['Team']}")
    add("Every target row has an assignment (a team) for its month", "ERROR", no_team)
    add("No target after Left", "ERROR", after_left)
    add("Every target team has exactly one Org row valid in that month", "ERROR", no_org)

    # Vacant seats
    vacant = {k for k in known if k is not None and k >= VACANT_MIN_KEY}
    users = s["OdooUsers"]
    mapped = {key(v) for v in users.get("SalespersonKey", [])}
    roles = {k for c in ("TeamLeaderKey", "ManagerKey", "DirectorKey") for k in org[c].dropna()}
    add("Vacant seats (9001+) have no person: no Odoo user, no role", "ERROR",
        [f"{k}: Odoo user" for k in sorted(vacant & mapped)] + [f"{k}: holds a role in Org" for k in sorted(vacant & roles)])
    return out


def errors(s: dict[str, pd.DataFrame]) -> list[str]:
    return [f"{name}: {d}" for name, level, details in checks(s) if level == "ERROR" for d in details]


# ----------------------------------------------------------------------------------------------- files
def write_targets(t: pd.DataFrame, path) -> None:
    """sales_targets.xlsx: sheet Targets first (TargetsLoader reads the first sheet), then a note sheet."""
    with pd.ExcelWriter(path, engine="openpyxl") as xw:
        t.to_excel(xw, sheet_name="Targets", index=False)
        pd.DataFrame({"Note": ["GENERATED from Sales_Target_Structure.xlsx (sheet Targets + Assignments) by "
                               "structure_model.py export. Do not edit: change Sales_Target_Structure.xlsx instead."]}
                     ).to_excel(xw, sheet_name="README", index=False)


def write_value_copy(src, people: pd.DataFrame, path) -> None:
    """The workbook with People.TeamKey / Status / LeftMonth as values (the readers see no formulas there)."""
    from openpyxl import load_workbook

    wb = load_workbook(src)
    ws = wb["People"]
    header = {str(c.value).strip(): c.column for c in ws[1] if c.value is not None}
    derived = {int(r.SalespersonKey): r for r in people.itertuples() if r.SalespersonKey is not None}
    for row in range(2, ws.max_row + 1):
        k = key(ws.cell(row, header["SalespersonKey"]).value)
        r = derived.get(k)
        for col in PEOPLE_DERIVED:
            ws.cell(row, header[col]).value = None if r is None else (getattr(r, col) or None)
    wb.save(path)


@dataclass(frozen=True)
class Materialized:
    structure: Path
    targets: Path


def cache_dir() -> Path:
    return Path(os.getenv("ETL_STRUCTURE_CACHE_DIR") or Path(tempfile.gettempdir()) / "etl_structure_cache")


def materialize(src, out_root: Path | None = None) -> Materialized:
    """Value-only Sales_Target_Structure.xlsx + generated sales_targets.xlsx for this file and month (cached: the same
    upload in the same month gives the same files and hashes). Raises StructureFileError on any ERROR check."""
    src = Path(src)
    digest = hashlib.sha256(src.read_bytes()).hexdigest()[:20]
    month = this_month()
    out = (out_root or cache_dir()) / f"{digest}_{month}"
    m = Materialized(out / "Sales_Target_Structure.xlsx", out / "sales_targets.xlsx")
    if m.structure.is_file() and m.targets.is_file():
        return m
    s = read(src)
    problems = errors(s)
    if problems:
        raise StructureFileError(problems[:40] + ([f"... {len(problems) - 40} more"] if len(problems) > 40 else []))
    people = derive_people(s, month)
    targets = build_targets(s)
    out.mkdir(parents=True, exist_ok=True)
    tmp_t, tmp_s = out / f".t{os.getpid()}.xlsx", out / f".s{os.getpid()}.xlsx"
    write_targets(targets, tmp_t)
    write_value_copy(src, people, tmp_s)
    os.replace(tmp_t, m.targets)
    os.replace(tmp_s, m.structure)
    return m
