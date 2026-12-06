'use client';
import React, { useEffect, useState } from 'react';
import { Button, Card, ErrorState, LoadingSkeleton } from '@07ps/ui';
import { useAuth } from '../../lib/AuthProvider';
import { apiFieldError, usePdp } from '../../lib/pdp/hooks';
import Link from 'next/link';
import { BASE } from '../../lib/pdp/api';
import { TRACKER, trackerCall, type DropdownValue, type Settings } from '../../lib/pdt/api';
import s from './Pdt.module.css';

/** The admin lists (2026-12-01): stages, statuses, families, brands and (2026-12-06) cancellation reasons can be added;
 * priority is fixed. */
const LISTS: [DropdownValue['list_key'], string, string][] = [
  ['stage', 'Stages', 'Ordered; the Launched stage stays last. The number of active stages is N of the automatic status (each stage gets an equal share of the time from start date to target launch). A new stage goes before Launched. Deactivating a stage in use asks where to move its products.'],
  ['status', 'Statuses', 'On Track and At Risk come from the automatic rule; Blocked, Cancelled and any status you add are set by hand (Admin / Data editor). The four built-in statuses cannot be deleted. "Need attention" = counted in the Need attention card.'],
  ['family', 'Product families', 'Add, rename, describe, deactivate. A family used by a product cannot be deleted. The Excel import also adds the families of its Lists sheet.'],
  ['brand', 'Brands', 'The Brand drop-down of the product form and the Excel import check. Renaming a brand renames it on its products. A brand in use cannot be deleted.'],
  ['cancel_reason', 'Cancellation reasons', 'The reason picked (required) when a product is set to Cancelled, and the bars of "Cancelled by reason". Add, rename, reorder (Order), deactivate. A deactivated reason stays on the products that have it but cannot be picked again. "Other" is built in: the Excel import puts unknown reasons there.'],
  ['priority', 'Priorities', 'Fixed list: rename and recolour.'],
];
const ADDABLE: readonly DropdownValue['list_key'][] = ['stage', 'status', 'family', 'brand', 'cancel_reason'];
const NOUN: Partial<Record<DropdownValue['list_key'], string>> = { stage: 'stage', status: 'status', family: 'family', brand: 'brand', cancel_reason: 'reason' };
/** Lists without a colour of their own (the reasons share the Cancelled colour in the chart). */
const NO_COLOUR: readonly DropdownValue['list_key'][] = ['cancel_reason'];

const SETTING_FIELDS: [keyof Settings, string, string][] = [
  ['staleDays', 'Stale after (days without an update)', '"No update" marker on the pipeline and the follow-up board.'],
  ['upcomingWindowDays', 'Upcoming launches window (days)', 'The "Launches in next N days" card.'],
  ['followupDueSoonDays', 'Blockers due soon (days)', 'Follow-up board: items due within this many days.'],
  ['launchSoonDays', 'Launch soon (days)', 'Follow-up board: launches within this many days…'],
  ['launchSoonMinReadiness', '…below readiness (%)', '…with readiness below this.'],
];

/**
 * Admin → Product Development Settings (Admin role only, backend requireAdminRole): the tracker's drop-down lists and
 * follow-up settings, in the Kaizen Dropdowns style.
 */
