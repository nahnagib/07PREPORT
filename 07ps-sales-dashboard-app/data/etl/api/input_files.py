"""Replacing the ETL's manual input workbooks from the admin dashboard (GET/POST /etl/input-files).

Lives on the ETL API side, not in the Node backend, on purpose: this process resolves ETL_INPUT_DIR
exactly the way the pipeline does (config.input_check.env_dir), so an upload lands in the one folder
the next run will actually read -- whether that is /etl/input in Docker or data/etl/input natively.

An upload is only accepted after the file has been read the way the pipeline reads it:
  1. structural .xlsx check (config.input_check._check_xlsx),
  2. header check -- each loader fills a missing column with blanks instead of failing
     (DataFrameUtils.ensure_columns), so a renamed "Target_Revenue" would otherwise load as empty
     targets without any error. Headers are normalized the same way each loader does it (strip /
     rename / alias) before comparing,
  3. a dry parse through the real loader class, which must yield rows.
The previous file is then copied to the backup folder and the new one swapped in with os.replace.
Nothing here starts, schedules or touches a pipeline run.
"""
from __future__ import annotations

import gc
import hashlib
import os
import shutil
import tempfile
import threading
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from config.input_check import (
    DEFAULT_INPUT_DIR,
    ETL_ROOT,
    OPTIONAL_INPUT_FILES,
    REQUIRED_INPUT_FILES,
    _check_xlsx,
    admin_input_files,
    admin_upload_dir,
    effective_input_path,
    env_dir,
    has_sheets,
    resolve_dir,
)

MAX_UPLOAD_BYTES = 5 * 1024 * 1024
DEFAULT_BACKUP_DIR = ETL_ROOT / "input_backups"
BACKUP_LISTING_LIMIT = 5

_replace_lock = threading.Lock()


