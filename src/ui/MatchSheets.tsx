import { useState } from 'react';
import { fmtDay, fmtWeekday } from '../lib/dates';
import {
  candidateRows, confirmMatch, confirmStrong, isAmbiguous, matchOf, needsMatching, rowsFor, setNoMatch, strongMatches, suggest, unmatch,
  type Suggestion,
} from '../lib/match';
import { fmt } from '../lib/money';
import { occurrences, payFor } from '../lib/schedule';
import type { AppData, MatchTarget, Transaction } from '../lib/types';
import { useApp, type Ctx } from './ctx';
import { confirmSpec } from './forms';
import { isPending, PendingTag } from './PendingTag';

const rowAmount = (t: Transaction): string => (t.amountCents > 0 ? `+${fmt(t.amountCents)}` : fmt(-t.amountCents));
const rowName = (t: Transaction): string => t.description ?? t.note ?? 'Imported row';

/** "Rent, due Dec 1" for a stored match. */
export function targetLabel(data: AppData, target: MatchTarget): string {
  if (target.type === 'bill') {
    const name = data.obligations.find((o) => o.id === target.obligationId)?.name ?? 'a bill';
    return `${name}, due ${fmtDay(target.dueDate)}`;
  }
  const label = data.streams.find((s) => s.id === target.streamId)?.label ?? 'a paycheck';
  return `${label}, dated ${fmtDay(target.datedDate)}`;
}

function SuggestionRow({ row, s }: { row: Transaction; s: Suggestion }) {
  const ctx = useApp();
  const confirm = (keepManual: boolean) => {
    ctx.update((d) => confirmMatch(d, row.id, s.target, keepManual));
    ctx.toast('Matched. It now counts once.');
  };
  return (
    <li data-suggestion={s.label}>
      <div className="item-name">{s.label}</div>
      <div className="sub">
        {s.detail}
        {s.wordHit ? ' · name matches' : ''}{s.strong ? ' · strong match' : ''} · {s.dateDiff === 0 ? 'same day' : `${s.dateDiff} ${s.dateDiff === 1 ? 'day' : 'days'} apart`}
      </div>
      <div className="btns" style={{ marginTop: 6 }}>
        {s.manualCents === undefined ? (
          <button type="button" className="btn primary" onClick={() => confirm(false)}>Confirm match</button>
        ) : (
          <>
            <button type="button" className="btn primary" onClick={() => confirm(false)}>Use imported {fmt(Math.abs(row.amountCents))}</button>
            <button type="button" className="btn" onClick={() => confirm(true)}>Keep {fmt(s.manualCents)}</button>
          </>
        )}
      </div>
    </li>
  );
}

/** The match sheet for one imported row. */
export function RowMatch({ rowId }: { rowId: string }) {
  const ctx = useApp();
  const { data } = ctx;
  const row = data.transactions.find((t) => t.id === rowId);
  if (!row) return <p className="sub">This row is no longer here.</p>;
  const match = matchOf(data, rowId);
  const list = match ? [] : suggest(data, row);
  return (
    <div data-testid="row-match">
      <p className="note">
        <strong>{rowName(row)}</strong>
        <br />
        {fmtWeekday(row.date)} · {rowAmount(row)} · imported into {row.accountNickname ?? 'the account'}
      </p>
      {match ? (
        <>
          <p className="strong">Matched to {targetLabel(data, match.target)}</p>
          <p className="sub">
            {match.keepManual
              ? 'The amount entered by hand is kept, so this row is not counted again.'
              : 'The pair counts once, at this row’s amount and date.'}
          </p>
          <button
            type="button" className="btn block" style={{ marginTop: 10 }}
            onClick={() => { ctx.update((d) => unmatch(d, rowId)); ctx.toast('Unmatched. Both count on their own again.'); }}
          >
            Unmatch
          </button>
        </>
      ) : (
        <>
          {list.length === 0 && <p className="sub">Nothing the app tracks looks like this row.</p>}
          {list.length > 0 && (
            <p className="sub strong">
              {isAmbiguous(list) ? 'More than one is close. Pick the right one:' : 'Suggested, confirm:'}
            </p>
          )}
          <ul className="list">
            {list.map((s) => <SuggestionRow key={s.label} row={row} s={s} />)}
          </ul>
          <button
            type="button" className="btn block" style={{ marginTop: 10 }}
            onClick={() => { ctx.update((d) => setNoMatch(d, rowId, !row.noMatch)); ctx.close(); }}
          >
            {row.noMatch ? 'Ask about this row again' : 'Not a match (stop asking)'}
          </button>
        </>
      )}
    </div>
  );
}