export function TrackerSettings() {
  const { token } = useAuth();
  const [revision, setRevision] = useState(0);
  const data = usePdp<{ rows: DropdownValue[]; settings: Settings }>(`${TRACKER}/admin/dropdowns`, revision);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const reload = () => setRevision((n) => n + 1);

  const act = async (fn: () => Promise<unknown>, done = 'Saved.') => {
    setError(null);
    setSaved(null);
    try {
      await fn();
      setSaved(done);
      reload();
      return true;
    } catch (err) {
      setError(apiFieldError(err).message);
      return false;
    }
  };

  if (data.error) return <ErrorState message={data.error} onRetry={data.retry} />;
  if (!data.data) return <LoadingSkeleton variant="table" />;
  const rows = data.data.rows;

  return (
    <div className={s.stack} data-testid="pdt-settings">
      <div>
        <h2 className={s.cardTitle}>Product Development Plan settings</h2>
        <p className={s.cardSub}>The lists and follow-up rules behind the Product Development Plan dashboard and its data entry.</p>
        <p className={s.cardSub}>
          R&amp;D gate screens (TIKA gate module, Admin only):{' '}
          <Link className={s.linkBtn} href={`${BASE}/tree`}>Open the product tree →</Link>
        </p>
      </div>
      {error && <div className={s.error} role="alert">{error}</div>}
      {saved && <div className={s.badge} role="status" style={{ padding: '8px 10px', fontSize: 13, width: 'fit-content' }}>{saved}</div>}

      <SettingsCard settings={data.data.settings} onSave={(v) => act(() => trackerCall(`/admin/settings`, token, 'PUT', v), 'Settings saved.')} />

      {LISTS.map(([key, title, help]) => (
        <Card key={key} data-testid={`pdt-list-${key}`}>
          <h3 className={s.cardTitle} style={{ fontSize: 15 }}>{title}</h3>
          <p className={s.cardSub} style={{ marginBottom: 12 }}>{help}</p>
          <div className={s.tableWrap} style={{ margin: 0 }}>
            <table className={s.table}>
              <thead><tr><th>Label</th>{key === 'family' && <th>Description</th>}{!NO_COLOUR.includes(key) && <th>Colour</th>}<th>Order</th>{key === 'status' && <th>Need attention</th>}{key !== 'priority' && <th>Active</th>}<th>Used by</th><th /></tr></thead>
              <tbody>
                {rows.filter((r) => r.list_key === key).sort((a, b) => a.sort_order - b.sort_order).map((r) => (
                  <ValueRow key={r.value_id} row={r} stages={rows.filter((x) => x.list_key === 'stage' && x.is_active && x.value_id !== r.value_id)}
                    onSave={(patch) => act(() => trackerCall(`/admin/dropdowns/${r.value_id}`, token, 'PATCH', patch))}
                    onDelete={ADDABLE.includes(key) && !r.is_builtin ? () => act(() => trackerCall(`/admin/dropdowns/${r.value_id}`, token, 'DELETE'), 'Deleted.') : undefined} />
                ))}
              </tbody>
            </table>
          </div>
          {ADDABLE.includes(key) && (
            <NewCategory noun={NOUN[key] ?? 'value'} withNeedAttention={key === 'status'} withColour={!NO_COLOUR.includes(key)}
              onAdd={(label, color, countsNeedAttention) => act(() => trackerCall('/admin/dropdowns', token, 'POST', { listKey: key, label, color, countsNeedAttention }), `${title.replace(/s$/, '')} added.`)} />
          )}
        </Card>
      ))}
    </div>
  );
}

function SettingsCard({ settings, onSave }: { settings: Settings; onSave: (v: Settings) => Promise<boolean> }) {
  const [v, setV] = useState<Record<keyof Settings, string>>(() => Object.fromEntries(Object.entries(settings).map(([k, x]) => [k, String(x)])) as Record<keyof Settings, string>);
  useEffect(() => setV(Object.fromEntries(Object.entries(settings).map(([k, x]) => [k, String(x)])) as Record<keyof Settings, string>), [settings]);
  return (
    <Card>
      <h3 className={s.cardTitle} style={{ fontSize: 15, marginBottom: 12 }}>Follow-up settings</h3>
      <form className={s.form} onSubmit={(e) => { e.preventDefault(); void onSave(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Number(x)])) as unknown as Settings); }}>
        {SETTING_FIELDS.map(([k, label, hint]) => (
          <div key={k}>
            <label className={s.fieldLabel} htmlFor={`pdt-set-${k}`}>{label}</label>
            <input id={`pdt-set-${k}`} className={s.input} type="number" min={0} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
            <div className={s.muted}>{hint}</div>
          </div>
        ))}
        <div className={s.formActions}><Button type="submit">Save settings</Button></div>
      </form>
    </Card>
  );
}

