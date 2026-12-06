'use client';
import React, { useRef } from 'react';
import { VisualInfoIcons, exportElementAsImage } from '@07ps/ui';
import type { Dashboard } from '../../lib/pdt/api';
import { vh } from '../../lib/visualHelp';
import s from './Pdt.module.css';

export type ReasonBar = Dashboard['cancelledByReason'][number];

/**
 * Cancelled by reason (2026-12-06, replaces the launch roadmap): the Cancelled card's products by the reason picked when
 * they were cancelled, one horizontal bar per reason, the most first, in the Cancelled status colour only. Hover = count,
 * share of the cancelled products and their names; click = the product list of that reason. Follows every page filter
 * (the backend computes it from the filtered set), so the bars add up to the Cancelled card.
 */
export function CancelledByReason({ bars, total, color, names, onPick, onPickAll }: {
  bars: ReasonBar[];
  /** The Cancelled card's count. */
  total: number;
  /** The Cancelled status colour (Admin › Statuses). */
  color: string;
  names: Map<string, string>;
  onPick: (bar: ReasonBar) => void;
  onPickAll: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const max = Math.max(1, ...bars.map((b) => b.count));
  const share = (n: number) => (total > 0 ? `${Math.round((n / total) * 100)}%` : '—');
  const tip = (b: ReasonBar) => {
    const list = b.codes.slice(0, 10).map((c) => names.get(c) ?? c).join(', ') + (b.codes.length > 10 ? ` +${b.codes.length - 10} more` : '');
    return `${b.label}\n${b.count} product${b.count === 1 ? '' : 's'} · ${share(b.count)} of cancelled\n${list}`;
  };
  return (
    <section className={s.card} data-testid="pdt-cancelled-by-reason" ref={ref}>
      <div className={s.cardHead}>
        <div>
          <h2 className={s.cardTitle}>
            Cancelled by reason <VisualInfoIcons title="Cancelled by reason" {...vh('productDevelopment.cancelledByReason')} size={12} />
          </h2>
          <p className={s.cardSub}>Why products were stopped. Hover a bar for its products, click to open them.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" className={`${s.badge} ${s.badgeBtn}`} onClick={onPickAll} data-testid="pdt-cancelled-all">
            CANCELLED · {total}
          </button>
          <button type="button" className={s.linkBtn} onClick={() => ref.current && void exportElementAsImage(ref.current, 'product-development-cancelled-by-reason')}>Export image</button>
        </div>
      </div>
      {bars.length === 0 ? (
        <p className={s.muted} data-testid="pdt-cancelled-empty">No cancelled products</p>
      ) : (
        <ul className={s.reasonBars} aria-label="Cancelled products by reason">
          {bars.map((b) => (
            <li key={b.reasonId ?? 'none'}>
              <button type="button" className={s.reasonBar} title={tip(b)} aria-label={tip(b).replace(/\n/g, '. ')} onClick={() => onPick(b)}
                data-testid={`pdt-reason-${b.reasonId ?? 'none'}`}>
                <span className={s.reasonLabel}>{b.label}</span>
                <span className={s.reasonTrack}>
                  <span className={s.reasonFill} style={{ width: `${(b.count / max) * 100}%`, background: color }} />
                  <span className={s.reasonCount}>{b.count}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
