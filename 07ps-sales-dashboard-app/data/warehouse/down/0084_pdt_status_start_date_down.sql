-- Reverses 0084_pdt_status_start_date.sql. Roll the backend back first. Start dates, manual statuses, added stages /
-- statuses / brands are lost (Canceled products keep their stage; their status goes back to their old Health).

SET NAMES utf8mb4;

SET @stmt = (SELECT IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pdt_product' AND COLUMN_NAME = 'start_date'),
  'ALTER TABLE pdt_product
     DROP FOREIGN KEY fk_pdt_product_status_override, DROP FOREIGN KEY fk_pdt_product_override_by,
     DROP COLUMN start_date, DROP COLUMN status_override_id, DROP COLUMN status_override_by, DROP COLUMN status_override_by_name,
     DROP COLUMN status_override_at, DROP COLUMN status_override_reason', 'DO 0'));
PREPARE st FROM @stmt; EXECUTE st; DEALLOCATE PREPARE st;

-- statuses / stages / brands added after 0084 (none is referenced once the override columns are gone, except stages)
DELETE FROM pdt_dropdown_value WHERE list_key = 'brand';
DELETE d FROM pdt_dropdown_value d WHERE d.list_key = 'status' AND d.code NOT IN ('ON_TRACK', 'AT_RISK', 'BLOCKED')
  AND NOT EXISTS (SELECT 1 FROM pdt_status_update u WHERE u.health_id = d.value_id)
  AND NOT EXISTS (SELECT 1 FROM pdt_product p WHERE p.health_id = d.value_id);
UPDATE pdt_dropdown_value SET list_key = 'health' WHERE list_key = 'status';
UPDATE pdt_dropdown_value SET label = 'On track' WHERE list_key = 'health' AND code = 'ON_TRACK';
UPDATE pdt_dropdown_value SET label = 'At risk' WHERE list_key = 'health' AND code = 'AT_RISK';
UPDATE pdt_dropdown_value SET label = 'Launch ready' WHERE list_key = 'stage' AND code = 'LAUNCH_READY' AND label = 'Pre launch activities';

SET @stmt = (SELECT IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pdt_dropdown_value' AND COLUMN_NAME = 'is_builtin'),
  'ALTER TABLE pdt_dropdown_value DROP COLUMN is_builtin, DROP COLUMN is_launch_stage, DROP COLUMN counts_need_attention', 'DO 0'));
PREPARE st FROM @stmt; EXECUTE st; DEALLOCATE PREPARE st;

ALTER TABLE pdt_dropdown_value
  MODIFY list_key ENUM('stage', 'health', 'priority', 'category', 'family', 'project_type') NOT NULL;