function ValueRow({ row, stages, onSave, onDelete }: { row: DropdownValue; stages: DropdownValue[]; onSave: (p: Record<string, unknown>) => Promise<boolean>; onDelete?: () => Promise<boolean> }) {
  // deactivating a stage in use: where do its products go?
  const [moving, setMoving] = useState(false);
  const [moveTo, setMoveTo] = useState('');
  const ruleStatus = row.list_key === 'status' && ['ON_TRACK', 'AT_RISK'].includes(row.code ?? '');
  const otherReason = row.list_key === 'cancel_reason' && row.code === 'OTHER';
  const locked = ruleStatus || otherReason || (row.list_key === 'stage' && Boolean(row.is_launch_stage));
  const withColour = !NO_COLOUR.includes(row.list_key);
  const toggleActive = (on: boolean) => {
    if (!on && row.list_key === 'stage' && (row.usage_count ?? 0) > 0) { setMoving(true); return; }
    void onSave({ isActive: on });
  };
  const [label, setLabel] = useState(row.label);
  const [color, setColor] = useState(row.color);
  const [order, setOrder] = useState(String(row.sort_order));
  const [description, setDescription] = useState(row.description ?? '');
  const isFamily = row.list_key === 'family';
  const dirty = label !== row.label || color.toLowerCase() !== row.color.toLowerCase() || order !== String(row.sort_order) || (isFamily && description !== (row.description ?? ''));
  return (
    <tr>
      <td><input className={s.input} aria-label="Label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={100} /></td>
      {isFamily && (
        <td style={{ minWidth: 260 }}><input className={s.input} aria-label="Description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} /></td>
      )}
      {withColour && <td><input className={s.swatchInput} aria-label="Colour" type="color" value={color} onChange={(e) => setColor(e.target.value)} /></td>}
      <td style={{ width: 90 }}><input className={s.input} aria-label="Order" type="number" value={order} onChange={(e) => setOrder(e.target.value)} /></td>
      {row.list_key === 'status' && (
        <td><input type="checkbox" aria-label="Counts in Need attention" checked={Boolean(row.counts_need_attention)} disabled={ruleStatus} onChange={(e) => void onSave({ countsNeedAttention: e.target.checked })} /></td>
      )}
      {row.list_key !== 'priority' && (
        <td>
          <input type="checkbox" aria-label="Active" checked={Boolean(row.is_active)} disabled={locked} onChange={(e) => toggleActive(e.target.checked)} />
          {row.is_launch_stage ? <span className={s.muted}> Launched stage</span> : null}
          {otherReason ? <span className={s.muted}> Built in</span> : null}
          {moving && (
            <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', marginInlineStart: 6 }} data-testid="pdt-stage-move">
              <select className={s.select} aria-label={`Move the products of ${row.label} to`} value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                <option value="">Move {row.usage_count} product(s) to…</option>
                {stages.map((x) => <option key={x.value_id} value={x.value_id}>{x.label}</option>)}
              </select>
              <Button variant="secondary" disabled={!moveTo} onClick={async () => { if (await onSave({ isActive: false, moveTo: Number(moveTo) })) setMoving(false); }}>Deactivate</Button>
              <Button variant="ghost" onClick={() => setMoving(false)}>Cancel</Button>
            </span>
          )}
        </td>
      )}
      <td className={s.muted}>{row.usage_count ?? 0} product{row.usage_count === 1 ? '' : 's'}</td>
      <td style={{ whiteSpace: 'nowrap', textAlign: 'end' }}>
        <Button variant="secondary" disabled={!dirty} onClick={() => void onSave({ label, color, sortOrder: Number(order), ...(isFamily ? { description } : {}) })}>Save</Button>{' '}
        {onDelete && <Button variant="ghost" disabled={(row.usage_count ?? 0) > 0} onClick={() => void onDelete()}>Delete</Button>}
      </td>
    </tr>
  );
}

function NewCategory({ noun, withNeedAttention, withColour = true, onAdd }: { noun: string; withNeedAttention?: boolean; withColour?: boolean; onAdd: (label: string, color: string, countsNeedAttention: boolean) => Promise<boolean> }) {
  const [label, setLabel] = useState('');
  const [color, setColor] = useState('#8a94a6');
  const [need, setNeed] = useState(false);
  return (
    <form style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center', flexWrap: 'wrap' }} onSubmit={async (e) => { e.preventDefault(); if (await onAdd(label, color, need)) setLabel(''); }}>
      <input className={s.input} style={{ maxWidth: 260 }} aria-label={`New ${noun}`} placeholder={`New ${noun}`} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={100} />
      {withColour && <input className={s.swatchInput} aria-label="Colour" type="color" value={color} onChange={(e) => setColor(e.target.value)} />}
      {withNeedAttention && <label className={s.muted}><input type="checkbox" checked={need} onChange={(e) => setNeed(e.target.checked)} /> Counts in Need attention</label>}
      <Button type="submit" disabled={!label.trim()}>Add</Button>
    </form>
  );
}
