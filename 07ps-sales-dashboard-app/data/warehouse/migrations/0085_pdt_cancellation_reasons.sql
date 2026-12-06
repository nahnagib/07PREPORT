-- 0085: Product Development Plan tracker -- "Canceled" -> "Cancelled", predefined cancellation reasons
-- (2026-12-06, PROMPT_people_and_pdp_enhancements_2026-12-06.md Part B).
--
--   pdt_dropdown_value  status CANCELED is renamed in place: code CANCELLED, label "Cancelled" (same value_id, so every
--                       product override and status update keeps it). New list 'cancel_reason' (Admin > Product Development
--                       Settings > Cancellation reasons), seeded below; "Other" is built in (it cannot be deleted or
--                       deactivated: unknown / missing reasons go there).
--   pdt_product         + cancel_reason_id (the reason picked when the product was cancelled; required from now on) and
--                       + cancel_note (optional details). Existing cancelled products: the free-text reason of their
--                       manual status (status_override_reason) is matched to a list item when it clearly names one,
--                       otherwise the reason is "Other" and the old text moves to cancel_note. status_override_reason
--                       itself is kept unchanged.
--
-- Idempotent: every ALTER checks information_schema first; INSERT IGNORE / guarded UPDATEs. Nothing is dropped.
-- Reverse: data/warehouse/down/0085_pdt_cancellation_reasons_down.sql.

SET NAMES utf8mb4;

-- ---------------------------------------------------------------------------------------------------------------------
-- Canceled -> Cancelled
-- ---------------------------------------------------------------------------------------------------------------------
SELECT COUNT(*) AS products_cancelled_renamed
  FROM pdt_product p JOIN pdt_dropdown_value s ON s.value_id = p.status_override_id
 WHERE s.list_key = 'status' AND s.code = 'CANCELED' AND p.deleted_at IS NULL;

UPDATE pdt_dropdown_value SET code = 'CANCELLED', label = 'Cancelled'
 WHERE list_key = 'status' AND code = 'CANCELED'
   AND NOT EXISTS (SELECT 1 FROM (SELECT value_id FROM pdt_dropdown_value WHERE list_key = 'status' AND code = 'CANCELLED') x);
-- a database where 0084 never ran the insert: the built-in status itself
INSERT IGNORE INTO pdt_dropdown_value (list_key, code, label, color, sort_order, is_builtin, counts_need_attention)
  VALUES ('status', 'CANCELLED', 'Cancelled', '#8a94a6', 4, 1, 0);

-- ---------------------------------------------------------------------------------------------------------------------
-- Cancellation reasons list
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE pdt_dropdown_value
  MODIFY list_key ENUM('stage', 'health', 'status', 'priority', 'category', 'family', 'project_type', 'brand', 'cancel_reason') NOT NULL;

INSERT IGNORE INTO pdt_dropdown_value (list_key, code, label, color, sort_order, is_builtin) VALUES
  ('cancel_reason', 'SALES_DECISION', 'Sales decision / no market demand', '#8a94a6', 1, 0),
  ('cancel_reason', 'COST', 'Cost too high / not profitable', '#8a94a6', 2, 0),
  ('cancel_reason', 'TECHNICAL', 'Technical failure in testing', '#8a94a6', 3, 0),
  ('cancel_reason', 'RAW_MATERIAL', 'Raw material not available', '#8a94a6', 4, 0),
  ('cancel_reason', 'REPLACED', 'Replaced by another product', '#8a94a6', 5, 0),
  ('cancel_reason', 'REGULATORY', 'Regulatory / certification issue', '#8a94a6', 6, 0),
  ('cancel_reason', 'STRATEGY', 'Strategy change', '#8a94a6', 7, 0),
  ('cancel_reason', 'OTHER', 'Other', '#8a94a6', 99, 1);

-- ---------------------------------------------------------------------------------------------------------------------
-- Products
-- ---------------------------------------------------------------------------------------------------------------------
SET @stmt = (SELECT IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pdt_product' AND COLUMN_NAME = 'cancel_reason_id'),
  'DO 0',
  'ALTER TABLE pdt_product
     ADD COLUMN cancel_reason_id INT NULL AFTER status_override_reason,
     ADD COLUMN cancel_note VARCHAR(500) NULL AFTER cancel_reason_id,
     ADD CONSTRAINT fk_pdt_product_cancel_reason FOREIGN KEY (cancel_reason_id) REFERENCES pdt_dropdown_value(value_id)'));
PREPARE st FROM @stmt; EXECUTE st; DEALLOCATE PREPARE st;

-- Existing cancelled products (reason not set yet): match the free-text reason to a list item when it names one -- the
-- whole label, or its first part ("Strategy change", "Cost too high", "Regulatory", ...), case-insensitive.
UPDATE pdt_product p
  JOIN pdt_dropdown_value s ON s.value_id = p.status_override_id AND s.list_key = 'status' AND s.code = 'CANCELLED'
  JOIN pdt_dropdown_value r ON r.list_key = 'cancel_reason' AND r.code <> 'OTHER'
   AND (LOWER(TRIM(p.status_override_reason)) = LOWER(r.label)
        OR LOWER(TRIM(p.status_override_reason)) = LOWER(TRIM(SUBSTRING_INDEX(r.label, '/', 1))))
   SET p.cancel_reason_id = r.value_id
 WHERE p.cancel_reason_id IS NULL AND TRIM(COALESCE(p.status_override_reason, '')) <> '';

-- Everything else cancelled: "Other", the old text kept as the note.
UPDATE pdt_product p
  JOIN pdt_dropdown_value s ON s.value_id = p.status_override_id AND s.list_key = 'status' AND s.code = 'CANCELLED'
  JOIN pdt_dropdown_value o ON o.list_key = 'cancel_reason' AND o.code = 'OTHER'
   SET p.cancel_reason_id = o.value_id,
       p.cancel_note = NULLIF(LEFT(TRIM(COALESCE(p.status_override_reason, '')), 500), '')
 WHERE p.cancel_reason_id IS NULL;

-- What moved (read it in the migration log).
SELECT CASE WHEN r.code = 'OTHER' THEN 'Other' ELSE 'matched to a list item' END AS reason, COUNT(*) AS products,
       SUM(p.cancel_note IS NOT NULL) AS with_note
  FROM pdt_product p JOIN pdt_dropdown_value r ON r.value_id = p.cancel_reason_id
 WHERE p.deleted_at IS NULL
 GROUP BY CASE WHEN r.code = 'OTHER' THEN 'Other' ELSE 'matched to a list item' END;
