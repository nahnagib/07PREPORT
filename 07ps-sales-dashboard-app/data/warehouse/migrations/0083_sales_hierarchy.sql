-- 0083: team-based sales hierarchy (2026-11-29) -- Salesperson -> Team Leader -> Manager -> Director, from
-- Sales_Target_Structure.xlsx (sheet Org: one row per team per validity period) and the Salesperson rows of
-- sales_targets.xlsx. Built by core_dims (task build_org_hierarchy); docs/sales-targets-hierarchy-model.md.
--
--   raw_excel_salesperson      + LeftMonth: People.LeftMonth (YYYY-MM, the last month a Left person worked)
--   raw_excel_org              every Org row of the structure file (empty when the run reads SalesTeam.xlsx)
--   dim_salesperson            + left_month: a Left person keeps their team and channel (history), and is not a
--                                current person after left_month
--   dim_sales_team_period      SCD2: one row per team per validity period with its Team Leader / Manager / Director
--                                and the roll-up (ReportsTo = Team Leader, else Manager, else Director)
--   fact_org_month             YearMonth x SalesTeamKey -> the roles valid that month (point in time)
--   fact_sales_scope_targets   YearMonth x PersonKey x RoleLevel x SalesTeamKey: the Salesperson targets of every team the
--                                person owns that month at that level, and the person's own quota inside them.
--                                RoleLevel 'Any' = each team once whatever the number of roles (no double count).
--                                Scope = Target_Revenue; OwnQuota = Own_Target_Revenue; Team excl. own = the difference.
--   fact_salesperson_team_month YearMonth x SalespersonKey -> the team of the seller's Salesperson target rows that month
--                                (the team their actuals roll up to; no row = the document's own team)
--
-- Additive and idempotent: the ALTERs check information_schema first.
-- Reverse: data/warehouse/down/0083_sales_hierarchy_down.sql.
SET NAMES utf8mb4;

SET @s = (SELECT IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'raw_excel_salesperson' AND COLUMN_NAME = 'LeftMonth'),
  'DO 0',
  'ALTER TABLE raw_excel_salesperson ADD COLUMN LeftMonth VARCHAR(7) NULL AFTER ChannelKey'));
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @s = (SELECT IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dim_salesperson' AND COLUMN_NAME = 'left_month'),
  'DO 0',
  'ALTER TABLE dim_salesperson ADD COLUMN left_month VARCHAR(7) NULL COMMENT ''YYYY-MM, Status Left only: the last month worked'' AFTER status'));
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

CREATE TABLE IF NOT EXISTS raw_excel_org (
    TeamKey VARCHAR(64) NOT NULL,
    ValidFrom VARCHAR(7) NOT NULL,
    ValidTo VARCHAR(7) NOT NULL,
    TeamName VARCHAR(255) NULL,
    Company VARCHAR(64) NULL,
    CompanyKey BIGINT NULL,
    City VARCHAR(128) NULL,
    Territory VARCHAR(128) NULL,
    Segment VARCHAR(64) NULL,
    SegmentKey INT NULL,
    TeamStatus VARCHAR(32) NULL,
    TeamLeaderKey INT NULL,
    ManagerKey INT NULL,
    DirectorKey INT NULL,
    _excel_row INT NOT NULL, _file_sha256 CHAR(64) NOT NULL, _extracted_at DATETIME NOT NULL, _run_id CHAR(36) NOT NULL,
    PRIMARY KEY (TeamKey, ValidFrom)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS dim_sales_team_period (
    SalesTeamKey VARCHAR(64) NOT NULL,
    ValidFrom VARCHAR(7) NOT NULL COMMENT 'YYYY-MM, included',
    ValidTo VARCHAR(7) NOT NULL COMMENT 'YYYY-MM, included; 9999-12 = still valid',
    TeamLeaderKey INT NULL,
    ManagerKey INT NULL,
    DirectorKey INT NULL,
    ReportsToKey INT NULL COMMENT 'Team Leader, else Manager, else Director',
    ReportsToLevel VARCHAR(16) NULL COMMENT 'Team Leader / Manager / Director',
    updated_at_utc DATETIME NOT NULL,
    PRIMARY KEY (SalesTeamKey, ValidFrom)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fact_org_month (
    YearMonth CHAR(7) NOT NULL,
    SalesTeamKey VARCHAR(64) NOT NULL,
    TeamLeaderKey INT NULL,
    ManagerKey INT NULL,
    DirectorKey INT NULL,
    ReportsToKey INT NULL,
    ReportsToLevel VARCHAR(16) NULL,
    updated_at_utc DATETIME NOT NULL,
    PRIMARY KEY (YearMonth, SalesTeamKey),
    KEY ix_fact_org_month_director (DirectorKey, YearMonth),
    KEY ix_fact_org_month_manager (ManagerKey, YearMonth),
    KEY ix_fact_org_month_leader (TeamLeaderKey, YearMonth)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fact_sales_scope_targets (
    YearMonth CHAR(7) NOT NULL,
    PersonKey INT NOT NULL COMMENT 'SalespersonKey of the role holder',
    RoleLevel VARCHAR(16) NOT NULL COMMENT 'Team Leader / Manager / Director / Any (each team once)',
    SalesTeamKey VARCHAR(64) NOT NULL,
    CompanyKey BIGINT NOT NULL,
    SegmentKey INT NOT NULL,
    is_direct TINYINT(1) NOT NULL COMMENT '1 = the team reports straight to this person (no lower role in between)',
    Target_Revenue DECIMAL(20,2) NOT NULL COMMENT 'scope: the team''s Salesperson targets',
    Target_Volume DECIMAL(20,4) NOT NULL,
    Own_Target_Revenue DECIMAL(20,2) NOT NULL COMMENT 'the person''s own Salesperson rows in this team (part of the scope)',
    Own_Target_Volume DECIMAL(20,4) NOT NULL,
    updated_at_utc DATETIME NOT NULL,
    PRIMARY KEY (YearMonth, PersonKey, RoleLevel, SalesTeamKey),
    KEY ix_fact_sales_scope_targets_person (PersonKey, RoleLevel, YearMonth)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fact_salesperson_team_month (
    YearMonth CHAR(7) NOT NULL,
    SalespersonKey INT NOT NULL,
    SalesTeamKey VARCHAR(64) NOT NULL COMMENT 'the team of the seller''s Salesperson targets that month (largest target when several)',
    updated_at_utc DATETIME NOT NULL,
    PRIMARY KEY (YearMonth, SalespersonKey),
    KEY ix_fact_salesperson_team_month_team (SalesTeamKey, YearMonth)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
