"""Excel inputs owned by core: the org file, off days (OffDays.xlsx) and blocked customers
(BlockedCustomers.xlsx). Products come from Odoo only (PRODUCTS.xlsx was retired on 2026-11-03).

Each sheet is validated against its schema (etl_platform.sources.excel) and copied as a whole into its
raw_excel_* table (replace_all), with the Excel row number and the file's SHA-256, so every dimension row can be
traced to the exact file and row it came from. The ETL never writes to an input file.

The org file (2026-11-29) is Sales_Target_Structure.xlsx when the input folder (or the admin upload) has it, else
SalesTeam.xlsx. The structure file holds the same OdooUsers / OdooTeams / channel / segment sheets, People instead of
salesperson (+ LeftMonth, Notes; Status Active / Inactive / Left) and Org instead of salesteam: one row per team per
validity period with the team's Team Leader / Manager / Director. raw_excel_sales_team gets the Org row valid this
month (else the team's latest row), raw_excel_salesperson the People columns it always had plus LeftMonth, and
raw_excel_org every Org row (the hierarchy: core.transforms.hierarchy). With SalesTeam.xlsx raw_excel_org is empty and
LeftMonth blank.

Key columns (docs/rename-map.md): SalespersonKey / ChannelKey / SegmentKey / CompanyKey in the org file,
CompanyKey in OffDays.xlsx, CustomerKey (Odoo commercial partner id) in BlockedCustomers.xlsx.
"""

from __future__ import annotations

import datetime as _dt
from dataclasses import dataclass

import pandas as pd

from etl_platform.load import replace_all
from etl_platform.runner import RunContext, TaskResult
from etl_platform.sources.excel import Column, ExcelSchemaError, ExcelSource, SheetSchema

ORG_FILE = "SalesTeam.xlsx"  # the org datasets' file marker (and the fallback file)
STRUCTURE_FILE = "Sales_Target_Structure.xlsx"
OFFDAYS_FILE = "OffDays.xlsx"
BLOCKED_FILE = "BlockedCustomers.xlsx"