/** "Find match" for one bill due date or one payday. */
export function TargetMatch({ target }: { target: MatchTarget }) {
  const ctx = useApp();
  const { data } = ctx;
  const matched = rowsFor(data, target);
  const candidates = candidateRows(data, target);
  let status = '';
  if (target.type === 'bill') {
    const occ = occurrences(data, target.dueDate, target.dueDate).find((o) => o.obligationId === target.obligationId);
    if (occ) {
      status = occ.partlyPaidCents
        ? `Partly paid ${fmt(occ.partlyPaidCents)} of ${fmt(occ.amountCents)}`
        : occ.matchedRowIds.length > 0 ? `Paid ${fmt(occ.matchedCents)} by matched rows` : `${fmt(occ.amountCents)} ${occ.status === 'open' ? 'open item' : occ.status}`;
    }
  } else {
    const stream = data.streams.find((s) => s.id === target.streamId);
    const pay = stream && payFor(data, stream, '2000-01-01', '2100-01-01').find((p) => p.datedDate === target.datedDate);
    if (pay) status = pay.matchedRows > 0 ? `${fmt(pay.matchedCents)} matched, planned ${fmt(pay.plannedCents)}` : `Planned ${fmt(pay.plannedCents)}`;
  }
  return (
    <div data-testid="target-match">
      <p className="note"><strong>{targetLabel(data, target)}</strong><br />{status}</p>
      {matched.length > 0 && (
        <>
          <p className="sub strong">Matched rows</p>
          <ul className="list">
            {matched.map((t) => (
              <li key={t.id} className="row between" data-matched-row={t.id}>
                <div className="grow"><div className="item-name">{rowName(t)}</div><div className="sub">{fmtDay(t.date)}</div></div>
                <span className="amount">{rowAmount(t)}<PendingTag pending={isPending(t)} /></span>
                <button type="button" className="btn" onClick={() => { ctx.update((d) => unmatch(d, t.id)); ctx.toast('Unmatched'); }}>Unmatch</button>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="sub strong" style={{ marginTop: 8 }}>Imported rows that could be this</p>
      <ul className="list">
        {candidates.map(({ row, suggestion }) => (
          <li key={row.id} className="row between" data-candidate-row={row.id}>
            <div className="grow">
              <div className="item-name">{rowName(row)}</div>
              <div className="sub">{fmtDay(row.date)}{suggestion.wordHit ? ' · name matches' : ''}{suggestion.kind === 'late-fee' ? ' · may include the late fee' : suggestion.kind === 'partial' ? ' · part payment' : ''}</div>
            </div>
            <span className="amount">{rowAmount(row)}<PendingTag pending={isPending(row)} /></span>
            <button
              type="button" className="btn primary"
              onClick={() => { ctx.update((d) => confirmMatch(d, row.id, target, false)); ctx.toast('Matched'); }}
            >
              Confirm
            </button>
          </li>
        ))}
        {candidates.length === 0 && <li className="sub">No unmatched imported rows fit. Import a bank CSV first, or widen this bill’s match window in its settings.</li>}
      </ul>
    </div>
  );
}

export const openRowMatch = (ctx: Ctx, rowId: string) => ctx.openSheet('Match this row', () => <RowMatch rowId={rowId} />);
export const openTargetMatch = (ctx: Ctx, target: MatchTarget) => ctx.openSheet('Find match', () => <TargetMatch target={target} />);

/** "Needs matching (N)": imported rows that look like a bill or paycheck and may double count. */
export function NeedsMatching({ limit = 4 }: { limit?: number }) {
  const ctx = useApp();
  const [all, setAll] = useState(false);
  const pending = needsMatching(ctx.data);
  if (pending.length === 0) return null;
  const strong = new Map(strongMatches(ctx.data, pending).map((m) => [m.row.id, m.suggestion]));
  // strong matches first, so the one-tap ones are not hidden behind "See all"
  const ordered = [...pending.filter((p) => strong.has(p.row.id)), ...pending.filter((p) => !strong.has(p.row.id))];
  const shown = all ? ordered : ordered.slice(0, limit);
  const confirmAll = () =>
    ctx.openForm(confirmSpec(
      `Confirm ${strong.size} strong ${strong.size === 1 ? 'match' : 'matches'}?`,
      'Each of these bills is marked paid by its imported row. You can unmatch any of them later.',
      'Confirm and mark paid',
      () => { ctx.update(confirmStrong); ctx.toast(`${strong.size} matched and marked paid`); },
    ));
  return (
    <section className="card" data-testid="needs-matching" data-count={pending.length} data-strong={strong.size}>
      <h2>Needs matching ({pending.length})</h2>
      <p className="note">These imported rows look like a bill or paycheck already in the app. Until you confirm, both are counted.</p>
      {strong.size > 0 && (
        <>
          <button type="button" className="btn primary block" data-testid="confirm-strong" onClick={confirmAll}>
            Confirm all strong matches ({strong.size})
          </button>
          <p className="caption">Strong match: the name matches, the amount is within the bill's tolerance, and the date is within 3 days. Nothing is matched without a tap.</p>
        </>
      )}
      <ul className="list">
        {shown.map(({ row, suggestions }) => (
          <li key={row.id} className="row between" data-pending-row={row.id} data-strong={strong.has(row.id) ? 'yes' : ''} style={{ flexWrap: 'wrap' }}>
            <div className="grow">
              <div className="item-name">{rowName(row)}</div>
              <div className="sub">{fmtDay(row.date)} · looks like {(strong.get(row.id) ?? suggestions[0]).label}{suggestions.length > 1 ? ` (+${suggestions.length - 1} more)` : ''}</div>
              <div className="badges">
                {strong.has(row.id) && <span className="badge badge-paid">strong match</span>}
                <span className="badge badge-late">may double count</span>
              </div>
            </div>
            <span className="amount">{rowAmount(row)}<PendingTag pending={isPending(row)} /></span>
            <button type="button" className="btn" aria-label={`Match ${rowName(row)}`} onClick={() => openRowMatch(ctx, row.id)}>Match</button>
            {strong.has(row.id) && (
              <button
                type="button" className="btn primary block" style={{ flexBasis: '100%' }} aria-label={`Confirm and mark paid: ${rowName(row)}`}
                onClick={() => { const s = strong.get(row.id)!; ctx.update((d) => confirmMatch(d, row.id, s.target)); ctx.toast('Matched and marked paid'); }}
              >
                Confirm and mark paid
              </button>
            )}
          </li>
        ))}
      </ul>
      {pending.length > limit && (
        <button type="button" className="btn ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `See all ${pending.length}`}</button>
      )}
    </section>
  );
}
