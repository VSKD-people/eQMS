import { load } from '@/lib/page';
import type { ReviewDue } from '@/lib/types';
import { DOC_TYPES, REVIEW_REQUEST_DAYS } from '@veqms/domain';
import { fmtDate, qs } from '@/lib/format';
import { Chip, Empty, ReportButtons } from '@/components/ui';

export const metadata = { title: 'Reviews due' };

// Documents due for their periodic review: the report the quality lead pulls from KSTARRS today. A review this close
// to its due date raises an amendment request by itself (the daily job); the list shows which request covers it.
const WINDOWS: [string, string][] = [
  ['', 'Every open review'], ['0', 'Overdue only'], ['30', 'Overdue or due within 30 days'], ['90', 'Overdue or due within 90 days'],
  ['180', 'Overdue or due within 6 months'], ['365', 'Overdue or due within 12 months']
];

function daysText(n: number): string {
  if (n < 0) return `${-n} day${n === -1 ? '' : 's'} overdue`;
  if (n === 0) return 'Due today';
  return `In ${n} day${n === 1 ? '' : 's'}`;
}

export default async function ReviewsDuePage({ searchParams }: { searchParams: Promise<{ within?: string; type?: string }> }) {
  const sp = await searchParams;
  const within = WINDOWS.some(([v]) => v === sp.within) ? sp.within! : '';
  const type = DOC_TYPES.some((t) => t.type === sp.type) ? sp.type! : '';
  const list = await load<ReviewDue[]>(`/reviews-due${qs({ within, type })}`);
  const count = (s: ReviewDue['status']) => list.filter((r) => r.status === s).length;
  return (
    <>
      <div className="page-head"><div><h1>Reviews due</h1>
        <div className="sub">Documents due for their periodic review, soonest first · {list.length} shown · <a href="/documents">Back to documents</a></div></div>
        <ReportButtons href={`/reports/reviews-due${qs({ within, type })}`} /></div>
      <form className="toolbar" role="search" method="get">
        <label className="sr-only" htmlFor="rd-within">When</label>
        <select className="select" id="rd-within" name="within" defaultValue={within}>{WINDOWS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <label className="sr-only" htmlFor="rd-type">Type</label>
        <select className="select" id="rd-type" name="type" defaultValue={type}><option value="">All types</option>{DOC_TYPES.map((t) => <option key={t.type}>{t.type}</option>)}</select>
        <button className="btn" type="submit">Show</button>
      </form>
      <div className="grid-4 mb-16">
        <div className="card kpi"><div className="kpi-label">Overdue</div><div className="kpi-value">{count('Overdue')}</div></div>
        <div className="card kpi"><div className="kpi-label">Due within {REVIEW_REQUEST_DAYS} days</div><div className="kpi-value">{count('Due soon')}</div></div>
        <div className="card kpi"><div className="kpi-label">Later</div><div className="kpi-value">{count('Upcoming')}</div></div>
        <div className="card kpi"><div className="kpi-label">Without a request</div><div className="kpi-value">{list.filter((r) => !r.amendment).length}</div></div>
      </div>
      {list.length ? (
        <div className="table-wrap"><table className="t"><caption className="sr-only">Documents due for review</caption>
          <thead><tr><th scope="col">Document</th><th scope="col">Type</th><th scope="col">Owner</th><th scope="col">Effective</th><th scope="col">Review due</th><th scope="col">Amendment request</th></tr></thead>
          <tbody>{list.map((r) => (
            <tr key={r.id}>
              <td className="id"><a href={`/documents/${encodeURIComponent(r.document.number)}`}>{r.document.number}</a><div className="small muted">{r.document.title}</div></td>
              <td className="small">{r.document.docType}</td>
              <td className="small">{r.owner.name}{r.owningGroup ? <div className="muted">{r.owningGroup}</div> : null}</td>
              <td className="small">{r.effectiveVersion ? `v${r.effectiveVersion}` : '—'}{r.issuedAt ? <div className="muted">issued {fmtDate(r.issuedAt)}</div> : null}</td>
              <td>{fmtDate(r.dueAt)}<div><Chip text={daysText(r.daysLeft)} cls={r.status === 'Overdue' ? 'chip-overdue' : r.status === 'Due soon' ? 'chip-due' : 'chip-outline'} /></div>
                <div className="small muted">{r.number}</div>
                {r.laterReview ? <div className="small muted">Set for an earlier version; {r.laterReview} is the current version’s review</div> : null}</td>
              <td>{r.amendment ? <><a href={`/amendments/${r.amendment.id}`}><b>{r.amendment.number}</b></a> <Chip text={r.amendment.state} />
                  {!r.amendment.forReview ? <div className="small muted">Open request on this document</div> : null}</>
                : <span className="small muted">None yet{r.status !== 'Upcoming' ? '' : `: one is raised ${REVIEW_REQUEST_DAYS} days before`} · <a href={`/documents/${encodeURIComponent(r.document.number)}#request-amendment`}>Request one</a></span>}</td>
            </tr>
          ))}</tbody></table></div>
      ) : <Empty title="No reviews due" text={within || type ? 'Nothing matches these filters. Choose “Every open review” to see them all.' : 'No document has an open periodic review. One is set when a version becomes Effective.'} />}
      <p className="small muted mt-16">The review period is set per document type in Administration, Settings (work instructions 24 months, everything else 12, to confirm). {REVIEW_REQUEST_DAYS} days before a review is due, the daily job raises an amendment request for it, unless the document already has an open one; approve it to start a new version, or reject it with a note if nothing needs to change. Recording the review’s own outcome comes with the review screens (Phase 2).</p>
    </>
  );
}