SALESPERSON = SheetSchema(
    sheet=("salesperson", "People", "Salespeople"),
    columns=(
        Column("SalespersonKey", "int", nullable=False, unique=True),
        Column("Name", "str", nullable=False, unique=True, aliases=("Salesperson", "Sales Person", "Employee")),
        Column("TeamKey", "str", aliases=("Team Key", "Team Code")),
        Column("Status", "str", allowed=("Active", "Inactive", "Left", "ACTIVE", "INACTIVE", "LEFT", "active", "inactive", "left")),
        Column("DistributionChannel", "str", aliases=("Distribution Channel", "Channel")),
        Column("ChannelKey", "int"),
    ),
)
PEOPLE = SheetSchema(  # Sales_Target_Structure.xlsx
    sheet=("People",),
    columns=SALESPERSON.columns + (Column("LeftMonth", "str", required=False), Column("Notes", "str", required=False)),
)
SALES_TEAM = SheetSchema(
    sheet=("salesteam", "Teams", "Sales Team"),
    columns=(
        Column("TeamKey", "str", nullable=False, unique=True, aliases=("Team Key", "Team Code")),
        Column("TeamName", "str", aliases=("Team Name",)),
        Column("Company", "str"),
        Column("CompanyKey", "int", nullable=False),
        Column("City", "str", aliases=("Branch",)),
        Column("Territory", "str", required=False),
        Column("Segment", "str", aliases=("SalesSegment", "Sales Segment")),
        Column("SegmentKey", "int", nullable=False),
        Column("Status", "str"),
    ),
)
ORG = SheetSchema(  # Sales_Target_Structure.xlsx: one row per team per validity period
    sheet=("Org",),
    columns=(
        Column("TeamKey", "str", nullable=False),
        Column("TeamName", "str"),
        Column("Company", "str"),
        Column("CompanyKey", "int", nullable=False),
        Column("City", "str"),
        Column("Territory", "str", required=False),
        Column("Segment", "str"),
        Column("SegmentKey", "int", nullable=False),
        Column("TeamStatus", "str", aliases=("Status",)),
        Column("TeamLeaderKey", "int", required=False),
        Column("ManagerKey", "int", required=False),
        Column("DirectorKey", "int", required=False),
        Column("ValidFrom", "str", nullable=False),
        Column("ValidTo", "str", nullable=False),
    ),
)
ODOO_USERS = SheetSchema(
    sheet=("OdooUsers", "Odoo Users"),
    columns=(
        Column("odoo_user_id", "int", nullable=False, unique=True),
        Column("SalespersonKey", "int", nullable=False),
        Column("odoo_user_name", "str", required=False),
        Column("note", "str", required=False),
    ),
)
ODOO_TEAMS = SheetSchema(
    sheet=("OdooTeams", "Odoo Teams"),
    columns=(
        Column("odoo_team_id", "int", nullable=False, unique=True),
        Column("SalesTeamKey", "str", nullable=False),  # an Excel org code, or SALESPERSON
        Column("odoo_team_name", "str", required=False),
        Column("note", "str", required=False),
    ),
)
CHANNEL = SheetSchema(
    sheet=("channel",),
    columns=(Column("ChannelKey", "int", nullable=False, unique=True), Column("DistributionChannel", "str", nullable=False, unique=True)),
)
SEGMENT = SheetSchema(
    sheet=("segment",),
    columns=(Column("SegmentKey", "int", nullable=False, unique=True), Column("Segment", "str", nullable=False, unique=True)),
)
OFFDAYS = SheetSchema(
    sheet=("Sheet1", "OffDays"),
    columns=(
        Column("Date", "date", nullable=False, date_format="%d/%m/%Y"),
        Column("OffDayType", "str"),
        Column("HolidayName", "str", required=False),
        Column("Reason", "str", required=False),
        Column("Country", "str"),
        Column("Company", "str"),
        Column("CompanyKey", "int"),
        Column("Branch", "str"),
        Column("IsActive", "bool"),
        Column("Source", "str", required=False),
        Column("Notes", "str", required=False),
    ),
)
BLOCKED = SheetSchema(
    sheet=("BlockedCustomers",),
    columns=(
        Column("CustomerKey", "int"),
        Column("CustomerID", "str"),
        Column("CustomerName", "str"),
        Column("IsBlocked", "bool"),
        Column("BlockedDate", "date", date_format="%d/%m/%Y"),
        Column("UnblockedDate", "date", date_format="%d/%m/%Y"),
        Column("BlockedReason", "str"),
        Column("Notes", "str"),
    ),
)


@dataclass(frozen=True)
class ExcelInput:
    dataset: str
    file: str
    schema: SheetSchema
    table: str
    rename: tuple[tuple[str, str], ...] = ()
    row_is_key: bool = False  # tables keyed by _excel_row (no natural key in the sheet)


INPUTS = (
    ExcelInput("raw_excel_salesperson", ORG_FILE, SALESPERSON, "raw_excel_salesperson"),
    ExcelInput("raw_excel_sales_team", ORG_FILE, SALES_TEAM, "raw_excel_sales_team"),
    ExcelInput("raw_excel_odoo_users", ORG_FILE, ODOO_USERS, "raw_excel_odoo_users"),
    ExcelInput("raw_excel_odoo_teams", ORG_FILE, ODOO_TEAMS, "raw_excel_odoo_teams"),
    ExcelInput("raw_excel_channel", ORG_FILE, CHANNEL, "raw_excel_channel"),
    ExcelInput("raw_excel_segment", ORG_FILE, SEGMENT, "raw_excel_segment"),
    ExcelInput("raw_excel_org", ORG_FILE, ORG, "raw_excel_org"),
    ExcelInput("raw_excel_offdays", OFFDAYS_FILE, OFFDAYS, "raw_excel_offdays", row_is_key=True),
    ExcelInput("raw_excel_blocked_customers", BLOCKED_FILE, BLOCKED, "raw_excel_blocked_customers", row_is_key=True),
)


