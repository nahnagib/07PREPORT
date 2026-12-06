-- Reverse of 0085_pdt_cancellation_reasons.sql: drops the cancellation reasons (product columns + list) and renames
-- Cancelled back to Canceled. The reasons picked since 0085 are lost (export the products first if they matter).

SET NAMES utf8mb4;

SET @stmt = (SELECT IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pdt_product' AND COLUMN_NAME = 'cancel_reason_id'),
  'ALTER TABLE pdt_product DROP FOREIGN KEY fk_pdt_product_cancel_reason, DROP COLUMN cancel_note, DROP COLUMN cancel_reason_id',
  'DO 0'));
PREPARE st FROM @stmt; EXECUTE st; DEALLOCATE PREPARE st;

DELETE FROM pdt_dropdown_value WHERE list_key = 'cancel_reason';
ALTER TABLE pdt_dropdown_value
  MODIFY list_key ENUM('stage', 'health', 'status', 'priority', 'category', 'family', 'project_type', 'brand') NOT NULL;

UPDATE pdt_dropdown_value SET code = 'CANCELED', label = 'Canceled' WHERE list_key = 'status' AND code = 'CANCELLED';
