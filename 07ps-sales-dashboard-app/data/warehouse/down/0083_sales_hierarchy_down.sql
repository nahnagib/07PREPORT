-- Reverses 0083_sales_hierarchy.sql: drops the hierarchy tables and the two LeftMonth columns. Roll the ETL back first.

SET NAMES utf8mb4;

DROP TABLE IF EXISTS fact_salesperson_team_month;
DROP TABLE IF EXISTS fact_sales_scope_targets;
DROP TABLE IF EXISTS fact_org_month;
DROP TABLE IF EXISTS dim_sales_team_period;
DROP TABLE IF EXISTS raw_excel_org;

SET @s = (SELECT IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dim_salesperson' AND COLUMN_NAME = 'left_month'),
  'ALTER TABLE dim_salesperson DROP COLUMN left_month', 'DO 0'));
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @s = (SELECT IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'raw_excel_salesperson' AND COLUMN_NAME = 'LeftMonth'),
  'ALTER TABLE raw_excel_salesperson DROP COLUMN LeftMonth', 'DO 0'));
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
