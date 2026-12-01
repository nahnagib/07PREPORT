'use client';
import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Network } from 'lucide-react';
import { Card } from '@07ps/ui';
import { formatCompactCurrency, formatCurrency, formatPercent } from '../../../../lib/format';
import {
  children, roleBadge, visibleMembers, type Crumb, type HierarchyLevelView, type HierarchyRole, type HierarchyTeam,
  type HierarchyView, type ScopeFigures,
} from '../../../../lib/salesHierarchy';
import { STATUS_COLOR, type PeopleStatus } from '../../../../lib/salesPeoplePerformance';
import styles from './page.module.css';

/**
 * Role views of the Salesforce Performance page (2026-11-29, docs/sales-targets-hierarchy-model.md): the Personal |
 * As Manager toggle with the role badge, the Own quota / Team excl. own / Total scope cards, the team -> salesperson
 * breakdown and the Director -> Manager -> Team Leader -> Team -> Salesperson breadcrumb.
 */

const compact = (v: number | null | undefined) => (v == null ? '—' : formatCompactCurrency(v));
const pct = (v: number | null | undefined) => formatPercent(v ?? null) ?? '—';
const monthName = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

function TierPill({ status, label }: { status: ScopeFigures['status']; label: (s: PeopleStatus) => string }) {
  if (status === 'no_target') return <span className={styles.muted}>No target</span>;
  return (
    <span className={styles.pill} style={{ '--status': STATUS_COLOR[status] } as React.CSSProperties}>
      <span className={styles.dot} aria-hidden />{label(status)}
    </span>
  );
}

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

/** Name, role badge and the segmented toggle (Personal | As Team Leader | As Manager | As Director). */
export function RoleHeader({ role, view, options, onViewChange, onClear, statusLabel, personal }: {
  role: HierarchyRole; view: HierarchyView; options: { value: HierarchyView; label: string }[];
  onViewChange: (v: HierarchyView) => void; onClear: () => void; statusLabel: (s: PeopleStatus) => string;
  /** The person's own tier, shown in the Personal view. */
  personal?: ScopeFigures['status'] | null;
}) {
  return (
    <Card className={styles.banner} role="status" data-testid="role-header">
      <strong dir="auto">{role.name}</strong>
      <RoleBadge role={role} view={view === 'personal' ? undefined : view} />
      {view === 'personal' && <PersonalChip />}
      <div role="radiogroup" aria-label={`View of ${role.name}`} className={styles.viewToggle}>
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={view === o.value}
            className={styles.viewOption} onClick={() => onViewChange(o.value)}>{o.label}</button>
        ))}
      </div>
      {view === 'personal' && personal && <TierPill status={personal} label={statusLabel} />}
      <span className={styles.muted}>
        {view === 'personal' ? 'Own Salesperson targets and own sales.' : 'Every team in this role: their Salesperson targets and sales.'}
      </span>
      <button type="button" className={styles.linkButton} onClick={onClear}>Show everyone</button>
    </Card>
  );
}

function FigureCard({ title, figures, note, testId }: { title: string; figures: ScopeFigures; note: string; testId: string }) {
  return (
    <Card role="region" aria-label={title} className={styles.statusCard} data-testid={testId}
      style={{ '--status': 'var(--ps-color-accent)', borderInlineStart: '4px solid var(--ps-color-accent)' } as React.CSSProperties}>
      <span className={styles.cardTitle}>{title}</span>
      <div className={styles.cardValue} title={formatCurrency(figures.actual)}>{compact(figures.actual)}</div>
      <span className={styles.personFigures} title={`${formatCurrency(figures.actual)} of ${formatCurrency(figures.target)}`}>
        {pct(figures.achievement)} <span className={styles.muted}>of YTD target {compact(figures.target)}</span>
      </span>
      <span className={styles.muted}>Full year {compact(figures.fullYearTarget)} · {note}</span>
    </Card>
  );
}

