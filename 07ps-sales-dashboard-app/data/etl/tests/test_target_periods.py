"""Regression: copied 2026 period cells on 2025 targets broke both sales jobs."""

import logging

import pandas as pd
import pytest
from sqlalchemy import Column, Integer, MetaData, String, Table

from departments.sales import conform as cf
from etl_platform.load import LoadError, _validate
from sales_pipeline.legacy_transform import TargetsLoader
from sales_pipeline.target_periods import normalize_target_periods
from scripts.sales import reload_targets


def source_targets():
    return pd.DataFrame([
        dict(Year=year, Month=month, YearMonth=f"2026-{month:02d}",
             TargetDate="2026-12-01", TargetLevel="Salesperson", Company="Majaal",
             CompanyKey=1, SalesTeamKey="MJ-EST-BB", Salesperson="A",
             SalespersonKey=3, SalesSegment="B2B", Target_Revenue=year * month,
             Target_Volume=None)
        for year in (2025, 2026) for month in range(1, 13)
    ])


def test_loader_conformance_and_reload_agree_on_periods(monkeypatch, caplog):
    source = source_targets()
    monkeypatch.setattr(pd, "read_excel", lambda *a, **kw: source.copy())
    with caplog.at_level(logging.WARNING):
        loaded = TargetsLoader(logging.getLogger(__name__)).load("unused.xlsx")
    keys = cf.target_sheet_rows(source)
    fact = loaded.assign(CompanyKey=1, ChannelKey=2, SegmentKey=1)
    conformed = cf.conform_targets(fact, keys, cf.Conformed())
    reloaded = reload_targets.build(source, pd.DataFrame(), {"B2B": 1}, {})
    for result in (loaded, keys, conformed, reloaded):
        assert len(result) == 24
        assert result["YearMonth"].tolist() == [f"{y}-{m:02d}" for y in (2025, 2026) for m in range(1, 13)]
        assert result["TargetDate"].dt.strftime("%Y-%m").tolist() == result["YearMonth"].tolist()
        assert result["Target_Revenue"].tolist() == source["Target_Revenue"].tolist()
    assert not conformed.duplicated(reload_targets.PK).any()
    assert reloaded["DateKey"].tolist() == [y * 10000 + m * 100 + 1 for y in (2025, 2026) for m in range(1, 13)]
    assert "rebuilt period fields from Year/Month" in caplog.text


def test_missing_period_fields_and_invalid_rows():
    source = pd.DataFrame({"Year": [2025, 2026, None, 2026, 2026], "Month": [1, 2, 3, 0, 13]})
    result = normalize_target_periods(source)
    assert result["YearMonth"].tolist() == ["2025-01", "2026-02"]
    assert result["TargetDate"].tolist() == [pd.Timestamp(2025, 1, 1), pd.Timestamp(2026, 2, 1)]
    pd.testing.assert_frame_equal(normalize_target_periods(result), result)
    assert normalize_target_periods(source.iloc[0:0]).empty


def test_real_duplicate_targets_are_still_rejected():
    source = source_targets().iloc[[0, 0]].reset_index(drop=True)
    result = normalize_target_periods(source)
    table = Table("fact_sales_targets", MetaData(), *[
        Column(k, Integer if k in ("SalespersonKey", "CompanyKey") else String, primary_key=True)
        for k in reload_targets.PK
    ])
    with pytest.raises(LoadError, match="duplicate key"):
        _validate(table, result[reload_targets.PK], reload_targets.PK)
    with pytest.raises(ValueError, match="duplicate"):
        reload_targets.build(source, pd.DataFrame(), {"B2B": 1}, {})