class UploadRejected(Exception):
    """The upload is refused; ``str(exc)`` is shown to the admin as-is."""

    def __init__(self, message: str, status: int = 422, problems: list[str] | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.problems = problems or []


@dataclass(frozen=True)
class SheetSpec:
    label: str
    required: tuple[str, ...]
    optional: tuple[str, ...] = ()
    # None = the first sheet (pandas' default, which is what every single-sheet loader reads).
    sheet_candidates: tuple[str, ...] | None = None
    strip_headers: bool = False
    rename: dict[str, str] = field(default_factory=dict)
    # SalesOrgRepository-style alias map (whitespace/case-insensitive), applied via rename_by_alias.
    aliases: dict[str, list[str]] | None = None


@dataclass(frozen=True)
class SlotSpec:
    name: str
    feeds: str
    sheets: tuple[SheetSpec, ...]
    # Runs the real loader on the file; returns {label: row_count}. Raises on unparseable data.
    dry_parse: Callable[[Path], dict[str, int]]
    # Row counts that must be > 0 for the upload to be accepted.
    must_have_rows: tuple[str, ...] = ()


def _loaders():
    # Imported lazily: pandas + the pipeline package are heavy, and /health must not depend on them.
    from sales_pipeline import legacy_transform as lt

    return lt


def _quiet_logger():
    return _loaders().Logger(enabled=False)


def _parse_blocked(path: Path) -> dict[str, int]:
    return {"rows": len(_loaders().BlockedCustomersLoader(_quiet_logger()).load(path))}


def _parse_product_exclusions(path: Path) -> dict[str, Any]:
    from sales_pipeline.product_exclusions import SHEETS, ExclusionsFileInvalid, ProductExclusionsLoader

    try:
        ex = ProductExclusionsLoader().load(path)
    except ExclusionsFileInvalid as exc:  # a missing sheet / column: rejected, the current (last valid) file stays
        raise UploadRejected("ProductExclusions.xlsx does not have the structure the ETL expects.", problems=exc.problems) from exc
    counts: dict[str, Any] = {f"{s.name.lower()}_active": len(ex.rules(s.name)) for s in SHEETS}
    counts.update({f"{s.name.lower()}_ignored": ex.ignored.get(s.name, 0) for s in SHEETS})
    # A row with a missing / invalid id or an unknown Action, Company or Active value is skipped (the rest applies):
    # accepted, with each skipped row listed as a warning (sheet + Excel row).
    counts["rows_skipped"] = len(ex.skipped)
    label = lambda x: f"{x['sheet']} row {x['row']}{' (' + x['name'] + ')' if x.get('name') else ''}"  # noqa: E731
    counts["warnings"] = ([f"{label(x)}: {x['reason']} -- row skipped" for x in ex.skipped]
                          + [f"{label(x)}: {x['reason']}" for x in ex.warnings])  # duplicates applied once
    return counts


def _parse_offdays(path: Path) -> dict[str, int]:
    lt = _loaders()
    return {"rows": len(lt.OffDaysFactBuilder().build(path, lt.PipelineSettings().offdays_country))}


def _parse_targets(path: Path) -> dict[str, int]:
    return {"rows": len(_loaders().TargetsLoader(_quiet_logger()).load(path))}


def _parse_sales_team(path: Path) -> dict[str, int]:
    org = _loaders().SalesOrgRepository(_quiet_logger()).load(path)
    return {"active_salespersons": len(org.people_active), "teams": len(org.teams)}


def _parse_structure(path: Path) -> dict[str, int]:
    """Sales_Target_Structure.xlsx: with the one-file layout (Assignments + Targets, 2026-11-30) the file is first
    turned into what a run reads (core.sales_structure.materialize) -- every ERROR check refuses the upload -- and the
    generated targets are parsed too."""
    if not has_sheets(path, "Assignments", "Targets"):
        return _parse_sales_team(path)
    from core.sales_structure import StructureFileError, materialize

    try:
        made = materialize(path)
    except StructureFileError as exc:
        raise UploadRejected("Sales_Target_Structure.xlsx has errors (see the Checks sheet).", problems=exc.problems) from exc
    return {**_parse_sales_team(made.structure), **_parse_targets(made.targets)}


def _slots() -> dict[str, SlotSpec]:
    lt = _loaders()
    targets_optional = ("ChannelKey", "SalespersonKey")  # recomputed by the pipeline, absent from the live file
    specs = [
        SlotSpec(
            name="sales_targets.xlsx",
            feeds="Fact_Targets (and the channel/segment dimensions)",
            sheets=(
                SheetSpec(
                    label="first sheet",
                    required=tuple(c for c in lt.TargetsLoader.EXPECTED if c not in targets_optional),
                    optional=targets_optional,
                    strip_headers=True,
                ),
            ),
            dry_parse=_parse_targets,
            must_have_rows=("rows",),
        ),
        SlotSpec(
            name="SalesTeam.xlsx",
            feeds="Dim_Salesperson, Dim_SalesTeam and the team/channel fields of every sales fact",
            sheets=(
                SheetSpec(
                    label="salesperson sheet",
                    sheet_candidates=tuple(lt.PEOPLE_SHEET_CANDIDATES),
                    required=("Salesperson", "TeamKey", "Status", "DistributionChannel"),
                    aliases=lt.SalesOrgRepository.PEOPLE_ALIAS,
                ),
                SheetSpec(
                    label="sales team sheet",
                    sheet_candidates=tuple(lt.TEAMS_SHEET_CANDIDATES),
                    required=("TeamKey", "TeamName", "Segment", "City", "Company", "Status"),
                    aliases=lt.SalesOrgRepository.TEAM_ALIAS,
                ),
            ),
            dry_parse=_parse_sales_team,
            must_have_rows=("active_salespersons", "teams"),
        ),
        SlotSpec(
            # 2026-11-29: the merged org file (people, teams with their Team Leader / Manager / Director per period,
            # Odoo maps); when present the ETL reads it instead of SalesTeam.xlsx
            name="Sales_Target_Structure.xlsx",
            feeds="Dim_Salesperson, Dim_SalesTeam, the Odoo user/team maps and the sales hierarchy (replaces SalesTeam.xlsx)",
            sheets=(
                SheetSpec(
                    label="People sheet",
                    sheet_candidates=("People",),
                    required=("SalespersonKey", "Name", "TeamKey", "Status", "DistributionChannel", "ChannelKey"),
                ),
                SheetSpec(
                    label="Org sheet",
                    sheet_candidates=("Org",),
                    required=("TeamKey", "TeamName", "Company", "CompanyKey", "City", "Segment", "SegmentKey", "TeamStatus",
                              "TeamLeaderKey", "ManagerKey", "DirectorKey", "ValidFrom", "ValidTo"),
                ),
                SheetSpec(label="OdooUsers sheet", sheet_candidates=("OdooUsers",), required=("odoo_user_id", "SalespersonKey")),
                SheetSpec(label="OdooTeams sheet", sheet_candidates=("OdooTeams",), required=("odoo_team_id", "SalesTeamKey")),
            ),
            dry_parse=_parse_structure,
            must_have_rows=("active_salespersons", "teams"),
        ),
        SlotSpec(
            name="OffDays.xlsx",
            feeds="Fact_OffDays",
            sheets=(
                SheetSpec(
                    label="first sheet",
                    # Country is effectively required: the builder keeps only Country == "Libya" rows,
                    # so without it every off day would be dropped.
                    required=("Date", "OffDayType", "Country", "Company", "Branch"),
                    optional=("IsActive", "HolidayName", "Reason"),
                ),
            ),
            dry_parse=_parse_offdays,
            must_have_rows=("rows",),
        ),
        SlotSpec(
            name="BlockedCustomers.xlsx",
            feeds="Dim_Customer (blocked flags)",
            sheets=(
                SheetSpec(
                    label="first sheet",
                    required=tuple(lt.BlockedCustomersLoader.EXPECTED),
                    strip_headers=True,
                    # BlockedCustomersLoader.load's own rename map.
                    rename={
                        "Customer Name": "CustomerName",
                        "Customer": "CustomerName",
                        "Customer ID": "CustomerID",
                        "Customer Code": "CustomerID",
                        "Blocked Reason": "BlockedReason",
                    },
                ),
            ),
            dry_parse=_parse_blocked,
            # An empty blocked-customers list is legitimate (the pipeline itself creates an empty template).
        ),
        SlotSpec(
            name="ProductExclusions.xlsx",
            feeds="every Product page (customers, categories and products left out; optional)",
            sheets=tuple(
                SheetSpec(
                    label=f"{name} sheet",
                    sheet_candidates=(name,),
                    required=("Company", "OdooID", "Action", "Active"),
                    strip_headers=True,
                    # ProductExclusionsLoader's own rename (the hidden "Lists" sheet is never read).
                    rename={id_header: "OdooID", "Odoo ID": "OdooID"},
                )
                for name, id_header in (("Customers", "Odoo Partner ID"), ("Categories", "Odoo Category ID"), ("Products", "Odoo Product ID"))
            ),
            dry_parse=_parse_product_exclusions,
            # Empty sheets are legitimate: no extra exclusions.
        ),
    ]
    return {s.name: s for s in specs}


SLOT_NAMES: tuple[str, ...] = REQUIRED_INPUT_FILES + OPTIONAL_INPUT_FILES


# ---------------------------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------------------------


def input_dir() -> Path:
    path, _, _ = env_dir(("ETL_INPUT_DIR", "INPUT_DIR"), DEFAULT_INPUT_DIR)
    return path


def backup_dir() -> Path:
    raw = os.getenv("ETL_INPUT_BACKUP_DIR", "").strip()
    return resolve_dir(raw, "ETL_INPUT_BACKUP_DIR") if raw else DEFAULT_BACKUP_DIR.resolve()


def admin_slot(name: str) -> bool:
    """True when ``name`` is saved in ETL_INPUT_UPLOAD_DIR (writable even where the input folder is read-only)."""
    return admin_upload_dir() is not None and name in admin_input_files()


def _assert_upload_dir_separate(inputs: Path, backups: Path, uploads: Path) -> None:
    if uploads in (inputs, backups) or inputs in uploads.parents or backups in uploads.parents:
        raise UploadRejected(
            f"ETL_INPUT_UPLOAD_DIR ({uploads}) must be its own folder, not the input or backup folder or inside them.", status=500
        )


def _assert_backup_dir_separate(inputs: Path, backups: Path) -> None:
    if backups == inputs or inputs in backups.parents:
        raise UploadRejected(
            f"ETL_INPUT_BACKUP_DIR ({backups}) must not be the ETL input folder or inside it.", status=500
        )


# ---------------------------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------------------------


def _sheet_headers(path: Path, spec: SheetSpec) -> tuple[str, list[str]]:
    """(sheet name used, headers as the loader would see them after its own renames)."""
    import pandas as pd

    lt = _loaders()
    workbook = pd.ExcelFile(path)
    try:
        if spec.sheet_candidates is None:
            sheet = workbook.sheet_names[0]
        else:
            lower = {name.lower(): name for name in workbook.sheet_names}
            sheet = next((lower[c.lower()] for c in spec.sheet_candidates if c.lower() in lower), None)
            if sheet is None:
                raise UploadRejected(
                    f"No {spec.label} found. Expected a sheet named one of: {', '.join(spec.sheet_candidates)}. "
                    f"The file has: {', '.join(workbook.sheet_names)}."
                )
        frame = pd.read_excel(workbook, sheet_name=sheet, nrows=0)
    finally:
        workbook.close()
    if spec.strip_headers:
        frame.columns = [str(c).strip() for c in frame.columns]
    if spec.rename:
        frame = frame.rename(columns=spec.rename)
    if spec.aliases:
        frame = lt.DataFrameUtils.rename_by_alias(frame, spec.aliases)
    return sheet, [str(c) for c in frame.columns]


def validate_file(name: str, path: Path) -> dict[str, Any]:
    """Raises UploadRejected with every problem found; returns the dry-parse summary otherwise."""
    spec = _slots()[name]
    status, detail = _check_xlsx(path)
    if status != "ok":
        raise UploadRejected(f"{name}: {detail}")

    problems: list[str] = []
    sheets_used: dict[str, str] = {}
    for sheet_spec in spec.sheets:
        try:
            sheet, headers = _sheet_headers(path, sheet_spec)
        except UploadRejected as exc:
            problems.append(str(exc))
            continue
        sheets_used[sheet_spec.label] = sheet
        missing = [c for c in sheet_spec.required if c not in headers]
        if missing:
            problems.append(
                f"{sheet_spec.label} '{sheet}' is missing required column(s): {', '.join(missing)}. "
                f"Found: {', '.join(headers) or '(no header row)'}."
            )
    if problems:
        raise UploadRejected(f"{name} does not have the structure the ETL expects.", problems=problems)

    try:
        counts = spec.dry_parse(path)
    except UploadRejected:
        raise
    except Exception as exc:  # noqa: BLE001 - any loader failure means the next run would fail too
        raise UploadRejected(f"{name} could not be read by the ETL's own loader: {exc}") from exc
    warnings = counts.pop("warnings", []) if isinstance(counts.get("warnings"), list) else []
    empty = [label for label in spec.must_have_rows if counts.get(label, 0) <= 0]
    if empty:
        raise UploadRejected(
            f"{name} parsed to 0 {', '.join(empty)} -- replacing the current file with it would empty "
            f"{spec.feeds} on the next run."
        )
    return {"sheets": sheets_used, "counts": counts, "warnings": warnings}


# ---------------------------------------------------------------------------------------------
# Listing / replacing
# ---------------------------------------------------------------------------------------------


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(timespec="seconds")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _file_meta(path: Path) -> dict[str, Any] | None:
    if not path.is_file():
        return None
    stat = path.stat()
    return {"path": str(path), "size_bytes": stat.st_size, "modified": _iso(stat.st_mtime), "sha256": _sha256(path)}


def _recent_backups(backups: Path, name: str) -> list[dict[str, Any]]:
    if not backups.is_dir():
        return []
    stem, suffix = os.path.splitext(name)
    found = [p for p in backups.glob(f"{stem}.*{suffix}") if p.is_file()]
    found.sort(key=lambda p: p.name, reverse=True)
    return [
        {"name": p.name, "size_bytes": p.stat().st_size, "modified": _iso(p.stat().st_mtime)}
        for p in found[:BACKUP_LISTING_LIMIT]
    ]


def describe_slots() -> dict[str, Any]:
    inputs = input_dir()
    backups = backup_dir()
    slots = _slots()
    files = []
    folder_read_only = inputs.is_dir() and not os.access(inputs, os.W_OK)
    for name in SLOT_NAMES:
        spec = slots[name]
        path = effective_input_path(inputs, name)
        meta = _file_meta(path)
        uploaded = admin_slot(name)
        files.append({
            "name": name,
            "required": name in REQUIRED_INPUT_FILES,
            "feeds": spec.feeds,
            "exists": meta is not None,
            "size_bytes": meta["size_bytes"] if meta else None,
            "modified": meta["modified"] if meta else None,
            # of the copy runs read (admin upload or server file): the backend matches it to the last upload's audit row
            "sha256": meta["sha256"] if meta else None,
            # replaceable from the Control Center (False = the input folder is read-only: the upload only checks the file)
            "replaceable": uploaded or not folder_read_only,
            # "admin_upload" = the copy uploaded in the Control Center (ETL_INPUT_UPLOAD_DIR) is the one runs read
            "source": "admin_upload" if uploaded and path.parent != inputs and meta is not None else "input_folder",
            "sheets": [
                {
                    "label": s.label,
                    "sheet_names": list(s.sheet_candidates) if s.sheet_candidates else None,
                    "required": list(s.required),
                    "optional": list(s.optional),
                }
                for s in spec.sheets
            ],
            "recent_backups": _recent_backups(backups, name),
        })
    return {
        "input_dir": str(inputs),
        "backup_dir": str(backups),
        "max_bytes": MAX_UPLOAD_BYTES,
        # Production mounts the input folder read-only: files are updated directly in the folder on the
        # host, and an upload here only CHECKS a file (see replace_file).
        "read_only": folder_read_only,
        "upload_dir": str(admin_upload_dir()) if admin_upload_dir() is not None else None,
        "files": files,
    }


def replace_file(name: str, content: bytes, is_run_active: Callable[[], bool], check_only: bool = False) -> dict[str, Any]:
    """Validates ``content`` as ``name``, backs up the current file, and swaps the new one in.
    ``check_only`` ("Check file"): the same validation, then nothing is written."""
    if name not in SLOT_NAMES:
        raise UploadRejected(f"Unknown input file {name!r}. Expected one of: {', '.join(SLOT_NAMES)}.", status=404)
    if not content:
        raise UploadRejected("The uploaded file is empty.", status=400)
    if len(content) > MAX_UPLOAD_BYTES:
        raise UploadRejected(f"The file is larger than the {MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit.", status=413)

    inputs = input_dir()
    backups = backup_dir()
    _assert_backup_dir_separate(inputs, backups)
    if not inputs.is_dir():
        raise UploadRejected(f"The ETL input folder {inputs} does not exist or is not mounted.", status=500)

    new_sha = hashlib.sha256(content).hexdigest()
    # ignore_cleanup_errors + gc: SalesOrgRepository.load opens a pandas ExcelFile it never closes, and
    # on Windows that open handle keeps the scratch copy locked until the object is collected.
    with tempfile.TemporaryDirectory(prefix="etl_upload_", ignore_cleanup_errors=True) as scratch:
        # Validated under the real filename in a scratch folder, never in the input folder itself.
        candidate = Path(scratch) / name
        candidate.write_bytes(content)
        try:
            summary = validate_file(name, candidate)
        finally:
            gc.collect()

    # Files an admin may replace (ETL_INPUT_ADMIN_FILES, default every input file) are saved in the writable
    # ETL_INPUT_UPLOAD_DIR, which every run reads before the input folder (config.input_check.effective_input_path).
    uploads = admin_upload_dir() if admin_slot(name) else None
    if uploads is not None:
        _assert_upload_dir_separate(inputs, backups, uploads)

    # "Check file", or a read-only input folder with no admin upload folder for this file (the ETL never writes an
    # input file): the file has been validated above, so a bad file is still rejected with its reason. A good one is
    # reported as checked -- not an error -- and nothing is written.
    read_only = uploads is None and not os.access(inputs, os.W_OK)
    if check_only or read_only:
        current = _file_meta(effective_input_path(inputs, name))
        return {
            "name": name,
            "replaced": False,
            "read_only": read_only,
            "check_only": check_only,
            "message": (
                f"{name} is valid. Nothing was saved." if check_only else
                f"{name} is valid. The input folder is read-only on this server, so the file was checked but not "
                "replaced: update it directly in the input folder on the server. The next ETL run reads it."
            ),
            "input_dir": str(inputs),
            "previous": current,
            "current": current,
            "backup": None,
            "validation": summary,
        }

    target_dir = uploads if uploads is not None else inputs
    target = target_dir / name
    with _replace_lock:
        # Re-checked under the lock, right before touching the folder: a run reads these files in
        # its first step, so never swap mid-run.
        if is_run_active():
            raise UploadRejected("An ETL run is in progress. Upload again once it has finished.", status=409)
        # the file runs read now (an earlier upload, or the input folder's copy): compared and backed up
        current_path = effective_input_path(inputs, name)
        previous = _file_meta(current_path)
        if previous and previous["sha256"] == new_sha:
            raise UploadRejected(f"This file is identical to the current {name}; nothing was replaced.", status=409)

        backup = None
        if previous:
            backups.mkdir(parents=True, exist_ok=True)
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            stem, suffix = os.path.splitext(name)
            backup_path = backups / f"{stem}.{stamp}{suffix}"
            counter = 1
            while backup_path.exists():
                backup_path = backups / f"{stem}.{stamp}-{counter}{suffix}"
                counter += 1
            shutil.copy2(current_path, backup_path)
            backup = {"path": str(backup_path), "size_bytes": backup_path.stat().st_size}

        # Written next to the target (same filesystem, so os.replace is an atomic rename) under a
        # name the pipeline never reads, then swapped in.
        staging = target_dir / f".{name}.uploading"
        try:
            target_dir.mkdir(parents=True, exist_ok=True)
            with staging.open("wb") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(staging, target)
        except OSError as exc:  # PermissionError, or EROFS on a read-only mount
            raise UploadRejected(
                f"Could not replace {name}: the file is locked or the folder is read-only ({exc}). "
                "Close it if it is open in Excel and check the input folder is mounted read-write.",
                status=409,
            ) from exc
        finally:
            staging.unlink(missing_ok=True)

    current = _file_meta(target)
    return {
        "name": name,
        "replaced": True,
        "read_only": False,
        "input_dir": str(inputs),
        "saved_to": str(target),
        "previous": previous,
        "current": current,
        "backup": backup,
        "validation": summary,
    }
