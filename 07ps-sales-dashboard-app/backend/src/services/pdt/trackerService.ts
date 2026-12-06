import type { PoolConnection } from 'mysql2/promise';
import { pool } from '../../db/pool';
import { writeAuditLog } from '../auditLogService';
import { exec, inTransaction, isoDate, isoDateTime, one, rows, type Db } from '../pdp/db';
import { PdpError, notFound } from '../pdp/errors';
import {
  BLOCKER_KINDS,
  BLOCKER_STATUSES,
  CANCELLED,
  DEFAULT_SETTINGS,
  FLAG_LABEL,
  HEALTHS,
  NOT_SET,
  PRIORITIES,
  SETTING_KEYS,
  SETTING_RANGES,
  UNASSIGNED_BRAND,
  applyFilters,
  buildFollowup,
  cancelledByReason,
  businessToday,
  computeKpis,
  familyStageMatrix,
  kpiSets,
  autoStatus,
  effectiveStatus,
  isActive,
  launchHeatmap,
  stageIndexOf,
  DEFAULT_NEED_ATTENTION,
  DEFAULT_STAGE_CONFIG,
  type StageConfig,
  isStale,
  isValidIsoDate,
  nextCode,
  openBlockers,
  productFlag,
  productProblems,
  stageSummary,
  withDaysInStage,
  type Blocker,
  type BlockerKind,
  type BlockerStatus,
  type Filters,
  type FlagCode,
  type HealthCode,
  type OpenNextStep,
  type PriorityCode,
  type Product,
  type Settings,
  type StageChange,
  type StageCode,
} from './rules';

/**
 * Product Development Plan tracker (pdt_* tables, migrations 0080 + 0081; rules in ./rules.ts; Excel import in
 * ./importService.ts; docs/product-development-standalone.md). Reads load every live product once and filter in memory
 * (the register is small); writes run in one transaction and end with an audit_log row. Errors are PdpError
 * `{ code, field }` like the gate module.
 */

export const ENTITY = { product: 'pdt_product', update: 'pdt_status_update', blocker: 'pdt_blocker', dropdown: 'pdt_dropdown', settings: 'pdt_setting', import: 'pdt_import' } as const;

type Body = Record<string, unknown>;
export const fail = (code: string, message: string, field?: string): PdpError => new PdpError(code, message, field);

// ---------------------------------------------------------------------------------------------------------------------
// Settings and drop-downs
// ---------------------------------------------------------------------------------------------------------------------