/** The scope of one role level: the three cards, the tier and the teams (click a team for its salespeople). */
export function RoleScope({ role, view, anchorDate, statusLabel, onPickPerson, onPickTeam }: {
  role: HierarchyRole; view: HierarchyLevelView; anchorDate: string; statusLabel: (s: PeopleStatus) => string;
  onPickPerson: (key: number) => void; onPickTeam: (teamKey: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section aria-label={`${role.name} as ${view.level === 'Any' ? 'all roles' : view.level}`} className={styles.section} data-testid="role-scope">
      <div className={styles.sectionHeader}>
        <div className={styles.sectionTitle}><h2>{view.level === 'Any' ? 'All roles' : `As ${view.level}`} · YTD 1 Jan – {anchorDate}</h2></div>
        <div className={styles.sectionActions}>
          <span className={styles.muted}>Scope tier</span><TierPill status={view.scope.status} label={statusLabel} />
        </div>
      </div>
      <div className={styles.roleCards}>
        <FigureCard title="Own quota" figures={view.own} note="own Salesperson rows" testId="card-own" />
        <FigureCard title="Team excl. own" figures={view.teamExclOwn} note="the rest of the teams" testId="card-team" />
        <FigureCard title="Total scope" figures={view.scope} note={`${view.teamCount} ${view.teamCount === 1 ? 'team' : 'teams'}, own quota included once`}
          testId="card-scope" />
      </div>
      <Card>
        <table className={styles.teamTable} aria-label="Teams in scope">
          <thead>
            <tr><th>Team</th><th>Team Leader</th><th>Reports to {role.name}</th><th>Actual (YTD)</th><th>YTD target</th>
              <th>Achievement</th><th>Tier</th></tr>
          </thead>
          <tbody>
            {view.teams.map((t) => <TeamRows key={t.teamKey} team={t} open={open === t.teamKey} anchorDate={anchorDate}
              statusLabel={statusLabel} onToggle={() => setOpen((o) => (o === t.teamKey ? null : t.teamKey))}
              onPickPerson={onPickPerson} onPickTeam={onPickTeam} />)}
          </tbody>
        </table>
      </Card>
    </section>
  );
}

function TeamRows({ team, open, anchorDate, statusLabel, onToggle, onPickPerson, onPickTeam }: {
  team: HierarchyTeam; open: boolean; anchorDate: string; statusLabel: (s: PeopleStatus) => string;
  onToggle: () => void; onPickPerson: (key: number) => void; onPickTeam: (teamKey: string) => void;
}) {
  const members = visibleMembers(team, anchorDate);
  return (
    <>
      <tr className={styles.teamRow} data-testid={`team-${team.teamKey}`}>
        <td>
          <button type="button" className={styles.linkButton} aria-expanded={open} onClick={onToggle}
            aria-label={`${open ? 'Hide' : 'Show'} the salespeople of ${team.teamName}`}>
            {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          </button>
          <button type="button" className={styles.linkButton} dir="auto" onClick={() => onPickTeam(team.teamKey)}>{team.teamName}</button>
        </td>
        <td dir="auto">{team.leaderName ?? <span className={styles.muted}>No leader</span>}</td>
        <td>{team.isDirect ? 'Directly' : <span className={styles.muted}>via {team.leaderName ? 'Team Leader' : 'Manager'}</span>}</td>
        <td title={formatCurrency(team.actual)}>{compact(team.actual)}</td>
        <td title={formatCurrency(team.target)}>{compact(team.target)}</td>
        <td>{pct(team.achievement)}</td>
        <td><TierPill status={team.status} label={statusLabel} /></td>
      </tr>
      {open && members.map((m) => (
        <tr key={m.key} className={styles.memberRow} data-testid={`member-${m.key}`}>
          <td colSpan={3}>
            <button type="button" className={styles.linkButton} dir="auto" onClick={() => onPickPerson(m.key)}>{m.name}</button>
            {m.leftMonth && <span className={styles.muted}> · Left {monthName(m.leftMonth)}</span>}
          </td>
          <td title={formatCurrency(m.actual)}>{compact(m.actual)}</td>
          <td title={formatCurrency(m.target)}>{compact(m.target)}</td>
          <td>{pct(m.achievement)}</td>
          <td><TierPill status={m.status} label={statusLabel} /></td>
        </tr>
      ))}
      {open && !members.length && <tr className={styles.memberRow}><td colSpan={7} className={styles.muted}>No salespeople listed</td></tr>}
    </>
  );
}

/** Director -> Manager -> Team Leader -> Team -> Salesperson: the path of what is on screen, and the next level down. */
export function HierarchyNav({ crumbs, hierarchy, anchorDate, onPick }: {
  crumbs: Crumb[]; hierarchy: Parameters<typeof children>[0]; anchorDate: string; onPick: (crumb: Crumb | null) => void;
}) {
  const last = crumbs.at(-1) ?? null;
  const next = children(hierarchy, last, anchorDate);
  if (!crumbs.length && !next.length) return null;
  return (
    <nav aria-label="Sales hierarchy" className={styles.crumbs} data-testid="hierarchy-nav">
      <Network size={14} aria-hidden />
      <button type="button" className={styles.crumb} onClick={() => onPick(null)} aria-current={!crumbs.length || undefined}>Everyone</button>
      {crumbs.map((c, i) => (
        <React.Fragment key={`${c.kind}-${c.personKey ?? c.teamKey}`}>
          <ChevronRight size={12} aria-hidden />
          <button type="button" className={styles.crumb} onClick={() => onPick(c)} aria-current={i === crumbs.length - 1 || undefined}
            dir="auto"><span className={styles.muted}>{c.kind}</span> {c.label}</button>
        </React.Fragment>
      ))}
      {next.length > 0 && (
        <span className={styles.crumbChildren}>
          {next.map((c) => (
            <button key={`${c.kind}-${c.personKey ?? c.teamKey}`} type="button" className={styles.crumbChild} onClick={() => onPick(c)} dir="auto">
              <span className={styles.muted}>{c.kind}</span> {c.label}
            </button>
          ))}
        </span>
      )}
    </nav>
  );
}
