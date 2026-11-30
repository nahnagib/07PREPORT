"""Keep monthly target keys consistent with the sheet's Year and Month."""

import logging

import pandas as pd

log = logging.getLogger(__name__)


def normalize_target_periods(frame: pd.DataFrame) -> pd.DataFrame:
    """Rebuild derived period fields after filtering out unusable source rows.

    Copied Excel cells can retain another year's YearMonth/TargetDate. Year and
    Month define the target period; never drop or sum targets to hide collisions.
    """
    out = frame.copy()
    year = pd.to_numeric(out["Year"], errors="coerce")
    month = pd.to_numeric(out["Month"], errors="coerce")
    out = out.loc[year.notna() & month.notna() & month.between(1, 12)].copy()
    out["Year"] = year.loc[out.index].astype("int64")
    out["Month"] = month.loc[out.index].astype("int64")
    dates = pd.to_datetime(dict(year=out["Year"], month=out["Month"], day=1))
    periods = dates.dt.strftime("%Y-%m")
    changed = pd.Series(False, index=out.index)
    if "YearMonth" in out:
        supplied = out["YearMonth"].astype("string").str.strip()
        changed |= (supplied.notna() & supplied.ne(periods)).fillna(False)
    if "TargetDate" in out:
        supplied_date = pd.to_datetime(out["TargetDate"], errors="coerce")
        changed |= supplied_date.notna() & supplied_date.ne(dates)
    if changed.any():
        log.warning("sales_targets.xlsx: rebuilt period fields from Year/Month for %s row(s)", int(changed.sum()))
    out["YearMonth"] = periods
    out["TargetDate"] = dates
    return out.reset_index(drop=True)