def org_file(source: ExcelSource) -> str:
    """The org file a run reads: Sales_Target_Structure.xlsx when present (upload or input folder), else SalesTeam.xlsx."""
    return STRUCTURE_FILE if source.path(STRUCTURE_FILE).is_file() else ORG_FILE


def this_month() -> str:
    return _dt.date.today().strftime("%Y-%m")


def year_month_text(value) -> str | None:
    """YYYY-MM from text ("2026-07", "2026-07-01 00:00:00") or an Excel date; None when blank."""
    from core.transforms.org import _year_month

    text = _year_month(value)
    return text or None


def _read_structure(source: ExcelSource, spec: ExcelInput) -> pd.DataFrame:
    """raw_excel_salesperson / raw_excel_sales_team rows from the structure file's People / Org sheets, in the columns of
    the SalesTeam.xlsx schemas (+ LeftMonth), and raw_excel_org (every Org row). The other org sheets have the same names
    and columns in both files."""
    if spec.schema is ORG:
        org = source.read(STRUCTURE_FILE, ORG)
        out = org[[c.name for c in ORG.columns]].copy()
        out["ValidFrom"] = out["ValidFrom"].map(year_month_text)
        out["ValidTo"] = out["ValidTo"].map(year_month_text).fillna("9999-12")
        out.attrs["excel_rows"] = org.attrs["excel_rows"]
        return out
    if spec.schema is SALESPERSON:
        people = source.read(STRUCTURE_FILE, PEOPLE)
        left = people["Status"].map(lambda v: isinstance(v, str) and v.strip().lower() == "left")
        no_month = people.loc[left & people["LeftMonth"].isna()]
        if len(no_month):
            rows = people.attrs["excel_rows"]
            raise ExcelSchemaError(source.path(STRUCTURE_FILE), "People",
                                   [f"row {rows[i]}: Status Left needs a LeftMonth (YYYY-MM)" for i in no_month.index])
        out = people[[c.name for c in SALESPERSON.columns]].copy()
        out["LeftMonth"] = people["LeftMonth"].map(year_month_text)
        out.attrs["excel_rows"] = people.attrs["excel_rows"]
        return out
    if spec.schema is SALES_TEAM:
        from core.transforms.org import current_org_rows

        org = source.read(STRUCTURE_FILE, ORG)
        rows = org.attrs["excel_rows"]
        now = current_org_rows(org, this_month())
        out = now.rename(columns={"TeamStatus": "Status"})[[c.name for c in SALES_TEAM.columns]].reset_index(drop=True)
        out.attrs["excel_rows"] = [rows[i] for i in now.index]
        return out
    return source.read(STRUCTURE_FILE, spec.schema)


def read_input(source: ExcelSource, spec: ExcelInput) -> pd.DataFrame:
    if spec.file == ORG_FILE and org_file(source) == STRUCTURE_FILE:
        df = _read_structure(source, spec)
    elif spec.schema is ORG:  # SalesTeam.xlsx has no Org sheet: no hierarchy
        df = pd.DataFrame(columns=[c.name for c in ORG.columns])
    else:
        df = source.read(spec.file, spec.schema)
    rows = df.attrs.get("excel_rows", list(range(2, len(df) + 2)))
    df = df.rename(columns=dict(spec.rename))
    df["_excel_row"] = rows
    return df


def load_excel_input(ctx: RunContext, spec: ExcelInput, *, transform=None) -> TaskResult:
    """Validates the sheet and replaces its raw_excel_* table. ``transform(df) -> df`` may finish the rows before
    they are written."""
    source = ctx.excel()
    df = read_input(source, spec)
    if transform is not None:
        df = transform(df)
    file = org_file(source) if spec.file == ORG_FILE else spec.file
    df["_file_sha256"] = ExcelSource.file_hash(source.path(file))
    df["_extracted_at"] = _dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None)
    df["_run_id"] = ctx.run_uid
    with ctx.engine.begin() as conn:
        deleted, inserted = replace_all(conn, spec.table, df)
    return TaskResult(rows_extracted=len(df), rows_loaded=inserted, details={"file": file, "replaced": deleted})
