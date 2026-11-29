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
