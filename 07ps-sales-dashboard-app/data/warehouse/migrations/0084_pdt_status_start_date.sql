-- 0084: Product Development Plan tracker -- Status (was Health), Start Date, manual status override, admin lists
-- (2026-12-01, "Development - FIX"; docs/product-development-standalone.md section 9).
--
--   pdt_dropdown_value  list 'health' becomes 'status' (same rows, same value_ids: every product / status update keeps its
--                       value): On Track, At Risk, Blocked + new Canceled. + is_builtin (the four statuses and the six
--                       stages cannot be deleted), counts_need_attention (status: counts in "Need attention"; At Risk +
--                       Blocked), is_launch_stage (stage: the Launched stage, the last one). "Launch ready" is renamed
--                       "Pre launch activities". New list 'brand' seeded from the brands in use.
--   pdt_product         + start_date (empty for existing products: never guessed), + status_override_id / _by / _by_name /
--                       _at / _reason (a manual status, separate from the automatic one, so it can be cleared).
--                       health_id stays as the last Health recorded before 0084 (no longer read).
--                       Health = Blocked becomes a manual Blocked (Blocked has no automatic rule).
--   pdt_status_update   unchanged (health_id = the status recorded with the update).
--
-- Idempotent: every ALTER checks information_schema first; INSERT IGNORE / guarded UPDATEs.
-- Reverse: data/warehouse/down/0084_pdt_status_start_date_down.sql.

SET NAMES utf8mb4;

-- ---------------------------------------------------------------------------------------------------------------------
-- Lists
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE pdt_dropdown_value
  MODIFY list_key ENUM('stage', 'health', 'status', 'priority', 'category', 'family', 'project_type', 'brand') NOT NULL;

SET @stmt = (SELECT IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pdt_dropdown_value' AND COLUMN_NAME = 'is_builtin'),
  'DO 0',
  'ALTER TABLE pdt_dropdown_value
     ADD COLUMN is_builtin TINYINT(1) NOT NULL DEFAULT 0 AFTER is_active,
     ADD COLUMN is_launch_stage TINYINT(1) NOT NULL DEFAULT 0 AFTER is_builtin,
     ADD COLUMN counts_need_attention TINYINT(1) NOT NULL DEFAULT 0 AFTER is_launch_stage'));
PREPARE st FROM @stmt; EXECUTE st; DEALLOCATE PREPARE st;

-- Health -> Status (the rows move, so every value_id reference keeps working)
UPDATE pdt_dropdown_value SET list_key = 'status' WHERE list_key = 'health';
UPDATE pdt_dropdown_value SET label = 'On Track', is_builtin = 1, counts_need_attention = 0 WHERE list_key = 'status' AND code = 'ON_TRACK';
UPDATE pdt_dropdown_value SET label = 'At Risk', is_builtin = 1, counts_need_attention = 1 WHERE list_key = 'status' AND code = 'AT_RISK';
UPDATE pdt_dropdown_value SET label = 'Blocked', is_builtin = 1, counts_need_attention = 1 WHERE list_key = 'status' AND code = 'BLOCKED';
INSERT IGNORE INTO pdt_dropdown_value (list_key, code, label, color, sort_order, is_builtin, counts_need_attention)
  VALUES ('status', 'CANCELED', 'Canceled', '#8a94a6', 4, 1, 0);

-- Stages: built in, the Launched stage flagged, Launch ready renamed
UPDATE pdt_dropdown_value SET is_builtin = 1 WHERE list_key = 'stage' AND code IN ('IDEA', 'RESEARCH', 'DEVELOPMENT', 'TESTING', 'LAUNCH_READY', 'LAUNCHED');
UPDATE pdt_dropdown_value SET label = 'Pre launch activities' WHERE list_key = 'stage' AND code = 'LAUNCH_READY' AND label = 'Launch ready';
UPDATE pdt_dropdown_value SET is_launch_stage = 1 WHERE list_key = 'stage' AND code = 'LAUNCHED'
  AND NOT EXISTS (SELECT 1 FROM (SELECT value_id FROM pdt_dropdown_value WHERE list_key = 'stage' AND is_launch_stage = 1) x);

-- Brands: the ones in use ("Unassigned" is the blank value, not a brand)
INSERT IGNORE INTO pdt_dropdown_value (list_key, code, label, color, sort_order)
  SELECT 'brand', NULL, b.brand, '#8a94a6', ROW_NUMBER() OVER (ORDER BY b.brand)
    FROM (SELECT DISTINCT TRIM(brand) AS brand FROM pdt_product WHERE deleted_at IS NULL AND TRIM(brand) <> '' AND brand <> 'Unassigned') b;

-- ---------------------------------------------------------------------------------------------------------------------
-- Products
-- ---------------------------------------------------------------------------------------------------------------------
SET @stmt = (SELECT IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pdt_product' AND COLUMN_NAME = 'start_date'),
  'DO 0',
  'ALTER TABLE pdt_product
     ADD COLUMN start_date DATE NULL AFTER readiness_pct,
     ADD COLUMN status_override_id INT NULL AFTER health_id,
     ADD COLUMN status_override_by INT NULL AFTER status_override_id,
     ADD COLUMN status_override_by_name VARCHAR(150) NULL AFTER status_override_by,
     ADD COLUMN status_override_at DATETIME NULL AFTER status_override_by_name,
     ADD COLUMN status_override_reason VARCHAR(500) NULL AFTER status_override_at,
     ADD CONSTRAINT fk_pdt_product_status_override FOREIGN KEY (status_override_id) REFERENCES pdt_dropdown_value(value_id),
     ADD CONSTRAINT fk_pdt_product_override_by FOREIGN KEY (status_override_by) REFERENCES app_user(user_id) ON DELETE SET NULL'));
PREPARE st FROM @stmt; EXECUTE st; DEALLOCATE PREPARE st;

-- Health = Blocked -> a manual Blocked (no automatic rule gives Blocked). On track / At risk now come from the rule.
UPDATE pdt_product p
  JOIN pdt_dropdown_value h ON h.value_id = p.health_id AND h.code = 'BLOCKED'
   SET p.status_override_id = h.value_id, p.status_override_at = UTC_TIMESTAMP(),
       p.status_override_by_name = 'Migration 0084', p.status_override_reason = 'Health was Blocked before Status (0084)'
 WHERE p.status_override_id IS NULL;

-- What moved (read it in the migration log): products per old Health value, and the manual Blocked rows.
SELECT COALESCE(h.label, '(not set)') AS status_now, COUNT(*) AS products,
       SUM(p.status_override_id IS NOT NULL) AS manual_override
  FROM pdt_product p LEFT JOIN pdt_dropdown_value h ON h.value_id = p.health_id
 WHERE p.deleted_at IS NULL
 GROUP BY h.label;
