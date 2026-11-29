"""Team-based sales hierarchy (2026-11-29): Salesperson -> Team Leader -> Manager -> Director.

Source: the Org sheet of Sales_Target_Structure.xlsx (raw_excel_org, one row per team per validity period) and the
TargetLevel = Salesperson rows of sales_targets.xlsx. docs/sales-targets-hierarchy-model.md.

Rules
  Roll-up      a team reports to its Team Leader; with no leader to its Manager; with no manager to its Director.
  Point in time every target month is joined to the Org row valid for that team and month (ValidFrom <= month <=
               ValidTo, both YYYY-MM, included): a team that changes manager in July counts for the old manager
               Jan-Jun and the new one Jul-Dec.
  Additive     only TargetLevel = Salesperson rows add up. Leader / manager / director targets are derived here and
               never stored as extra money; the hand-entered Director rows are a validation only (hierarchy_checks).
  Scope        the scope target of person P at level L in month M = the Salesperson targets of every team where P holds
               role L in M. RoleLevel 'Any' = every team P holds any role on, each team once (P both manager and
               leader of one team counts it once).
  Own quota    the part of the scope that is P's own Salesperson rows in those teams (personal is part of the scope,
               never added on top): Scope = OwnQuota + Team_ExclOwn.
"""

from __future__ import annotations

import pandas as pd

from core.transforms.org import _year_month

ROLE_COLUMNS = (("TeamLeaderKey", "Team Leader"), ("ManagerKey", "Manager"), ("DirectorKey", "Director"))
ANY_LEVEL = "Any"
OPEN_END = "9999-12"


def _key(value) -> int | None:
    if value is None or (not isinstance(value, str) and pd.isna(value)):
        return None
    text = str(value).strip()
    return int(float(text)) if text else None


def _months(first: str, last: str) -> list[str]:
    if not first or not last or first > last:
        return []
    return [p.strftime("%Y-%m") for p in pd.period_range(first, last, freq="M")]


def team_periods(org: pd.DataFrame) -> pd.DataFrame:
    """dim_sales_team_period: one row per Org row, keys as ints, the roll-up (ReportsTo) of each period."""
    rows = []
    for r in org.to_dict("records"):
        leader, manager, director = (_key(r.get(c)) for c, _ in ROLE_COLUMNS)
        reports = next(((k, level) for k, (_, level) in zip((leader, manager, director), ROLE_COLUMNS) if k is not None), (None, None))
        rows.append({
            "SalesTeamKey": str(r["TeamKey"]).strip(),
            "ValidFrom": _year_month(r["ValidFrom"]),
            "ValidTo": _year_month(r["ValidTo"]) or OPEN_END,
            "TeamLeaderKey": leader, "ManagerKey": manager, "DirectorKey": director,
            "ReportsToKey": reports[0], "ReportsToLevel": reports[1],
        })
    cols = ["SalesTeamKey", "ValidFrom", "ValidTo", "TeamLeaderKey", "ManagerKey", "DirectorKey", "ReportsToKey", "ReportsToLevel"]
    return pd.DataFrame(rows, columns=cols).sort_values(["SalesTeamKey", "ValidFrom"]).reset_index(drop=True)


def org_month(periods: pd.DataFrame, last_month: str) -> pd.DataFrame:
    """fact_org_month: YearMonth x SalesTeamKey -> the roles of the period valid that month, from each period's
    ValidFrom to its ValidTo (an open period, 9999-12, ends at ``last_month``). Overlapping periods are refused by
    hierarchy_checks before this runs; here the first period wins."""
    rows = []
    for r in periods.to_dict("records"):
        for ym in _months(r["ValidFrom"], min(r["ValidTo"], last_month)):
            rows.append({"YearMonth": ym, **{k: r[k] for k in ("SalesTeamKey", "TeamLeaderKey", "ManagerKey", "DirectorKey",
                                                                "ReportsToKey", "ReportsToLevel")}})
    cols = ["YearMonth", "SalesTeamKey", "TeamLeaderKey", "ManagerKey", "DirectorKey", "ReportsToKey", "ReportsToLevel"]
    out = pd.DataFrame(rows, columns=cols).drop_duplicates(["YearMonth", "SalesTeamKey"], keep="first")
    return out.sort_values(["YearMonth", "SalesTeamKey"]).reset_index(drop=True)