export async function getSettings(db: Db = pool): Promise<Settings> {
  const r = await rows<{ setting_key: string; setting_value: number }>(db, 'SELECT setting_key, setting_value FROM pdt_setting');
  const byKey = new Map(r.map((x) => [x.setting_key, Number(x.setting_value)]));
  const out = { ...DEFAULT_SETTINGS };
  for (const k of Object.keys(SETTING_KEYS) as (keyof Settings)[]) {
    const v = byKey.get(SETTING_KEYS[k]);
    if (v !== undefined && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

export async function updateSettings(input: Body, uid: number): Promise<Settings> {
  const before = await getSettings();
  const changes: [string, number][] = [];
  for (const k of Object.keys(SETTING_KEYS) as (keyof Settings)[]) {
    if (input[k] === undefined) continue;
    const v = Number(input[k]);
    const [min, max] = SETTING_RANGES[k];
    if (!Number.isInteger(v) || v < min || v > max) throw fail('settings.range', `Enter a whole number from ${min} to ${max}.`, k);
    changes.push([SETTING_KEYS[k], v]);
  }
  for (const [key, v] of changes) {
    await exec(pool, 'INSERT INTO pdt_setting (setting_key, setting_value, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)', [key, v, uid]);
  }
  const after = await getSettings();
  await writeAuditLog({ entityType: ENTITY.settings, entityId: 'settings', action: 'UPDATE', changedBy: uid, before, after });
  return after;
}

export type ListKey = 'stage' | 'status' | 'priority' | 'category' | 'family' | 'project_type' | 'brand' | 'cancel_reason';
/** Lists admins add to (2026-12-01, Admin > Product Development Settings): stages, statuses, families, brands and
 * (2026-12-06) cancellation reasons. */
export const EDITABLE_LISTS: readonly ListKey[] = ['stage', 'status', 'family', 'brand', 'cancel_reason'];
/** The built-in cancellation reason (0085): unknown / missing reasons go there; it cannot be deleted or deactivated. */
export const OTHER_CANCEL_REASON = 'OTHER';

export interface DropdownValue {
  value_id: number;
  list_key: ListKey;
  code: string | null;
  label: string;
  description: string | null;
  color: string;
  sort_order: number;
  is_active: number;
  is_builtin: number;
  /** stage: the Launched stage (the last one). */
  is_launch_stage: number;
  /** status: counts in "Need attention". */
  counts_need_attention: number;
  usage_count?: number;
}

export async function listDropdowns(db: Db = pool, withUsage = false): Promise<DropdownValue[]> {
  const usage = withUsage
    ? `, CASE WHEN d.list_key = 'brand' THEN (SELECT COUNT(*) FROM pdt_product p WHERE p.deleted_at IS NULL AND p.brand = d.label)
         ELSE (SELECT COUNT(*) FROM pdt_product p WHERE p.deleted_at IS NULL AND d.value_id IN (p.family_id, p.priority_id, p.stage_id, p.status_override_id, p.cancel_reason_id)) END AS usage_count`
    : '';
  // Project type (0081) is no longer shown or edited (2026-12-01): its column stays for old files, ignored.
  return rows<DropdownValue>(
    db,
    `SELECT d.value_id, d.list_key, d.code, d.label, d.description, d.color, d.sort_order, d.is_active, d.is_builtin, d.is_launch_stage,
            d.counts_need_attention${usage}
       FROM pdt_dropdown_value d
      WHERE d.list_key NOT IN ('category', 'project_type', 'health')
      ORDER BY FIELD(d.list_key, 'stage', 'status', 'priority', 'family', 'brand', 'cancel_reason'), d.sort_order, d.label`,
  );
}

/** The live stage list (active stages in order; the Launched stage is the is_launch_stage one, else the last). */
export async function loadStageConfig(db: Db = pool): Promise<StageConfig & { labels: Record<string, string> }> {
  const r = await rows<{ code: string; label: string; is_launch_stage: number }>(
    db, "SELECT code, label, is_launch_stage FROM pdt_dropdown_value WHERE list_key = 'stage' AND is_active = 1 ORDER BY is_launch_stage, sort_order, label",
  );
  if (!r.length) return { ...DEFAULT_STAGE_CONFIG, labels: {} };
  return { codes: r.map((x) => x.code), launch: (r.find((x) => x.is_launch_stage) ?? r[r.length - 1]).code, labels: Object.fromEntries(r.map((x) => [x.code, x.label])) };
}

/** Status codes that count in "Need attention". */
async function needAttentionCodes(db: Db = pool): Promise<string[]> {
  const r = await rows<{ code: string }>(db, "SELECT code FROM pdt_dropdown_value WHERE list_key = 'status' AND counts_need_attention = 1 AND is_active = 1");
  return r.length ? r.map((x) => x.code) : [...DEFAULT_NEED_ATTENTION];
}

function colorOf(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(v)) throw fail('dropdown.color', 'Pick a colour like #8a6fdf.', 'color');
  return v;
}

function labelOf(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw fail('dropdown.labelRequired', 'Enter a label.', 'label');
  if (s.length > 100) throw fail('dropdown.labelTooLong', 'The label can be at most 100 characters.', 'label');
  return s;
}

async function assertLabelFree(db: Db, listKey: string, label: string, exceptId?: number): Promise<void> {
  const dup = await one<{ value_id: number }>(db, 'SELECT value_id FROM pdt_dropdown_value WHERE list_key = ? AND label = ? AND value_id <> ?', [listKey, label, exceptId ?? 0]);
  if (dup) throw fail('dropdown.duplicate', 'This list already has that label.', 'label');
}

/** A code for an added stage / status: its label in capitals ("Regulatory review" -> REGULATORY_REVIEW), unique. */
async function newCode(db: Db, listKey: string, label: string): Promise<string> {
  const base = label.toUpperCase().normalize('NFKD').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'VALUE';
  for (let i = 1; ; i += 1) {
    const code = i === 1 ? base : `${base}_${i}`;
    if (!(await one(db, 'SELECT 1 AS x FROM pdt_dropdown_value WHERE list_key = ? AND code = ?', [listKey, code]))) return code;
  }
}

/**
 * Admins add stages, statuses (manual only), families, brands (2026-12-01) and cancellation reasons (2026-12-06). Priority
 * is fixed. A new stage goes before the Launched stage (the Launched stage stays last).
 */
export async function createDropdown(input: Body, uid: number, db: Db = pool): Promise<DropdownValue> {
  const listKey = input.listKey as ListKey;
  if (!EDITABLE_LISTS.includes(listKey)) throw fail('dropdown.fixedList', 'Stages, statuses, families, brands and cancellation reasons can be added; priority is a fixed list.', 'listKey');
  const label = labelOf(input.label);
  await assertLabelFree(db, listKey, label);
  const description = typeof input.description === 'string' && input.description.trim() ? input.description.trim().slice(0, 500) : null;
  const code = listKey === 'stage' || listKey === 'status' || listKey === 'cancel_reason' ? await newCode(db, listKey, label) : null;
  let sort: number;
  if (listKey === 'stage') {
    const launch = await one<{ sort_order: number }>(db, "SELECT sort_order FROM pdt_dropdown_value WHERE list_key = 'stage' AND is_launch_stage = 1");
    sort = Number(launch?.sort_order ?? 100);
    await exec(db, "UPDATE pdt_dropdown_value SET sort_order = sort_order + 1 WHERE list_key = 'stage' AND sort_order >= ?", [sort]);
  } else {
    const max = await one<{ m: number | null }>(db, 'SELECT MAX(sort_order) AS m FROM pdt_dropdown_value WHERE list_key = ?', [listKey]);
    sort = Number(max?.m ?? 0) + 1;
  }
  const needAttention = listKey === 'status' && input.countsNeedAttention ? 1 : 0;
  const { insertId } = await exec(db, `INSERT INTO pdt_dropdown_value (list_key, code, label, description, color, sort_order, counts_need_attention, created_by, updated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [listKey, code, label, description, colorOf(input.color) ?? '#8a94a6', sort, needAttention, uid, uid]);
  const row = (await one<DropdownValue>(db, 'SELECT * FROM pdt_dropdown_value WHERE value_id = ?', [insertId]))!;
  await writeAuditLog({ entityType: ENTITY.dropdown, entityId: String(insertId), action: 'CREATE', changedBy: uid, after: row });
  return row;
}

/**
 * Rename, recolour, reorder, (de)activate. A stage in use can only be deactivated with `moveTo` (another active stage):
 * its products move there (stage history: "Stage <label> deactivated"). The Launched stage and the statuses the rule
 * needs (On Track, At Risk) stay active. `countsNeedAttention` (status) is editable except for On Track / At Risk.
 */
export async function updateDropdown(id: number, input: Body, uid: number, today = businessToday()): Promise<DropdownValue> {
  const existing = await one<DropdownValue>(pool, 'SELECT * FROM pdt_dropdown_value WHERE value_id = ?', [id]);
  if (!existing) throw notFound('dropdown');
  const label = input.label === undefined ? existing.label : labelOf(input.label);
  if (label !== existing.label) await assertLabelFree(pool, existing.list_key, label, id);
  const color = colorOf(input.color) ?? existing.color;
  const sort = input.sortOrder === undefined ? existing.sort_order : Number(input.sortOrder);
  if (!Number.isInteger(sort)) throw fail('dropdown.sortOrder', 'The order must be a whole number.', 'sortOrder');
  if (existing.list_key === 'stage' && existing.is_launch_stage && sort !== existing.sort_order) {
    const later = await one<{ n: number }>(pool, "SELECT COUNT(*) AS n FROM pdt_dropdown_value WHERE list_key = 'stage' AND is_active = 1 AND sort_order > ? AND value_id <> ?", [sort, id]);
    if (Number(later?.n ?? 0) > 0) throw fail('dropdown.launchLast', 'The Launched stage stays the last stage.', 'sortOrder');
  }
  const description = input.description === undefined ? existing.description : typeof input.description === 'string' && input.description.trim() ? input.description.trim().slice(0, 500) : null;
  let needAttention = existing.counts_need_attention ? 1 : 0;
  if (input.countsNeedAttention !== undefined && existing.list_key === 'status') {
    if (['ON_TRACK', 'AT_RISK'].includes(existing.code ?? '')) throw fail('dropdown.ruleStatus', 'On Track and At Risk keep their place: the automatic rule uses them.', 'countsNeedAttention');
    needAttention = input.countsNeedAttention ? 1 : 0;
  }
  let active = existing.is_active ? 1 : 0;
  let moved = 0;
  if (input.isActive !== undefined && !input.isActive && existing.is_active) {
    if (existing.list_key === 'priority') throw fail('dropdown.fixedValue', 'Priority values cannot be deactivated.', 'isActive');
    if (existing.list_key === 'stage' && existing.is_launch_stage) throw fail('dropdown.launchStage', 'The Launched stage cannot be deactivated.', 'isActive');
    if (existing.list_key === 'status' && ['ON_TRACK', 'AT_RISK'].includes(existing.code ?? '')) throw fail('dropdown.ruleStatus', 'On Track and At Risk cannot be deactivated: the automatic rule uses them.', 'isActive');
    if (existing.list_key === 'cancel_reason' && existing.code === OTHER_CANCEL_REASON) throw fail('dropdown.otherReason', '"Other" stays active: unknown reasons go there.', 'isActive');
    if (existing.list_key === 'stage') {
      const inUse = await one<{ n: number }>(pool, 'SELECT COUNT(*) AS n FROM pdt_product WHERE deleted_at IS NULL AND stage_id = ?', [id]);
      if (Number(inUse?.n ?? 0) > 0) {
        const target = input.moveTo === undefined || input.moveTo === null ? undefined
          : await one<{ value_id: number }>(pool, "SELECT value_id FROM pdt_dropdown_value WHERE list_key = 'stage' AND is_active = 1 AND value_id = ? AND value_id <> ?", [Number(input.moveTo), id]);
        if (!target) throw fail('dropdown.stageInUse', `${inUse!.n} product(s) are in this stage. Pick the stage to move them to.`, 'moveTo');
        moved = Number(inUse!.n);
        await inTransaction(async (conn) => {
          const ps = await rows<{ product_id: number }>(conn, 'SELECT product_id FROM pdt_product WHERE deleted_at IS NULL AND stage_id = ? FOR UPDATE', [id]);
          for (const x of ps) {
            await exec(conn, 'UPDATE pdt_product SET stage_id = ?, stage_since = ?, updated_by = ? WHERE product_id = ?', [target.value_id, today, uid, x.product_id]);
            await exec(conn, 'INSERT INTO pdt_stage_history (product_id, from_stage_id, to_stage_id, changed_on, changed_by, comment) VALUES (?, ?, ?, ?, ?, ?)',
              [x.product_id, id, target.value_id, today, uid, `Stage "${existing.label}" deactivated`]);
          }
        });
      }
    }
    active = 0;
  } else if (input.isActive !== undefined) {
    active = input.isActive ? 1 : 0;
  }
  await exec(pool, 'UPDATE pdt_dropdown_value SET label = ?, description = ?, color = ?, sort_order = ?, is_active = ?, counts_need_attention = ?, updated_by = ? WHERE value_id = ?',
    [label, description, color, sort, active, needAttention, uid, id]);
  if (existing.list_key === 'brand' && label !== existing.label) {
    await exec(pool, 'UPDATE pdt_product SET brand = ? WHERE brand = ?', [label, existing.label]);
  }
  const row = (await one<DropdownValue>(pool, 'SELECT * FROM pdt_dropdown_value WHERE value_id = ?', [id]))!;
  await writeAuditLog({ entityType: ENTITY.dropdown, entityId: String(id), action: 'UPDATE', changedBy: uid, before: existing, after: { ...row, movedProducts: moved } });
  return row;
}

export async function deleteDropdown(id: number, uid: number): Promise<void> {
  const existing = await one<DropdownValue>(pool, 'SELECT * FROM pdt_dropdown_value WHERE value_id = ?', [id]);
  if (!existing) throw notFound('dropdown');
  if (existing.is_builtin || existing.list_key === 'priority') throw fail('dropdown.fixedValue', 'Built-in stages, statuses and reasons and the priority values cannot be deleted. Deactivate them instead.');
  const used = existing.list_key === 'brand'
    ? await one<{ n: number }>(pool, 'SELECT COUNT(*) AS n FROM pdt_product WHERE brand = ?', [existing.label])
    : await one<{ n: number }>(pool, `SELECT (SELECT COUNT(*) FROM pdt_product WHERE ? IN (family_id, category_id, stage_id, status_override_id, cancel_reason_id))
        + (SELECT COUNT(*) FROM pdt_stage_history WHERE ? IN (from_stage_id, to_stage_id)) + (SELECT COUNT(*) FROM pdt_status_update WHERE health_id = ?) AS n`, [id, id, id]);
  if (Number(used?.n ?? 0) > 0) throw fail('dropdown.inUse', 'Products use this value (history and deleted ones included). Deactivate it instead.');
  await exec(pool, 'DELETE FROM pdt_dropdown_value WHERE value_id = ?', [id]);
  await writeAuditLog({ entityType: ENTITY.dropdown, entityId: String(id), action: 'DELETE', changedBy: uid, before: existing });
}

/** value_id of a fixed code (stage / health / priority / project type). */
export async function codeId(db: Db, listKey: 'stage' | 'status' | 'priority' | 'project_type', code: string): Promise<number> {
  const r = await one<{ value_id: number }>(db, 'SELECT value_id FROM pdt_dropdown_value WHERE list_key = ? AND code = ?', [listKey, code]);
  if (!r) throw new Error(`pdt_dropdown_value ${listKey}/${code} is missing (migrations 0080 / 0081)`);
  return r.value_id;
}

const codeIdOrNull = async (db: Db, listKey: 'status' | 'priority' | 'project_type', code: string | null): Promise<number | null> => (code ? codeId(db, listKey, code) : null);

export interface OwnerOption {
  user_id: number;
  display_name: string;
}

export async function listOwnerUsers(): Promise<OwnerOption[]> {
  return rows<OwnerOption>(pool, "SELECT user_id, display_name FROM app_user WHERE is_active = 1 AND status <> 'INACTIVE' ORDER BY display_name");
}

export async function getOptions() {
  const [dropdowns, settings, users, owners, subfamilies, brands, stageCfg] = await Promise.all([
    listDropdowns(),
    getSettings(),
    listOwnerUsers(),
    rows<{ owner_name: string }>(pool, 'SELECT DISTINCT owner_name FROM pdt_product WHERE deleted_at IS NULL AND owner_name IS NOT NULL UNION SELECT DISTINCT owner_name FROM pdt_blocker WHERE deleted_at IS NULL AND owner_name IS NOT NULL ORDER BY owner_name'),
    rows<{ family_id: number; subfamily: string }>(pool, 'SELECT DISTINCT family_id, subfamily FROM pdt_product WHERE deleted_at IS NULL AND subfamily IS NOT NULL ORDER BY subfamily'),
    rows<{ brand: string }>(pool, "SELECT DISTINCT brand FROM pdt_product WHERE deleted_at IS NULL UNION SELECT label FROM pdt_dropdown_value WHERE list_key = 'brand' AND is_active = 1 ORDER BY brand"),
    loadStageConfig(),
  ]);
  return {
    dropdowns, settings, users, today: businessToday(),
    owners: owners.map((o) => o.owner_name),
    subfamilies: subfamilies.map((s) => ({ familyId: s.family_id, subfamily: s.subfamily })),
    // "Unassigned" (blank in the file) last.
    brands: brands.map((b) => b.brand).sort((a, b) => Number(a === UNASSIGNED_BRAND) - Number(b === UNASSIGNED_BRAND) || a.localeCompare(b)),
    // the live stage list (N of the status rule) and every status (built-in + admin-added manual ones)
    stages: stageCfg.codes, launchStage: stageCfg.launch,
    healths: dropdowns.filter((d) => d.list_key === 'status' && d.is_active).map((d) => d.code ?? ''),
    priorities: PRIORITIES, blockerKinds: BLOCKER_KINDS, blockerStatuses: BLOCKER_STATUSES,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------------------------------

interface ProductDbRow {
  product_id: number;
  code: string;
  name: string;
  family_id: number | null;
  family: string | null;
  subfamily: string | null;
  brand: string | null;
  owner_user_id: number | null;
  owner_name: string | null;
  priority: PriorityCode | null;
  stage: StageCode;
  status_override: string | null;
  status_override_by_name: string | null;
  status_override_at: unknown;
  status_override_reason: string | null;
  cancel_reason_id: number | null;
  cancel_reason: string | null;
  cancel_note: string | null;
  start_date: unknown;
  readiness_pct: number | null;
  target_launch: unknown;
  actual_launch: unknown;
  next_step: string | null;
  next_step_due: unknown;
  health_review_required: number;
  stage_since: unknown;
  last_update_at: unknown;
  created_at: unknown;
}

const PRODUCT_SELECT = `
  SELECT p.product_id, p.code, p.name, p.family_id, f.label AS family, p.subfamily, p.brand, p.owner_user_id, p.owner_name,
         pr.code AS priority, st.code AS stage, so.code AS status_override,
         COALESCE(ou.display_name, p.status_override_by_name) AS status_override_by_name, p.status_override_at, p.status_override_reason,
         p.cancel_reason_id, cr.label AS cancel_reason, p.cancel_note,
         p.start_date, p.readiness_pct, p.target_launch, p.actual_launch,
         p.next_step, p.next_step_due, p.health_review_required, p.stage_since, p.last_update_at, p.created_at
    FROM pdt_product p
    JOIN pdt_dropdown_value st ON st.value_id = p.stage_id
    LEFT JOIN pdt_dropdown_value f ON f.value_id = p.family_id
    LEFT JOIN pdt_dropdown_value pr ON pr.value_id = p.priority_id
    LEFT JOIN pdt_dropdown_value so ON so.value_id = p.status_override_id
    LEFT JOIN app_user ou ON ou.user_id = p.status_override_by
    LEFT JOIN pdt_dropdown_value cr ON cr.value_id = p.cancel_reason_id
   WHERE p.deleted_at IS NULL`;

/** created_at is a UTC instant; its business-zone date starts the stale clock. */
const createdOnOf = (v: unknown): string => {
  const iso = isoDateTime(v);
  return iso ? businessToday(new Date(iso)) : businessToday();
};

/**
 * A product as the rules see it (2026-12-01): its stage's place in the live list (N = the number of stages), the
 * automatic status from start date / target launch / stage, and the effective status (the manual override first).
 * Computed on every read, so the status follows the calendar with no job.
 */
function toProduct(r: ProductDbRow, cfg: StageConfig = DEFAULT_STAGE_CONFIG, today = businessToday()): Product {
  const launched = r.stage === cfg.launch;
  const stageIndex = stageIndexOf(r.stage, cfg);
  const startDate = isoDate(r.start_date);
  const targetLaunch = isoDate(r.target_launch);
  const auto = autoStatus({ startDate, targetLaunch, stageIndex, stageCount: cfg.codes.length, launched }, today);
  return {
    productId: r.product_id,
    code: r.code,
    name: r.name,
    familyId: r.family_id,
    family: r.family,
    subfamily: r.subfamily,
    brand: r.brand?.trim() || UNASSIGNED_BRAND,
    ownerUserId: r.owner_user_id,
    ownerName: r.owner_name,
    priority: r.priority,
    stage: r.stage,
    launched,
    stageIndex,
    stageCount: cfg.codes.length,
    health: effectiveStatus(auto, r.status_override, launched),
    autoStatus: auto,
    statusOverride: launched ? null : r.status_override,
    overrideBy: r.status_override_by_name,
    overrideAt: isoDateTime(r.status_override_at),
    overrideReason: r.status_override_reason,
    // the reason only while the product is cancelled (a manual status changed since keeps nothing stale on screen)
    cancelReasonId: r.status_override === CANCELLED ? r.cancel_reason_id : null,
    cancelReason: r.status_override === CANCELLED ? r.cancel_reason : null,
    cancelNote: r.status_override === CANCELLED ? r.cancel_note : null,
    startDate,
    readinessPct: r.readiness_pct === null ? null : Number(r.readiness_pct),
    targetLaunch,
    actualLaunch: isoDate(r.actual_launch),
    projectType: null,
    nextStep: r.next_step,
    nextStepDue: isoDate(r.next_step_due),
    healthReviewRequired: Boolean(r.health_review_required),
    stageSince: isoDate(r.stage_since)!,
    lastUpdateAt: isoDate(r.last_update_at),
    createdOn: createdOnOf(r.created_at),
  };
}

/** Code order: XT-002 before XT-010 (numeric part). */
const byCode = (a: { code: string }, b: { code: string }) => a.code.localeCompare(b.code, undefined, { numeric: true });

export async function loadProducts(db: Db = pool, today = businessToday()): Promise<Product[]> {
  const [r, cfg] = await Promise.all([rows<ProductDbRow>(db, PRODUCT_SELECT), loadStageConfig(db)]);
  return r.map((x) => toProduct(x, cfg, today)).sort(byCode);
}

interface BlockerDbRow {
  blocker_id: number;
  external_id: string | null;
  product_id: number;
  kind: BlockerKind;
  title: string;
  required_action: string;
  owner_user_id: number | null;
  owner_name: string | null;
  raised_on: unknown;
  due_date: unknown;
  status: BlockerStatus;
  resolution_note: string | null;
  resolved_at: unknown;
  updated_at: unknown;
  updated_by_name: string | null;
}

export interface BlockerView extends Blocker {
  ownerUserId: number | null;
  raisedOn: string | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

function toBlocker(r: BlockerDbRow): BlockerView {
  return {
    blockerId: r.blocker_id,
    externalId: r.external_id,
    productId: r.product_id,
    kind: r.kind,
    title: r.title,
    requiredAction: r.required_action,
    ownerUserId: r.owner_user_id,
    ownerName: r.owner_name,
    raisedOn: isoDate(r.raised_on),
    dueDate: isoDate(r.due_date)!,
    status: r.status,
    resolutionNote: r.resolution_note,
    resolvedAt: isoDate(r.resolved_at),
    updatedAt: isoDateTime(r.updated_at),
    updatedBy: r.updated_by_name,
  };
}

export async function loadBlockers(db: Db = pool, productId?: number): Promise<BlockerView[]> {
  const r = await rows<BlockerDbRow>(
    db,
    `SELECT b.*, u.display_name AS updated_by_name FROM pdt_blocker b
       JOIN pdt_product p ON p.product_id = b.product_id AND p.deleted_at IS NULL
       LEFT JOIN app_user u ON u.user_id = b.updated_by
      WHERE b.deleted_at IS NULL ${productId ? 'AND b.product_id = ?' : ''}
      ORDER BY b.due_date, b.blocker_id`,
    productId ? [productId] : [],
  );
  return r.map(toBlocker);
}

/**
 * The current next step of each product: the one on its latest status update when not done yet, otherwise the
 * product's own Next step (the Excel Products sheet's column).
 */
async function loadOpenNextSteps(products: Product[], db: Db = pool): Promise<OpenNextStep[]> {
  const r = await rows<{ update_id: number; product_id: number; next_step: string | null; next_step_due: unknown; next_step_done_at: unknown }>(
    db,
    `SELECT u.update_id, u.product_id, u.next_step, u.next_step_due, u.next_step_done_at
       FROM pdt_status_update u
      WHERE u.deleted_at IS NULL
        AND u.update_id = (SELECT u2.update_id FROM pdt_status_update u2 WHERE u2.product_id = u.product_id AND u2.deleted_at IS NULL
                            ORDER BY u2.update_date DESC, u2.update_id DESC LIMIT 1)`,
  );
  const latest = new Map(r.map((x) => [x.product_id, x]));
  const out: OpenNextStep[] = [];
  for (const p of products) {
    const u = latest.get(p.productId);
    if (u && u.next_step && u.next_step_due) {
      if (!u.next_step_done_at) out.push({ updateId: u.update_id, productId: p.productId, nextStep: u.next_step, nextStepDue: isoDate(u.next_step_due)!, ownerName: p.ownerName });
    } else if (p.nextStep && p.nextStepDue) {
      out.push({ updateId: null, productId: p.productId, nextStep: p.nextStep, nextStepDue: p.nextStepDue, ownerName: p.ownerName });
    }
  }
  return out;
}

async function familyList(db: Db = pool): Promise<{ familyId: number; family: string; description: string | null; color: string }[]> {
  const r = await rows<{ value_id: number; label: string; description: string | null; color: string }>(
    db, "SELECT value_id, label, description, color FROM pdt_dropdown_value WHERE list_key = 'family' AND is_active = 1 ORDER BY sort_order, label",
  );
  return r.map((x) => ({ familyId: x.value_id, family: x.label, description: x.description, color: x.color }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Dashboard and follow-up
// ---------------------------------------------------------------------------------------------------------------------

export interface ProductCard extends Product {
  stale: boolean;
  openBlockers: number;
  flag: FlagCode | null;
  flagLabel: string | null;
}

function cards(products: Product[], blockers: Blocker[], today: string, s: Settings): ProductCard[] {
  const open = new Map<number, number>();
  for (const b of blockers) if (b.status === 'OPEN' || b.status === 'IN_PROGRESS') open.set(b.productId, (open.get(b.productId) ?? 0) + 1);
  return products.map((p) => {
    const flag = productFlag(p, open.get(p.productId) ?? 0, today, s);
    return { ...p, stale: isStale(p, today, s.staleDays), openBlockers: open.get(p.productId) ?? 0, flag, flagLabel: flag ? FLAG_LABEL[flag] : null };
  });
}

/** When the Excel file was last imported (the dashboard's "last refresh"); null before the first import. */
async function lastImportAt(): Promise<string | null> {
  const r = await one<{ at: unknown }>(pool, 'SELECT MAX(imported_at) AS at FROM pdt_import_log');
  return isoDateTime(r?.at);
}

export async function getDashboard(filters: Filters, today = businessToday()) {
  const [all, blockers, settings, dropdowns, families, lastImport, cfg, needAttention] = await Promise.all([loadProducts(pool, today), loadBlockers(), getSettings(), listDropdowns(), familyList(), lastImportAt(), loadStageConfig(), needAttentionCodes()]);
  const products = applyFilters(all, filters);
  const ids = new Set(products.map((p) => p.productId));
  const inView = blockers.filter((b) => ids.has(b.productId));
  const byId = new Map(products.map((p) => [p.productId, p]));
  const productCards = cards(products, inView, today, settings);
  const stageList = cfg.codes.map((c) => dropdowns.find((d) => d.list_key === 'stage' && d.code === c)!).filter(Boolean);
  // The stage tiles keep every stage visible while one is selected: the same filters without the stage filter.
  const summarySet = filters.stages.length ? applyFilters(all, { ...filters, stages: [] }) : products;
  const summaryKpis = computeKpis(summarySet, today, settings, needAttention);
  return {
    today,
    settings,
    lastImport,
    totalProducts: all.length,
    kpis: computeKpis(products, today, settings, needAttention),
    /** The product codes behind each KPI card (the drill-down tables), same filtered set as the cards. */
    kpiCodes: kpiSets(products, today, settings, needAttention),
    needAttentionStatuses: needAttention,
    stageCount: cfg.codes.length,
    launchStage: cfg.launch,
    stageSummary: {
      stages: stageSummary(summarySet, today, cfg).map((st) => ({
        ...st,
        label: stageList.find((x) => x.code === st.stage)?.label ?? st.stage,
        color: stageList.find((x) => x.code === st.stage)?.color ?? '#8a94a6',
        // The pipeline tooltip: the first products of the stage (nearest target first; launched: latest launch first).
        top: summarySet
          .filter((p) => p.stage === st.stage && p.health !== 'CANCELLED')
          .sort((x, y) => (st.stage === cfg.launch ? (y.actualLaunch ?? '').localeCompare(x.actualLaunch ?? '') : (x.targetLaunch ?? '9999').localeCompare(y.targetLaunch ?? '9999')))
          .slice(0, 5)
          .map((p) => ({ code: p.code, name: p.name, date: st.stage === cfg.launch ? p.actualLaunch : p.targetLaunch })),
      })),
      // In pipeline = every product not launched yet (Active + Planned), so total = in pipeline + in market.
      // cancelled products are not in progress: In pipeline = Active + Planned (cancelled out), Total keeps them
      totals: { total: summaryKpis.total, inPipeline: summaryKpis.active + summaryKpis.planned, inMarket: summaryKpis.inMarket, cancelled: summaryKpis.cancelled },
    },
    pipeline: stageList.map((st) => ({ stage: st.code as StageCode, label: st.label, color: st.color, products: productCards.filter((p) => p.stage === st.code) })),
    // The matrix lists every family even under a family filter, so the selected row stays in context.
    matrix: familyStageMatrix(products, families, cfg.codes),
    tracker: productCards,
    // Cancelled by reason (2026-12-06, replaces the launch roadmap): the Cancelled card's products by reason.
    cancelledByReason: cancelledByReason(products, dropdowns.filter((d) => d.list_key === 'cancel_reason')),
    heatmap: launchHeatmap(products, today),
    blockers: openBlockers(inView, today).map((b) => ({ ...b, productCode: byId.get(b.productId)!.code, productName: byId.get(b.productId)!.name })),
  };
}

export async function getFollowup(filters: Filters, today = businessToday()) {
  const [all, blockers, settings] = await Promise.all([loadProducts(pool, today), loadBlockers(), getSettings()]);
  // The owner filter applies to the item's owner (a blocker can belong to someone else than the product owner).
  const owners = filters.owners.map((o) => o.toLowerCase());
  const products = applyFilters(all, { ...filters, owners: [] });
  const nextSteps = await loadOpenNextSteps(products);
  const items = buildFollowup(products, blockers, nextSteps, today, settings);
  return { today, settings, items: owners.length ? items.filter((i) => owners.includes((i.ownerName ?? NOT_SET).toLowerCase())) : items };
}

// ---------------------------------------------------------------------------------------------------------------------
// One product
// ---------------------------------------------------------------------------------------------------------------------

async function productRowByCode(db: Db, code: string, lock = false): Promise<(ProductDbRow & { stage_id: number }) | undefined> {
  return one(db, `${PRODUCT_SELECT.replace('SELECT p.product_id', 'SELECT p.stage_id, p.product_id')} AND p.code = ?${lock ? ' FOR UPDATE' : ''}`, [code]);
}

async function requireProduct(db: Db, code: string, lock = false) {
  const r = await productRowByCode(db, code, lock);
  if (!r) throw notFound('product');
  return r;
}

export async function getProduct(code: string, today = businessToday()) {
  const [r, cfg] = await Promise.all([requireProduct(pool, code), loadStageConfig()]);
  const product = toProduct(r, cfg, today);
  const [history, updates, blockers, extra, settings] = await Promise.all([
    rows<{ history_id: number; from_stage: StageCode | null; to_stage: StageCode; changed_on: unknown; changed_at: unknown; changed_by: string | null; comment: string }>(
      pool,
      `SELECT h.history_id, f.code AS from_stage, t.code AS to_stage, h.changed_on, h.changed_at, u.display_name AS changed_by, h.comment
         FROM pdt_stage_history h
         LEFT JOIN pdt_dropdown_value f ON f.value_id = h.from_stage_id
         JOIN pdt_dropdown_value t ON t.value_id = h.to_stage_id
         LEFT JOIN app_user u ON u.user_id = h.changed_by
        WHERE h.product_id = ?`,
      [product.productId],
    ),
    rows<Record<string, unknown>>(
      pool,
      `SELECT su.update_id, su.update_date, h.code AS health, su.readiness_pct, su.summary, su.next_step, su.next_step_due, su.next_step_done_at,
              su.updated_at, COALESCE(su.updated_by_name, u.display_name) AS updated_by
         FROM pdt_status_update su
         LEFT JOIN pdt_dropdown_value h ON h.value_id = su.health_id
         LEFT JOIN app_user u ON u.user_id = su.updated_by
        WHERE su.product_id = ? AND su.deleted_at IS NULL
        ORDER BY su.update_date DESC, su.update_id DESC`,
      [product.productId],
    ),
    loadBlockers(pool, product.productId),
    one<{ description: string | null; notes: string | null; comment: string | null; updated_at: unknown; updated_by: string | null; created_at: unknown; created_by: string | null; updated_by_name: string | null; last_edited_on: unknown }>(
      pool,
      `SELECT p.description, p.notes, p.comment, p.updated_at, uu.display_name AS updated_by, p.created_at, cu.display_name AS created_by, p.updated_by_name, p.last_edited_on
         FROM pdt_product p LEFT JOIN app_user uu ON uu.user_id = p.updated_by LEFT JOIN app_user cu ON cu.user_id = p.created_by
        WHERE p.product_id = ?`,
      [product.productId],
    ),
    getSettings(),
  ]);
  const timeline: StageChange[] = history.map((h) => ({
    historyId: h.history_id, fromStage: h.from_stage, toStage: h.to_stage, changedOn: isoDate(h.changed_on)!, changedAt: isoDateTime(h.changed_at), changedBy: h.changed_by, comment: h.comment,
  }));
  const open = blockers.filter((b) => b.status === 'OPEN' || b.status === 'IN_PROGRESS').length;
  const flag = productFlag(product, open, today, settings);
  return {
    product: {
      ...product, description: extra?.description ?? null, notes: extra?.notes ?? null, comment: extra?.comment ?? null,
      stale: isStale(product, today, settings.staleDays), flag, flagLabel: flag ? FLAG_LABEL[flag] : null,
    },
    history: withDaysInStage(timeline, today),
    updates: updates.map((u) => ({
      updateId: u.update_id, updateDate: isoDate(u.update_date), health: u.health, readinessPct: u.readiness_pct === null ? null : Number(u.readiness_pct), summary: u.summary,
      nextStep: u.next_step, nextStepDue: isoDate(u.next_step_due), nextStepDoneAt: isoDate(u.next_step_done_at), updatedAt: isoDateTime(u.updated_at), updatedBy: u.updated_by,
    })),
    blockers,
    audit: {
      updatedAt: isoDateTime(extra?.updated_at), updatedBy: extra?.updated_by ?? null, createdAt: isoDateTime(extra?.created_at), createdBy: extra?.created_by ?? null,
      // The Excel "Last updated" / "Updated by" columns, as the business filled them.
      excelUpdatedOn: isoDate(extra?.last_edited_on), excelUpdatedBy: extra?.updated_by_name ?? null,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Input parsing
// ---------------------------------------------------------------------------------------------------------------------

export const text = (v: unknown, max: number, field: string, required = false): string | null => {
  const s = typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v).trim();
  if (!s) {
    if (required) throw fail(`${field}.required`, 'This field is required.', field);
    return null;
  }
  if (s.length > max) throw fail(`${field}.tooLong`, `At most ${max} characters.`, field);
  return s;
};

const dateOrNull = (v: unknown, field: string): string | null => {
  if (v === undefined || v === null || v === '') return null;
  if (!isValidIsoDate(v)) throw fail('date.invalid', 'Enter a valid date.', field);
  return v;
};

function enumOf<T extends string>(v: unknown, list: readonly T[], field: string): T {
  if (typeof v === 'string' && (list as readonly string[]).includes(v)) return v as T;
  throw fail(`${field}.invalid`, 'Pick a value from the list.', field);
}

/** An optional list value: '' / null / 'NONE' = not set. */
function optionalEnum<T extends string>(v: unknown, list: readonly T[], field: string): T | null {
  if (v === undefined || v === null || v === '' || v === NOT_SET) return null;
  return enumOf(v, list, field);
}

async function familyIdOf(v: unknown): Promise<number | null> {
  if (v === undefined || v === null || v === '') return null;
  const id = Number(v);
  const r = Number.isInteger(id) ? await one<{ value_id: number }>(pool, "SELECT value_id FROM pdt_dropdown_value WHERE list_key = 'family' AND value_id = ?", [id]) : undefined;
  if (!r) throw fail('family.invalid', 'Pick a family.', 'familyId');
  return r.value_id;
}

/** ownerUserId (an app user) wins; otherwise ownerName as typed; nothing = owner not set. */
async function ownerOf(input: Body, field = 'owner'): Promise<{ userId: number | null; name: string | null }> {
  if (input.ownerUserId !== undefined && input.ownerUserId !== null && input.ownerUserId !== '') {
    const u = await one<{ user_id: number; display_name: string }>(pool, 'SELECT user_id, display_name FROM app_user WHERE user_id = ?', [Number(input.ownerUserId)]);
    if (!u) throw fail('owner.invalid', 'Pick an owner from the list.', field);
    return { userId: u.user_id, name: u.display_name };
  }
  return { userId: null, name: text(input.ownerName, 150, field) };
}

/** A brand of the Brands list (Admin), blank = Unassigned; a brand already on the product stays valid. */
async function brandOf(v: unknown): Promise<string> {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || s === UNASSIGNED_BRAND) return UNASSIGNED_BRAND;
  const r = await one<{ label: string }>(pool, "SELECT label FROM pdt_dropdown_value WHERE list_key = 'brand' AND label = ?", [s]);
  if (!r) throw fail('brand.invalid', 'Pick a brand from the list (Admin > Product Development Settings > Brands).', 'brand');
  return r.label;
}

const readinessOf = (v: unknown): number | null => (v === undefined || v === null || v === '' ? null : Number(v));

function throwFirst(problems: { code: string; field: string; message: string }[]): void {
  if (problems.length) throw fail(problems[0].code, problems[0].message, problems[0].field);
}

export async function assertNameFree(db: Db, name: string, exceptId = 0): Promise<void> {
  // utf8mb4_unicode_ci: the comparison ignores case and trailing spaces.
  const dup = await one<{ code: string }>(db, 'SELECT code FROM pdt_product WHERE deleted_at IS NULL AND name = ? AND product_id <> ?', [name, exceptId]);
  if (dup) throw fail('product.nameTaken', `An active product (${dup.code}) already has this name.`, 'name');
}

export async function unresolvedBlockers(db: Db, productId: number): Promise<{ kind: BlockerKind; status: BlockerStatus }[]> {
  return rows(db, "SELECT kind, status FROM pdt_blocker WHERE product_id = ? AND deleted_at IS NULL AND status IN ('OPEN', 'IN_PROGRESS')", [productId]);
}

export async function nextProductCode(db: Db): Promise<string> {
  const used = await rows<{ code: string }>(db, "SELECT code FROM pdt_product WHERE code LIKE 'XT-%'");
  return nextCode('XT', used.map((u) => u.code));
}

export async function nextBlockerId(db: Db): Promise<string> {
  const used = await rows<{ external_id: string }>(db, "SELECT external_id FROM pdt_blocker WHERE external_id LIKE 'BL-%'");
  return nextCode('BL', used.map((u) => u.external_id));
}

export interface HealthNotice {
  /** Always false since 2026-12-01: an open Blocker no longer forces the status (Blocked is set by hand only). */
  healthForced: boolean;
  healthReviewRequired: boolean;
}

/** Kept for the callers (blockers, updates, import): Blocked has no automatic rule any more (2026-12-01), so nothing
 * changes the product's status here. */
// eslint-disable-next-line no-unused-vars -- the old signature, kept for the callers
export async function syncBlockerHealth(_conn: PoolConnection, _productId: number, _uid: number | null, _hadForced: boolean): Promise<HealthNotice> {
  return { healthForced: false, healthReviewRequired: false };
}

async function auditProduct(code: string, action: 'CREATE' | 'UPDATE' | 'DELETE', uid: number, before?: unknown, after?: unknown): Promise<void> {
  await writeAuditLog({ entityType: ENTITY.product, entityId: code, action, changedBy: uid, before, after });
}

// ---------------------------------------------------------------------------------------------------------------------
// Product writes
// ---------------------------------------------------------------------------------------------------------------------

export async function createProduct(input: Body, uid: number, today = businessToday()) {
  const name = text(input.name, 150, 'name', true)!;
  const stage = input.stage === undefined ? (await loadStageConfig()).codes[0] : text(input.stage, 30, 'stage', true)!;
  const priority = optionalEnum(input.priority, PRIORITIES, 'priority');
  const readinessPct = readinessOf(input.readinessPct);
  const startDate = dateOrNull(input.startDate, 'startDate');
  const targetLaunch = dateOrNull(input.targetLaunch, 'targetLaunch');
  const actualLaunch = dateOrNull(input.actualLaunch, 'actualLaunch');
  const cfg = await loadStageConfig();
  if (!cfg.codes.includes(stage)) throw fail('stage.invalid', 'Pick a value from the list.', 'stage');
  throwFirst(productProblems({ name, stage, readinessPct, targetLaunch, actualLaunch, startDate }, cfg, cfg.labels));
  const familyId = await familyIdOf(input.familyId);
  const owner = await ownerOf(input);
  const fields = {
    subfamily: text(input.subfamily, 100, 'subfamily'),
    brand: await brandOf(input.brand),
    description: text(input.description, 5000, 'description'),
    notes: text(input.notes, 5000, 'notes'),
    nextStep: text(input.nextStep, 300, 'nextStep'),
    nextStepDue: dateOrNull(input.nextStepDue, 'nextStepDue'),
    comment: text(input.comment, 5000, 'comment'),
  };
  const historyComment = text(input.stageComment, 500, 'stageComment') ?? 'Product created';
  const created = await inTransaction(async (conn) => {
    await assertNameFree(conn, name);
    const code = await nextProductCode(conn);
    const stageId = await codeId(conn, 'stage', stage);
    const { insertId } = await exec(
      conn,
      `INSERT INTO pdt_product (code, name, family_id, subfamily, brand, owner_user_id, owner_name, priority_id, stage_id, readiness_pct, start_date, target_launch, actual_launch,
                                description, notes, next_step, next_step_due, comment, stage_since, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [code, name, familyId, fields.subfamily, fields.brand, owner.userId, owner.name, await codeIdOrNull(conn, 'priority', priority), stageId, readinessPct,
        startDate, targetLaunch, actualLaunch, fields.description, fields.notes, fields.nextStep, fields.nextStepDue, fields.comment, today, uid, uid],
    );
    await exec(conn, 'INSERT INTO pdt_stage_history (product_id, from_stage_id, to_stage_id, changed_on, changed_by, comment) VALUES (?, NULL, ?, ?, ?, ?)', [insertId, stageId, today, uid, historyComment]);
    return code;
  });
  const out = await getProduct(created, today);
  await auditProduct(created, 'CREATE', uid, undefined, out.product);
  return out;
}

/** Edits everything but the stage (that is POST /stage, with a comment). Setting health clears the health review. */
export async function updateProduct(code: string, input: Body, uid: number, today = businessToday()) {
  const before = await getProduct(code, today);
  const p = before.product;
  if (input.stage !== undefined && input.stage !== p.stage) throw fail('product.stageViaAction', 'Use "Change stage" to move a product to another stage.', 'stage');
  const has = (k: string) => input[k] !== undefined;
  const name = has('name') ? text(input.name, 150, 'name', true)! : p.name;
  const priority = has('priority') ? optionalEnum(input.priority, PRIORITIES, 'priority') : p.priority;
  const readinessPct = has('readinessPct') ? readinessOf(input.readinessPct) : p.readinessPct;
  const startDate = has('startDate') ? dateOrNull(input.startDate, 'startDate') : p.startDate;
  const targetLaunch = has('targetLaunch') ? dateOrNull(input.targetLaunch, 'targetLaunch') : p.targetLaunch;
  const actualLaunch = has('actualLaunch') ? dateOrNull(input.actualLaunch, 'actualLaunch') : p.actualLaunch;
  const cfg = await loadStageConfig();
  throwFirst(productProblems({ name, stage: p.stage, readinessPct, targetLaunch, actualLaunch, startDate }, cfg, cfg.labels));
  const familyId = has('familyId') ? await familyIdOf(input.familyId) : p.familyId;
  const owner = has('ownerUserId') || has('ownerName') ? await ownerOf(input) : { userId: p.ownerUserId, name: p.ownerName };
  const f = {
    subfamily: has('subfamily') ? text(input.subfamily, 100, 'subfamily') : p.subfamily,
    brand: has('brand') ? await brandOf(input.brand) : p.brand,
    description: has('description') ? text(input.description, 5000, 'description') : p.description,
    notes: has('notes') ? text(input.notes, 5000, 'notes') : p.notes,
    nextStep: has('nextStep') ? text(input.nextStep, 300, 'nextStep') : p.nextStep,
    nextStepDue: has('nextStepDue') ? dateOrNull(input.nextStepDue, 'nextStepDue') : p.nextStepDue,
    comment: has('comment') ? text(input.comment, 5000, 'comment') : p.comment,
  };
  await inTransaction(async (conn) => {
    await requireProduct(conn, code, true);
    await assertNameFree(conn, name, p.productId);
    // the status is never set here: automatic, or the manual override (setStatusOverride)
    await exec(
      conn,
      `UPDATE pdt_product SET name = ?, family_id = ?, subfamily = ?, brand = ?, owner_user_id = ?, owner_name = ?, priority_id = ?, readiness_pct = ?,
              start_date = ?, target_launch = ?, actual_launch = ?, description = ?, notes = ?, next_step = ?, next_step_due = ?, comment = ?, updated_by = ?
        WHERE product_id = ?`,
      [name, familyId, f.subfamily, f.brand, owner.userId, owner.name, await codeIdOrNull(conn, 'priority', priority), readinessPct,
        startDate, targetLaunch, actualLaunch, f.description, f.notes, f.nextStep, f.nextStepDue, f.comment, uid, p.productId],
    );
  });
  const after = await getProduct(code, today);
  await auditProduct(code, 'UPDATE', uid, p, after.product);
  return after;
}

export async function changeStage(code: string, input: Body, uid: number, today = businessToday()) {
  const before = await getProduct(code, today);
  const p = before.product;
  const cfg = await loadStageConfig();
  const to = enumOf(input.toStage, cfg.codes, 'toStage');
  if (to === p.stage) throw fail('stage.same', 'The product is already in this stage.', 'toStage');
  const comment = text(input.comment, 500, 'comment', true)!;
  // Moving to Launched needs the launch date; it may come with the request. A target may come too (leaving Idea).
  const actualLaunch = input.actualLaunch === undefined ? p.actualLaunch : dateOrNull(input.actualLaunch, 'actualLaunch');
  const targetLaunch = input.targetLaunch === undefined ? p.targetLaunch : dateOrNull(input.targetLaunch, 'targetLaunch');
  // Leaving the last two stages at 100% would break the readiness rule: cap it at 99.
  const readinessPct = p.readinessPct === 100 && stageIndexOf(to, cfg) < cfg.codes.length - 1 ? 99 : p.readinessPct;
  throwFirst(productProblems({ name: p.name, stage: to, readinessPct, targetLaunch, actualLaunch, startDate: p.startDate }, cfg, cfg.labels));
  await inTransaction(async (conn) => {
    const cur = await requireProduct(conn, code, true);
    const toId = await codeId(conn, 'stage', to);
    await exec(conn, 'UPDATE pdt_product SET stage_id = ?, stage_since = ?, actual_launch = ?, target_launch = ?, readiness_pct = ?, updated_by = ? WHERE product_id = ?', [toId, today, actualLaunch, targetLaunch, readinessPct, uid, p.productId]);
    await exec(conn, 'INSERT INTO pdt_stage_history (product_id, from_stage_id, to_stage_id, changed_on, changed_by, comment) VALUES (?, ?, ?, ?, ?, ?)', [p.productId, cur.stage_id, toId, today, uid, comment]);
  });
  const after = await getProduct(code, today);
  await auditProduct(code, 'UPDATE', uid, { stage: p.stage }, { stage: to, comment });
  return after;
}

export async function deleteProduct(code: string, uid: number): Promise<void> {
  const r = await requireProduct(pool, code);
  await exec(pool, 'UPDATE pdt_product SET deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE product_id = ?', [uid, r.product_id]);
  await auditProduct(code, 'DELETE', uid, toProduct(r));
}

/**
 * Manual status (2026-12-01): Admin / Data editor force any status (On Track, At Risk, Blocked, Cancelled or an added one);
 * `status: null` = Reset to automatic. Stored apart from the automatic status, with who / when / why.
 * Cancelled (2026-12-06) needs `cancelReasonId`: an active reason of the admin list (the product's current reason is kept
 * even when it was deactivated since), with an optional `cancelNote`. Any other status clears the reason.
 */
export async function setStatusOverride(code: string, input: Body, uid: number, today = businessToday()) {
  const before = await getProduct(code, today);
  const p = before.product;
  if (p.launched) throw fail('status.launched', 'A launched product has no status.', 'status');
  let overrideId: number | null = null;
  let status: string | null = null;
  if (input.status !== null && input.status !== undefined && input.status !== '') {
    const r = await one<{ value_id: number; code: string }>(pool, "SELECT value_id, code FROM pdt_dropdown_value WHERE list_key = 'status' AND is_active = 1 AND code = ?", [String(input.status)]);
    if (!r) throw fail('status.invalid', 'Pick a status from the list.', 'status');
    overrideId = r.value_id;
    status = r.code;
  }
  const reason = overrideId ? text(input.reason, 500, 'reason') : null;
  const cancel = status === CANCELLED ? await cancelReasonOf(input, p.cancelReasonId ?? null) : { reasonId: null, note: null };
  const user = await one<{ display_name: string }>(pool, 'SELECT display_name FROM app_user WHERE user_id = ?', [uid]);
  await exec(pool, `UPDATE pdt_product SET status_override_id = ?, status_override_by = ?, status_override_by_name = ?, status_override_at = IF(? IS NULL, NULL, UTC_TIMESTAMP()),
      status_override_reason = ?, cancel_reason_id = ?, cancel_note = ?, updated_by = ? WHERE product_id = ?`,
  [overrideId, overrideId ? uid : null, overrideId ? user?.display_name ?? null : null, overrideId, reason, cancel.reasonId, cancel.note, uid, p.productId]);
  const after = await getProduct(code, today);
  await auditProduct(code, 'UPDATE', uid, { status: p.health, override: p.statusOverride, cancelReasonId: p.cancelReasonId, cancelNote: p.cancelNote },
    { status: after.product.health, override: after.product.statusOverride, reason, cancelReasonId: cancel.reasonId, cancelNote: cancel.note });
  return after;
}

/** The cancellation reason of a request: required, from the list; a deactivated reason only when it is the current one. */
async function cancelReasonOf(input: Body, current: number | null): Promise<{ reasonId: number; note: string | null }> {
  const id = Number(input.cancelReasonId);
  if (input.cancelReasonId === undefined || input.cancelReasonId === null || input.cancelReasonId === '' || !Number.isInteger(id)) {
    throw fail('cancelReason.required', 'Pick the reason for the cancellation.', 'cancelReasonId');
  }
  const r = await one<{ value_id: number; is_active: number }>(pool, "SELECT value_id, is_active FROM pdt_dropdown_value WHERE list_key = 'cancel_reason' AND value_id = ?", [id]);
  if (!r || (!r.is_active && r.value_id !== current)) throw fail('cancelReason.invalid', 'Pick a reason from the list.', 'cancelReasonId');
  return { reasonId: r.value_id, note: text(input.cancelNote, 500, 'cancelNote') };
}

// ---------------------------------------------------------------------------------------------------------------------
// Status updates
// ---------------------------------------------------------------------------------------------------------------------

/** Copies the latest update's date (and its health / readiness when set) onto the product. */
export async function syncLatestUpdate(conn: PoolConnection, productId: number, uid: number | null, copyValues = true): Promise<void> {
  const latest = await one<{ update_date: unknown; health_id: number | null; readiness_pct: number | null }>(
    conn, 'SELECT update_date, health_id, readiness_pct FROM pdt_status_update WHERE product_id = ? AND deleted_at IS NULL ORDER BY update_date DESC, update_id DESC LIMIT 1', [productId],
  );
  if (!latest) {
    await exec(conn, 'UPDATE pdt_product SET last_update_at = NULL, updated_by = ? WHERE product_id = ?', [uid, productId]);
    return;
  }
  if (!copyValues) {
    await exec(conn, 'UPDATE pdt_product SET last_update_at = ?, updated_by = ? WHERE product_id = ?', [isoDate(latest.update_date), uid, productId]);
    return;
  }
  await exec(
    conn,
    `UPDATE pdt_product SET last_update_at = ?, readiness_pct = COALESCE(?, readiness_pct), updated_by = ? WHERE product_id = ?`,
    [isoDate(latest.update_date), latest.readiness_pct, uid, productId],
  );
}

async function parseUpdate(input: Body, p: { stage: StageCode; name: string; targetLaunch: string | null; actualLaunch: string | null; readinessPct: number | null }, today: string, current?: Record<string, unknown>) {
  const has = (k: string) => input[k] !== undefined;
  const updateDate = has('updateDate') ? dateOrNull(input.updateDate, 'updateDate') : ((current?.updateDate as string) ?? today);
  if (!updateDate) throw fail('updateDate.required', 'Enter the update date.', 'updateDate');
  if (updateDate > today) throw fail('updateDate.future', 'The update date cannot be in the future.', 'updateDate');
  // the status recorded with an update (optional): it never changes the product's status (automatic / manual)
  const health = has('health') ? optionalEnum(input.health, HEALTHS, 'health') : current ? ((current.health as HealthCode | null) ?? null) : null;
  const readinessPct = has('readinessPct') ? readinessOf(input.readinessPct) : current ? ((current.readinessPct as number | null) ?? null) : p.readinessPct;
  const cfg = await loadStageConfig();
  throwFirst(productProblems({ name: p.name, stage: p.stage, readinessPct, targetLaunch: p.targetLaunch, actualLaunch: p.actualLaunch }, cfg, cfg.labels).filter((x) => x.field === 'readinessPct'));
  const summary = has('summary') ? text(input.summary, 5000, 'summary', true) : (current?.summary as string);
  if (!summary) throw fail('summary.required', 'Describe the progress.', 'summary');
  const nextStep = has('nextStep') ? text(input.nextStep, 300, 'nextStep') : ((current?.nextStep as string | null) ?? null);
  const nextStepDue = has('nextStepDue') ? dateOrNull(input.nextStepDue, 'nextStepDue') : ((current?.nextStepDue as string | null) ?? null);
  if (nextStep && !nextStepDue) throw fail('nextStepDue.required', 'Enter when the next step is due.', 'nextStepDue');
  if (nextStepDue && !nextStep) throw fail('nextStep.required', 'Describe the next step.', 'nextStep');
  return { updateDate, health, readinessPct, summary, nextStep, nextStepDue };
}

export async function postUpdate(code: string, input: Body, uid: number, today = businessToday()) {
  const { product: p } = await getProduct(code, today);
  const u = await parseUpdate(input, p, today);
  const id = await inTransaction(async (conn) => {
    await requireProduct(conn, code, true);
    const { insertId } = await exec(
      conn,
      `INSERT INTO pdt_status_update (product_id, update_date, health_id, readiness_pct, summary, next_step, next_step_due, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [p.productId, u.updateDate, await codeIdOrNull(conn, 'status', u.health), u.readinessPct, u.summary, u.nextStep, u.nextStepDue, uid, uid],
    );
    await syncLatestUpdate(conn, p.productId, uid);
    return insertId;
  });
  await writeAuditLog({ entityType: ENTITY.update, entityId: String(id), action: 'CREATE', changedBy: uid, after: { product: code, ...u } });
  return getProduct(code, today);
}

async function requireUpdate(id: number) {
  const r = await one<{ update_id: number; product_id: number; code: string; update_date: unknown; health: HealthCode | null; readiness_pct: number | null; summary: string; next_step: string | null; next_step_due: unknown; next_step_done_at: unknown }>(
    pool,
    `SELECT su.update_id, su.product_id, p.code, su.update_date, h.code AS health, su.readiness_pct, su.summary, su.next_step, su.next_step_due, su.next_step_done_at
       FROM pdt_status_update su JOIN pdt_product p ON p.product_id = su.product_id AND p.deleted_at IS NULL
       LEFT JOIN pdt_dropdown_value h ON h.value_id = su.health_id
      WHERE su.update_id = ? AND su.deleted_at IS NULL`,
    [id],
  );
  if (!r) throw notFound('update');
  return r;
}

/** Edit an update, or mark its next step done ({ nextStepDone: true | false }). */
export async function editUpdate(id: number, input: Body, uid: number, today = businessToday()) {
  const cur = await requireUpdate(id);
  const { product: p } = await getProduct(cur.code, today);
  const current = { updateDate: isoDate(cur.update_date), health: cur.health, readinessPct: cur.readiness_pct === null ? null : Number(cur.readiness_pct), summary: cur.summary, nextStep: cur.next_step, nextStepDue: isoDate(cur.next_step_due) };
  const u = await parseUpdate(input, p, today, current);
  const doneAt = input.nextStepDone === undefined ? isoDate(cur.next_step_done_at) : input.nextStepDone ? today : null;
  await inTransaction(async (conn) => {
    await exec(
      conn,
      'UPDATE pdt_status_update SET update_date = ?, health_id = ?, readiness_pct = ?, summary = ?, next_step = ?, next_step_due = ?, next_step_done_at = ?, updated_by = ? WHERE update_id = ?',
      [u.updateDate, await codeIdOrNull(conn, 'status', u.health), u.readinessPct, u.summary, u.nextStep, u.nextStepDue, u.nextStep ? doneAt : null, uid, id],
    );
    // Only health/readiness edits move the product; marking a step done does not.
    if (input.health !== undefined || input.readinessPct !== undefined || input.updateDate !== undefined) await syncLatestUpdate(conn, p.productId, uid);
    await syncBlockerHealth(conn, p.productId, uid, false);
  });
  await writeAuditLog({ entityType: ENTITY.update, entityId: String(id), action: 'UPDATE', changedBy: uid, before: current, after: { ...u, nextStepDoneAt: doneAt } });
  return getProduct(cur.code, today);
}

export async function deleteUpdate(id: number, uid: number, today = businessToday()) {
  const cur = await requireUpdate(id);
  await inTransaction(async (conn) => {
    await exec(conn, 'UPDATE pdt_status_update SET deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE update_id = ?', [uid, id]);
    await syncLatestUpdate(conn, cur.product_id, uid);
    await syncBlockerHealth(conn, cur.product_id, uid, false);
  });
  await writeAuditLog({ entityType: ENTITY.update, entityId: String(id), action: 'DELETE', changedBy: uid, before: cur });
  return getProduct(cur.code, today);
}

// ---------------------------------------------------------------------------------------------------------------------
// Blockers & decisions
// ---------------------------------------------------------------------------------------------------------------------

async function requireBlocker(db: Db, id: number) {
  const r = await one<BlockerDbRow & { code: string }>(
    db,
    `SELECT b.*, p.code, NULL AS updated_by_name FROM pdt_blocker b JOIN pdt_product p ON p.product_id = b.product_id AND p.deleted_at IS NULL
      WHERE b.blocker_id = ? AND b.deleted_at IS NULL`,
    [id],
  );
  if (!r) throw notFound('blocker');
  return r;
}

export async function listBlockers(filters: Filters, opts: { status?: BlockerStatus[]; kind?: BlockerKind[] } = {}, today = businessToday()) {
  const [all, blockers] = await Promise.all([loadProducts(pool, today), loadBlockers()]);
  const products = applyFilters(all, { ...filters, owners: [] });
  const byId = new Map(products.map((p) => [p.productId, p]));
  const owners = filters.owners.map((o) => o.toLowerCase());
  return blockers
    .filter((b) => byId.has(b.productId))
    .filter((b) => !opts.status?.length || opts.status.includes(b.status))
    .filter((b) => !opts.kind?.length || opts.kind.includes(b.kind))
    .filter((b) => !owners.length || owners.includes((b.ownerName ?? NOT_SET).toLowerCase()))
    .map((b) => ({ ...b, productCode: byId.get(b.productId)!.code, productName: byId.get(b.productId)!.name, overdue: (b.status === 'OPEN' || b.status === 'IN_PROGRESS') && b.dueDate < today }));
}

export async function createBlocker(input: Body, uid: number, today = businessToday()) {
  const code = text(input.productCode, 20, 'productCode', true)!;
  const { product: p } = await getProduct(code, today);
  const kind = enumOf(input.kind, BLOCKER_KINDS, 'kind');
  const title = text(input.title, 200, 'title', true)!;
  const requiredAction = text(input.requiredAction, 500, 'requiredAction', true)!;
  const owner = await ownerOf(input);
  const dueDate = dateOrNull(input.dueDate, 'dueDate');
  if (!dueDate) throw fail('dueDate.required', 'Enter the due date.', 'dueDate');
  const raisedOn = dateOrNull(input.raisedOn, 'raisedOn') ?? today;
  const status = input.status === undefined ? 'OPEN' : enumOf(input.status, ['OPEN', 'IN_PROGRESS'] as const, 'status');
  const { id, notice } = await inTransaction(async (conn) => {
    await requireProduct(conn, code, true);
    const externalId = await nextBlockerId(conn);
    const { insertId } = await exec(
      conn,
      'INSERT INTO pdt_blocker (external_id, product_id, kind, title, required_action, owner_user_id, owner_name, raised_on, due_date, status, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [externalId, p.productId, kind, title, requiredAction, owner.userId, owner.name, raisedOn, dueDate, status, uid, uid],
    );
    return { id: insertId, notice: await syncBlockerHealth(conn, p.productId, uid, false) };
  });
  const blocker = (await loadBlockers(pool, p.productId)).find((b) => b.blockerId === id)!;
  await writeAuditLog({ entityType: ENTITY.blocker, entityId: String(id), action: 'CREATE', changedBy: uid, after: { product: code, ...blocker } });
  return { blocker, ...notice };
}

export async function updateBlocker(id: number, input: Body, uid: number) {
  const cur = await requireBlocker(pool, id);
  if (cur.status === 'RESOLVED' || cur.status === 'CANCELLED') {
    // Reopening is the only change allowed on a closed item.
    if (input.status !== 'OPEN' && input.status !== 'IN_PROGRESS') throw fail('blocker.closed', 'This item is closed. Reopen it to change it.', 'status');
  }
  const kind = input.kind === undefined ? cur.kind : enumOf(input.kind, BLOCKER_KINDS, 'kind');
  const title = input.title === undefined ? cur.title : text(input.title, 200, 'title', true)!;
  const requiredAction = input.requiredAction === undefined ? cur.required_action : text(input.requiredAction, 500, 'requiredAction', true)!;
  const owner = input.ownerUserId === undefined && input.ownerName === undefined ? { userId: cur.owner_user_id, name: cur.owner_name } : await ownerOf(input);
  const dueDate = input.dueDate === undefined ? isoDate(cur.due_date) : dateOrNull(input.dueDate, 'dueDate');
  if (!dueDate) throw fail('dueDate.required', 'Enter the due date.', 'dueDate');
  // RESOLVED / CANCELLED go through /resolve (they need the note).
  const status = input.status === undefined ? cur.status : enumOf(input.status, ['OPEN', 'IN_PROGRESS'] as const, 'status');
  const reopened = status !== cur.status && (cur.status === 'RESOLVED' || cur.status === 'CANCELLED');
  const notice = await inTransaction(async (conn) => {
    const hadForced = false;
    await exec(
      conn,
      `UPDATE pdt_blocker SET kind = ?, title = ?, required_action = ?, owner_user_id = ?, owner_name = ?, due_date = ?, status = ?,
              resolution_note = IF(?, NULL, resolution_note), resolved_at = IF(?, NULL, resolved_at), updated_by = ? WHERE blocker_id = ?`,
      [kind, title, requiredAction, owner.userId, owner.name, dueDate, status, reopened ? 1 : 0, reopened ? 1 : 0, uid, id],
    );
    return syncBlockerHealth(conn, cur.product_id, uid, hadForced);
  });
  const blocker = (await loadBlockers(pool, cur.product_id)).find((b) => b.blockerId === id)!;
  await writeAuditLog({ entityType: ENTITY.blocker, entityId: String(id), action: 'UPDATE', changedBy: uid, before: toBlocker({ ...cur, updated_by_name: null }), after: blocker });
  return { blocker, ...notice };
}

/** Resolve (note required) or cancel an item. */
export async function resolveBlocker(id: number, input: Body, uid: number, today = businessToday()) {
  const cur = await requireBlocker(pool, id);
  if (cur.status === 'RESOLVED' || cur.status === 'CANCELLED') throw fail('blocker.closed', 'This item is already closed.', 'status');
  const status = enumOf(input.status ?? 'RESOLVED', ['RESOLVED', 'CANCELLED'] as const, 'status');
  const note = text(input.resolutionNote, 1000, 'resolutionNote', status === 'RESOLVED');
  const resolvedAt = input.resolvedAt === undefined ? today : dateOrNull(input.resolvedAt, 'resolvedAt');
  if (!resolvedAt) throw fail('resolvedAt.required', 'Enter the resolution date.', 'resolvedAt');
  if (resolvedAt > today) throw fail('resolvedAt.future', 'The resolution date cannot be in the future.', 'resolvedAt');
  const notice = await inTransaction(async (conn) => {
    const hadForced = false;
    await exec(conn, 'UPDATE pdt_blocker SET status = ?, resolution_note = ?, resolved_at = ?, updated_by = ? WHERE blocker_id = ?', [status, note, resolvedAt, uid, id]);
    return syncBlockerHealth(conn, cur.product_id, uid, hadForced);
  });
  const blocker = (await loadBlockers(pool, cur.product_id)).find((b) => b.blockerId === id)!;
  await writeAuditLog({ entityType: ENTITY.blocker, entityId: String(id), action: 'UPDATE', changedBy: uid, before: { status: cur.status }, after: { status, resolutionNote: note, resolvedAt } });
  return { blocker, ...notice };
}

export async function deleteBlocker(id: number, uid: number) {
  const cur = await requireBlocker(pool, id);
  const notice = await inTransaction(async (conn) => {
    const hadForced = false;
    await exec(conn, 'UPDATE pdt_blocker SET deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE blocker_id = ?', [uid, id]);
    return syncBlockerHealth(conn, cur.product_id, uid, hadForced);
  });
  await writeAuditLog({ entityType: ENTITY.blocker, entityId: String(id), action: 'DELETE', changedBy: uid, before: toBlocker({ ...cur, updated_by_name: null }) });
  return notice;
}

/** Products for the entry screen's register list (same filters as the dashboard). */
export async function listProducts(filters: Filters, today = businessToday()) {
  const [all, blockers, settings] = await Promise.all([loadProducts(pool, today), loadBlockers(), getSettings()]);
  return cards(applyFilters(all, filters), blockers, today, settings).map((p) => ({ ...p, active: isActive(p) }));
}

export { familyList };
