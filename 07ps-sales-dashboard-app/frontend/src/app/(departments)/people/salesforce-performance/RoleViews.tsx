'use client';
import React from 'react';
import { roleBadge, type HierarchyRole, type HierarchyView } from '../../../../lib/salesHierarchy';
import styles from './page.module.css';

/**
 * Chips of the Salesforce Performance page's rows (docs/sales-targets-hierarchy-model.md): the role badge, Personal and
 * Inactive. 2026-12-06: the leader block (header, Own quota / Team excl. own / Total scope cards, teams table) is gone; a
 * leader's teams are the hover of the Team column in Performance details.
 */

const monthName = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** "Ibrahim Garguom · Manager · 2 teams": next to the name wherever it appears, so a scope figure is never read as
 * personal sales. */
export function RoleBadge({ role, view }: { role: HierarchyRole | null; view?: HierarchyView }) {
  const text = roleBadge(role, view);
  return text ? <span className={styles.roleBadge} data-testid="role-badge">{text}</span> : null;
}

/** "Personal" (2026-12-01): a role holder's own Salesperson figures, under their main (scope) row. A neutral chip, so it is
 * never read as a role. */
export function PersonalChip() {
  return <span className={styles.personalChip} data-testid="personal-chip">Personal</span>;
}

/** "Left Jul 2026" (2026-12-06): a person who left the company this year. Muted, unlike the role and Personal chips;
 * they still count in every total. */
export function InactiveChip({ leftMonth }: { leftMonth?: string | null }) {
  return (
    <span className={styles.inactiveChip} data-testid="inactive-chip" title={leftMonth ? `Left the company after ${monthName(leftMonth)}` : 'Left the company'}>
      Inactive
    </span>
  );
}