def salesperson_targets(sheet: pd.DataFrame) -> pd.DataFrame:
    """The TargetLevel = Salesperson rows of the Targets sheet: YearMonth (from Year + Month), SalespersonKey,
    SalesTeamKey, CompanyKey, SalesSegment, Target_Revenue, Target_Volume."""
    cols = ["YearMonth", "SalespersonKey", "SalesTeamKey", "CompanyKey", "SalesSegment", "Target_Revenue", "Target_Volume"]
    if sheet is None or sheet.empty:
        return pd.DataFrame(columns=cols)
    level = sheet["TargetLevel"].astype(str).str.strip().str.lower() if "TargetLevel" in sheet.columns else pd.Series("salesperson", index=sheet.index)
    year, month = pd.to_numeric(sheet["Year"], errors="coerce"), pd.to_numeric(sheet["Month"], errors="coerce")
    t = sheet[level.eq("salesperson") & year.notna() & month.between(1, 12)].copy()
    out = pd.DataFrame({
        "YearMonth": [f"{int(y):04d}-{int(m):02d}" for y, m in zip(year[t.index], month[t.index])],
        "SalespersonKey": [_key(v) for v in t["SalespersonKey"]],
        "SalesTeamKey": [str(v).strip() if isinstance(v, str) and v.strip() else "" for v in t["SalesTeamKey"]],
        "CompanyKey": [_key(v) for v in t["CompanyKey"]] if "CompanyKey" in t.columns else None,
        "SalesSegment": t["SalesSegment"].astype(str).str.strip().str.upper() if "SalesSegment" in t.columns else "",
        "Target_Revenue": pd.to_numeric(t["Target_Revenue"], errors="coerce").fillna(0.0).to_numpy(),
        "Target_Volume": pd.to_numeric(t.get("Target_Volume"), errors="coerce").fillna(0.0).to_numpy() if "Target_Volume" in t.columns else 0.0,
    })
    return out.reset_index(drop=True)[cols]


def scope_targets(targets: pd.DataFrame, months: pd.DataFrame, teams: pd.DataFrame) -> pd.DataFrame:
    """fact_sales_scope_targets: per YearMonth x PersonKey x RoleLevel x SalesTeamKey, the team's Salesperson targets
    (scope) and the person's own rows in it (own quota). ``teams``: SalesTeamKey -> CompanyKey, SegmentKey."""
    cols = ["YearMonth", "PersonKey", "RoleLevel", "SalesTeamKey", "CompanyKey", "SegmentKey", "is_direct",
            "Target_Revenue", "Target_Volume", "Own_Target_Revenue", "Own_Target_Volume"]
    t = targets[targets["SalesTeamKey"].ne("")]
    if t.empty or months.empty:
        return pd.DataFrame(columns=cols)
    team_month = t.groupby(["YearMonth", "SalesTeamKey"], as_index=False)[["Target_Revenue", "Target_Volume"]].sum()
    own = t.groupby(["YearMonth", "SalesTeamKey", "SalespersonKey"])[["Target_Revenue", "Target_Volume"]].sum()
    joined = team_month.merge(months, on=["YearMonth", "SalesTeamKey"], how="inner")
    company = dict(zip(teams["SalesTeamKey"], teams["CompanyKey"]))
    segment = dict(zip(teams["SalesTeamKey"], teams["SegmentKey"]))
    rows = []
    for r in joined.to_dict("records"):
        holders: dict[int, list[str]] = {}
        for col, level in ROLE_COLUMNS:
            k = _key(r[col])
            if k is not None:
                holders.setdefault(k, []).append(level)
        for person, levels in holders.items():
            own_rev, own_vol = (own.loc[(r["YearMonth"], r["SalesTeamKey"], person)].tolist()
                                if (r["YearMonth"], r["SalesTeamKey"], person) in own.index else (0.0, 0.0))
            for level in [*levels, ANY_LEVEL]:
                rows.append({"YearMonth": r["YearMonth"], "PersonKey": person, "RoleLevel": level, "SalesTeamKey": r["SalesTeamKey"],
                             "CompanyKey": int(company.get(r["SalesTeamKey"], -1)), "SegmentKey": int(segment.get(r["SalesTeamKey"], -1)),
                             "is_direct": int(_key(r["ReportsToKey"]) == person),
                             "Target_Revenue": round(float(r["Target_Revenue"]), 2), "Target_Volume": round(float(r["Target_Volume"]), 4),
                             "Own_Target_Revenue": round(float(own_rev), 2), "Own_Target_Volume": round(float(own_vol), 4)})
    out = pd.DataFrame(rows, columns=cols)
    return out.sort_values(["YearMonth", "PersonKey", "RoleLevel", "SalesTeamKey"]).reset_index(drop=True)


