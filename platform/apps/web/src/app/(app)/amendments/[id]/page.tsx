import { getMe, has, load, loadOrNull } from '@/lib/page';
import type { Amendment, UserRow } from '@/lib/types';
import { fmtDate, fmtUtc } from '@/lib/format';
import { Chip, Notice, Stepper } from '@/components/ui';
import { decideAmendment } from '../actions';

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; err?: string }> };

export async function generateMetadata() { return { title: 'Amendment request' }; }

export default async function AmendmentPage({ params, searchParams }: Props) {
  const { id } = await params;
  const sp = await searchParams;
  const [a, me] = await Promise.all([load<Amendment>(`/amendments/${encodeURIComponent(id)}`), getMe()]);
  // People who can make the change (active, not read-only) and review it.
  const users = a.can?.decide ? ((await loadOrNull<UserRow[]>('/users')) ?? []).filter((u) => u.status === 'active') : [];
  const writers = users.filter((u) => !(u.roles.length === 1 && u.roles[0] === 'auditor'));
  const steps = a.state === 'Rejected' || a.state === 'Withdrawn' ? ['Requested', a.state] : ['Requested', 'In progress', 'Completed'];
  return (
    <>
      <nav className="breadcrumb" aria-label="Breadcrumb"><a href="/amendments">Amendment requests</a><span>/</span><span>{a.number}</span></nav>
      <div className="page-head"><div style={{ minWidth: 0 }}>
        <div className="record-meta"><span>Amendment request · {a.number}</span>{a.priority === 1 ? <Chip text="Priority 1" cls="chip-overdue" /> : <Chip text="Priority 2" cls="chip-outline" />}<span className="chip chip-outline">{a.size}</span>{a.overdue ? <Chip text="Overdue" cls="chip-overdue" /> : null}</div>
        <h1><a href={`/documents/${encodeURIComponent(a.document.number)}`}>{a.document.number}</a> {a.document.title}</h1>
      </div></div>
      <Notice ok={sp.ok} err={sp.err} />
      <div className="card mb-16"><Stepper states={steps} current={a.state} /></div>
      <div className="split">
        <div style={{ minWidth: 0 }} className="stack">
          <div className="card card-pad"><div className="label mb-8">What’s asked</div>
            <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}>{a.description}</p>
            <p className="small muted" style={{ marginBottom: 0 }}>{a.reason} · raised by {a.raisedBy.name} on {fmtDate(a.raisedAt)} against v{a.versionAtRequest} · target {fmtDate(a.targetAt)}</p>
          </div>
          {a.decidedAt ? (
            <div className="card card-pad"><div className="label mb-8">Decision</div>
              <p style={{ marginTop: 0 }}><b>{a.state === 'Rejected' ? 'Rejected' : 'Approved'}</b> by {a.decidedBy?.name} · {fmtUtc(a.decidedAt)}</p>
              {a.decisionNote ? <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{a.decisionNote}</p> : null}
              {a.taskOwner ? <p className="small" style={{ marginBottom: 0 }}>{a.taskOwner.name} makes the change{a.reviewer ? `; ${a.reviewer.name} reviews it` : ''}.
                {a.newVersion ? <> New version: <a href={`/documents/${encodeURIComponent(a.document.number)}`}>v{a.newVersion}</a> ({a.versionState}).</> : null}</p> : null}
              {a.completedAt ? <p className="small muted" style={{ marginBottom: 0 }}>Completed {fmtUtc(a.completedAt)}: the new version is Effective.</p> : null}
            </div>) : null}
          {a.withdrawnAt ? (
            <div className="card card-pad"><div className="label mb-8">Withdrawn</div>
              <p style={{ marginTop: 0 }}><b>Withdrawn</b> by the system · {fmtUtc(a.withdrawnAt)}</p>
              {a.decisionNote ? <p className="small" style={{ whiteSpace: 'pre-wrap', marginBottom: 0 }}>{a.decisionNote}</p> : null}
            </div>) : null}
          {a.can?.decide ? (
            <form action={decideAmendment.bind(null, a.id)} className="card card-pad stack">
              <div className="label">Your decision</div>
              <fieldset><legend className="sr-only">Decision</legend>
                <label className="check"><input type="radio" name="decision" value="approve" defaultChecked /> Approve: start a {a.size.toLowerCase()} version now</label>
                <label className="check"><input type="radio" name="decision" value="reject" /> Reject (a note is required)</label></fieldset>
              <div className="form-grid">
                <div className="field"><label htmlFor="to">Who makes the change (if approved)</label>
                  <select className="select" id="to" name="taskOwnerId" defaultValue=""><option value="">Choose a person</option>{writers.map((u) => <option key={u.id} value={u.id}>{u.name}{u.jobTitle ? ` · ${u.jobTitle}` : ''}</option>)}</select></div>
                <div className="field"><label htmlFor="rv">Who reviews it (optional)</label>
                  <select className="select" id="rv" name="reviewerId" defaultValue=""><option value="">Choose at submit</option>{writers.filter((u) => u.roles.includes('reviewer') || u.roles.includes('author')).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
              </div>
              <div className="field"><label htmlFor="dn">Note (required to reject)</label><textarea className="textarea" id="dn" name="note" placeholder="For example: agreed at the team meeting; or why no change is needed." /></div>
              <div><button className="btn btn-primary" type="submit">Record decision</button></div>
              <p className="small muted" style={{ margin: 0 }}>Your decision is recorded in VeQMS with your name and the time, and the person who raised it is told. It isn’t a signature: the new version is signed in Adobe Sign once it has been reviewed and approved.</p>
            </form>) : a.state === 'Requested' ? (
            <div className="callout"><strong>Waiting for a decision</strong> from the document’s owner or a Quality Manager.{me.user.id === a.raisedBy.id ? ' You’ll be told when it’s decided.' : ''}</div>) : null}
        </div>
        <aside className="context" aria-label="Request details">
          <div className="card ctx-card"><span className="label">Details</span><dl className="dl">
            <div><dt>State</dt><dd><Chip text={a.state} /></dd></div>
            <div><dt>Document</dt><dd><a href={`/documents/${encodeURIComponent(a.document.number)}`}>{a.document.number}</a> v{a.versionAtRequest}</dd></div>
            <div><dt>Reason</dt><dd>{a.reason}</dd></div><div><dt>Size</dt><dd>{a.size}</dd></div>
            <div><dt>Priority</dt><dd>{a.priority}</dd></div><div><dt>Target</dt><dd>{fmtDate(a.targetAt)}</dd></div>
            <div><dt>Raised by</dt><dd>{a.raisedBy.name}</dd></div>
            {a.taskOwner ? <div><dt>Making the change</dt><dd>{a.taskOwner.name}</dd></div> : null}
            {a.reviewer ? <div><dt>Reviewer</dt><dd>{a.reviewer.name}</dd></div> : null}
          </dl></div>
          {has(me, 'audit.read') ? <div className="card ctx-card"><span className="label">Audit trail</span>
            <p className="small" style={{ margin: 0 }}><a href={`/admin?tab=audit&objectType=Document&objectId=${encodeURIComponent(a.document.number)}`}>Entries for {a.document.number}</a> (raising, the decision and completion are logged against the document).</p></div> : null}
        </aside>
      </div>
    </>
  );
}
