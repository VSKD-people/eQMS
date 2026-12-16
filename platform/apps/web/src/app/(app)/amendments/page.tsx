import { load } from '@/lib/page';
import type { Amendment } from '@/lib/types';
import { fmtDate, qs } from '@/lib/format';
import { Chip, Empty, Notice, Tabs } from '@/components/ui';

export const metadata = { title: 'Amendment requests' };

const VIEWS: [string, string, string][] = [['open', 'Open', 'Requested,In progress'], ['completed', 'Completed', 'Completed'], ['rejected', 'Rejected or withdrawn', 'Rejected,Withdrawn'], ['all', 'All', '']];

export default async function AmendmentsPage({ searchParams }: { searchParams: Promise<{ tab?: string; document?: string; ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const view = VIEWS.find(([v]) => v === sp.tab) ?? VIEWS[0]!;
  const document = /^[A-Z]{2,5}-\d{1,6}$/.test(sp.document ?? '') ? sp.document! : '';
  const list = await load<Amendment[]>(`/amendments${qs({ state: view[2], document })}`);
  const toDecide = list.filter((a) => a.can?.decide).length;
  return (
    <>
      <div className="page-head"><div><h1>Amendment requests</h1>
        <div className="sub">Requests to change a controlled document. A Quality Manager or the document’s owner approves or rejects each one; an approved request starts the new version.</div></div></div>
      <Tabs base="/amendments" current={view[0]} tabs={VIEWS.map(([v, l]) => [v, l] as [string, string])} extra={document ? `&document=${document}` : undefined} />
      <Notice ok={sp.ok} err={sp.err} />
      {document ? <p className="small mb-8">Showing requests for {document}. <a href={`/amendments${qs({ tab: view[0] })}`}>Show every document</a></p> : null}
      {toDecide ? <div className="callout mb-16" role="status"><strong>{toDecide} waiting for your decision.</strong> Open a request to approve or reject it.</div> : null}
      {list.length ? (
        <div className="table-wrap"><table className="t"><caption className="sr-only">Amendment requests</caption>
          <thead><tr><th scope="col">Request</th><th scope="col">Document</th><th scope="col">Reason</th><th scope="col">Priority</th><th scope="col">Raised</th><th scope="col">Target</th><th scope="col">State</th></tr></thead>
          <tbody>{list.map((a) => (
            <tr key={a.id}>
              <td><a href={`/amendments/${a.id}`}><b>{a.number}</b></a><div className="small muted">{a.description.length > 90 ? a.description.slice(0, 90) + '…' : a.description}</div></td>
              <td><a href={`/documents/${encodeURIComponent(a.document.number)}`}>{a.document.number}</a> v{a.versionAtRequest}<div className="small muted">{a.document.title}</div></td>
              <td className="small">{a.reason}<div className="muted">{a.size}</div></td>
              <td>{a.priority === 1 ? <Chip text="Priority 1" cls="chip-overdue" /> : <Chip text="Priority 2" cls="chip-outline" />}</td>
              <td className="small">{fmtDate(a.raisedAt)}<div className="muted">{a.raisedBy.name}</div></td>
              <td>{fmtDate(a.targetAt)}{a.overdue ? <div><Chip text="Overdue" cls="chip-overdue" /></div> : null}</td>
              <td><Chip text={a.state} />{a.newVersion ? <div className="small muted">v{a.newVersion} · {a.versionState}</div> : null}{a.can?.decide ? <div className="small"><a href={`/amendments/${a.id}`}>Decide</a></div> : null}</td>
            </tr>
          ))}</tbody></table></div>
      ) : <Empty title="No requests here" text="Raise a request from the document it’s about: Documents, open the document, then Request an amendment." />}
      <p className="small muted mt-16">Priority 1 requests have a short target and priority 2 a longer one (set in Administration, Settings). A periodic review that falls due raises a request by itself; see <a href="/documents/reviews">Reviews due</a>. If a new version becomes Effective before anyone decides on that request, the review closes and the request is withdrawn.</p>
    </>
  );
}