def scope_summary(scope: pd.DataFrame) -> pd.DataFrame:
    """Per YearMonth x PersonKey x RoleLevel: Teams, Scope, OwnQuota, Team_ExclOwn (= Scope - OwnQuota)."""
    g = scope.groupby(["YearMonth", "PersonKey", "RoleLevel"], as_index=False).agg(
        Teams=("SalesTeamKey", "nunique"), Scope=("Target_Revenue", "sum"), OwnQuota=("Own_Target_Revenue", "sum"))
    g["Team_ExclOwn"] = g["Scope"] - g["OwnQuota"]
    return g


def salesperson_team_month(targets: pd.DataFrame) -> pd.DataFrame:
    """fact_salesperson_team_month: the team of each seller's Salesperson target rows per month (the largest target
    when a seller has rows in two teams), i.e. the team their actuals of that month roll up to."""
    cols = ["YearMonth", "SalespersonKey", "SalesTeamKey"]
    t = targets[targets["SalesTeamKey"].ne("") & targets["SalespersonKey"].notna()]
    if t.empty:
        return pd.DataFrame(columns=cols)
    g = t.groupby(["YearMonth", "SalespersonKey", "SalesTeamKey"], as_index=False)["Target_Revenue"].sum()
    g = g.sort_values(["YearMonth", "SalespersonKey", "Target_Revenue", "SalesTeamKey"], ascending=[True, True, False, True])
    out = g.drop_duplicates(["YearMonth", "SalespersonKey"], keep="first")[cols]
    return out.astype({"SalespersonKey": "int64"}).sort_values(cols[:2]).reset_index(drop=True)


# -- checks ------------------------------------------------------------------------------------------------------------
LEVEL_ROWS = {"team leader": "Team Leader", "manager": "Manager", "director": "Director"}  # TargetLevel -> RoleLevel
TOLERANCE = 1.0  # LYD


def level_rows(sheet: pd.DataFrame | None) -> pd.DataFrame:
    """The hand-entered TargetLevel = Team Leader / Manager / Director rows (validation only, never summed)."""
    cols = ["YearMonth", "PersonKey", "RoleLevel", "Target_Revenue"]
    if sheet is None or sheet.empty or "TargetLevel" not in sheet.columns:
        return pd.DataFrame(columns=cols)
    level = sheet["TargetLevel"].astype(str).str.strip().str.lower().map(LEVEL_ROWS)
    t = sheet[level.notna()]
    out = pd.DataFrame({
        "YearMonth": [f"{int(y):04d}-{int(m):02d}" for y, m in zip(pd.to_numeric(t["Year"]), pd.to_numeric(t["Month"]))],
        "PersonKey": [_key(v) for v in t["SalespersonKey"]], "RoleLevel": level[t.index].to_numpy(),
        "Target_Revenue": pd.to_numeric(t["Target_Revenue"], errors="coerce").fillna(0.0).to_numpy()})
    return out.groupby(cols[:3], as_index=False)["Target_Revenue"].sum()


def hierarchy_checks(periods: pd.DataFrame, months: pd.DataFrame, targets: pd.DataFrame, scope: pd.DataFrame,
                     people: pd.DataFrame, sheet: pd.DataFrame | None) -> tuple[list[str], dict[str, list]]:
    """(errors, warnings by check). Errors make the hierarchy ambiguous (the task stops); warnings are listed in the
    task details and the run log. ``people``: SalespersonKey, salesperson, status, left_month (dim_salesperson)."""
    errors: list[str] = []
    warn: dict[str, list] = {}
    if periods.empty:  # no structure file: no hierarchy to check
        return errors, warn
    for r in periods.itertuples():
        if len(r.ValidFrom) != 7 or len(r.ValidTo) != 7 or r.ValidFrom[4] != "-" or r.ValidTo[4] != "-" or r.ValidFrom > r.ValidTo:
            errors.append(f"Org {r.SalesTeamKey}: ValidFrom {r.ValidFrom!r} / ValidTo {r.ValidTo!r} must be YYYY-MM with From <= To")
    for team, g in periods.sort_values("ValidFrom").groupby("SalesTeamKey"):
        g = g.reset_index(drop=True)
        for i in range(1, len(g)):
            if g.loc[i, "ValidFrom"] <= g.loc[i - 1, "ValidTo"]:
                errors.append(f"Org {team}: periods {g.loc[i-1, 'ValidFrom']}..{g.loc[i-1, 'ValidTo']} and "
                              f"{g.loc[i, 'ValidFrom']}..{g.loc[i, 'ValidTo']} overlap (a team rolls up to one Director a month)")
    known = {int(k): (n, s, _year_month(m) or None) for k, n, s, m in
             zip(people["SalespersonKey"], people["salesperson"], people["status"], people["left_month"])}
    for r in periods.itertuples():
        for col, level in ROLE_COLUMNS:
            k = getattr(r, col)
            if k is None or pd.isna(k):
                continue
            k = int(k)
            if k not in known:
                warn.setdefault("role key not in People", []).append(f"{r.SalesTeamKey} {level} {k}")
            elif known[k][1] == "Left" and known[k][2] and r.ValidTo > known[k][2]:
                warn.setdefault("a person who left holds a role after LeftMonth", []).append(
                    f"{k} {known[k][0]}: {level} of {r.SalesTeamKey} until {r.ValidTo} (left {known[k][2]})")
            elif known[k][1] == "Inactive":
                warn.setdefault("an Inactive person holds a role", []).append(f"{k} {known[k][0]}: {level} of {r.SalesTeamKey}")

    t = targets[targets["SalesTeamKey"].ne("")]
    covered = t.merge(months, on=["YearMonth", "SalesTeamKey"], how="left", indicator=True)
    outside = covered[covered["_merge"].eq("left_only")].groupby(["YearMonth", "SalesTeamKey"])["Target_Revenue"].sum()
    warn["target team-month without an Org row (outside every scope)"] = [f"{ym} {team}: {v:,.2f}" for (ym, team), v in outside.items()]
    no_dir = covered[covered["_merge"].eq("both") & covered["DirectorKey"].isna()].groupby(["YearMonth", "SalesTeamKey"])["Target_Revenue"].sum()
    warn["target team-month without a Director"] = [f"{ym} {team}: {v:,.2f}" for (ym, team), v in no_dir.items()]
    no_team = targets[targets["SalesTeamKey"].eq("")]
    warn["Salesperson target row without a SalesTeamKey"] = [f"{r.YearMonth} {r.SalespersonKey}: {r.Target_Revenue:,.2f}" for r in no_team.itertuples()]

    total = targets.groupby("YearMonth")["Target_Revenue"].sum()
    directors = scope[scope["RoleLevel"].eq("Director")].groupby("YearMonth")["Target_Revenue"].sum()
    warn["directors' scopes <> sum of the Salesperson rows"] = [
        f"{ym}: directors {float(directors.get(ym, 0.0)):,.2f}, salespeople {v:,.2f}" for ym, v in total.items()
        if abs(float(directors.get(ym, 0.0)) - v) >= TOLERANCE]

    computed = scope[scope["RoleLevel"].ne(ANY_LEVEL)].groupby(["YearMonth", "PersonKey", "RoleLevel"])["Target_Revenue"].sum()
    warn["hand-entered level row <> computed scope"] = [
        f"{r.YearMonth} {r.RoleLevel} {r.PersonKey}: sheet {r.Target_Revenue:,.2f}, computed "
        f"{float(computed.get((r.YearMonth, r.PersonKey, r.RoleLevel), 0.0)):,.2f}"
        for r in level_rows(sheet).itertuples()
        if abs(float(computed.get((r.YearMonth, r.PersonKey, r.RoleLevel), 0.0)) - r.Target_Revenue) >= TOLERANCE]

    after = [f"{r.YearMonth} {int(r.SalespersonKey)} {known[int(r.SalespersonKey)][0]} (left {known[int(r.SalespersonKey)][2]})"
             for r in targets.dropna(subset=["SalespersonKey"]).drop_duplicates(["YearMonth", "SalespersonKey"]).itertuples()
             if int(r.SalespersonKey) in known and known[int(r.SalespersonKey)][1] == "Left" and known[int(r.SalespersonKey)][2]
             and r.YearMonth > known[int(r.SalespersonKey)][2]]
    warn["target month after LeftMonth"] = after
    return errors, {k: v for k, v in warn.items() if v}
