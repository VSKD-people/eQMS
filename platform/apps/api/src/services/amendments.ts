// Amendment requests (the Monday amendment board, meeting of 1 December 2026; agreed 9 December 2026). Anyone signed
// in (not the auditor) asks for a change to a document, with a reason, a priority and major or minor. A Quality Manager
// or the document's owner approves it, naming who makes the change and who reviews it, or rejects it with a note. The
// decision is recorded in VeQMS and audited; it is not a signature (the finished version is signed in Adobe Sign).
// Approving starts the new version (with its change request), so the amendment flow takes over. The request completes
// when that version is Effective. A periodic review falling due raises a request by itself; the request is linked to the
// review but doesn't record its outcome, which is an Adobe Sign sign-off built with the periodic review screens (Phase 2).
// If a new version becomes Effective first, the review closes as superseded and its request, if still undecided, is
// withdrawn (RULE-17, decision of 16 December 2026).
import { rows, one, maybe, type Db } from '@veqms/db';
import { REVIEW_REQUEST_DAYS } from '@veqms/domain';
import type { SharePoint } from '../integrations/sharepoint.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/http.ts';
import { people, person, type Person } from '../lib/people.ts';
import { addTask, audit, closeTasks, notify, dueIn } from '../lib/work.ts';
import { assertVisible, closeEarlierReviews, docByNumber, newVersion, type DocRow } from './documents.ts';

export const REASONS = ['Periodic review', 'Process change', 'Error or correction', 'Regulatory or audit', 'Other'] as const;
export type Reason = typeof REASONS[number];

type Row = { id: string; number: string; document_id: string; version_at_request: string; raised_by: string | null; raised_at: Date; reason: string; description: string;
  priority: number; size: string; target_at: Date; state: string; decided_by: string | null; decided_at: Date | null; decision_note: string | null;
  task_owner_id: string | null; reviewer_id: string | null; version_id: string | null; periodic_review_id: string | null; completed_at: Date | null; withdrawn_at: Date | null };

async function qualityManagers(db: Db): Promise<string[]> {
  return (await rows<{ id: string }>(db, `select u.id from app.users u join app.user_roles r on r.user_id = u.id and r.role = 'qm' where u.status = 'active'`)).map((r) => r.id);
}
async function groupMembers(db: Db, groupId: string | null): Promise<string[]> {
  if (!groupId) return [];
  return (await rows<{ id: string }>(db, `select u.id from app.group_members m join app.users u on u.id = m.user_id where m.group_id = $1 and u.status = 'active'`, [groupId])).map((r) => r.id);
}
// Who decides: a Quality Manager or the document's owner.
const canDecide = (me: Person, d: { owner_id: string }) => me.roles.includes('qm') || d.owner_id === me.id;

async function targetFor(db: Db, priority: 1 | 2): Promise<Date> {
  const s = await one<{ priority1_days: number; priority2_days: number }>(db, 'select priority1_days, priority2_days from app.settings where tenant_id = app.current_tenant()');
  return dueIn(priority === 1 ? s.priority1_days : s.priority2_days);
}

async function currentVersionLabel(db: Db, documentId: string): Promise<string> {
  const v = await maybe<{ version: string }>(db, `select version from app.document_versions where document_id = $1 order by (state = 'Effective') desc, created_at desc limit 1`, [documentId]);
  return v?.version ?? '—';
}

async function insert(db: Db, d: DocRow, by: string | null, input: { reason: Reason; description: string; priority: 1 | 2; size: 'Major' | 'Minor' }, periodicReviewId: string | null = null): Promise<Row> {
  const number = (await one<{ n: string }>(db, `select app.next_number('AR') as n`)).n;
  const r = await one<Row>(db, `insert into app.amendment_requests (tenant_id, number, document_id, version_at_request, raised_by, reason, description, priority, size, target_at, periodic_review_id)
    values (app.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
    [number, d.id, await currentVersionLabel(db, d.id), by, input.reason, input.description, input.priority, input.size, await targetFor(db, input.priority), periodicReviewId]);
  await audit(db, 'amendment.raise', 'Document', d.number, `${number}: amendment requested (${input.reason}, priority ${input.priority}, ${input.size.toLowerCase()}): ${input.description}`, null,
    { request: number, reason: input.reason, priority: input.priority, size: input.size });
  // The owner, the owning group and the Quality Managers are told; the owner and Quality Managers can decide.
  const deciders = [...new Set([d.owner_id, ...(await qualityManagers(db))])];
  const told = [...new Set([...deciders, ...(await groupMembers(db, (d as DocRow & { owning_group_id?: string | null }).owning_group_id ?? null))])].filter((id) => id !== by);
  await notify(db, { to: told, kind: input.priority === 1 ? 'action' : 'info', title: `Amendment requested: ${d.number} (priority ${input.priority})`, body: input.description, recordType: 'document', recordId: d.id, href: `/amendments/${r.id}` });
  for (const u of deciders) {
    await addTask(db, { kind: 'amendment-decide', recordType: 'document', recordId: d.id, recordNumber: d.number, assigneeId: u, dueAt: r.target_at, ref: r.id, note: `${number}: approve or reject (priority ${input.priority})` });
  }
  return r;
}

export async function raise(db: Db, me: Person, documentNumber: string, input: { reason: Reason; description: string; priority: 1 | 2; size: 'Major' | 'Minor' }) {
  const d = await docByNumber(db, documentNumber);
  await assertVisible(db, me, d);
  if (d.state === 'Obsolete') throw conflict(`${d.number} is obsolete.`);
  const r = await insert(db, d, me.id, input);
  return { id: r.id, number: r.number };
}

// Approve (start the new version, with the task owner as its author and the reviewer pre-selected) or reject with a note.
export async function decide(db: Db, me: Person, id: string, input: { approve: boolean; note?: string; taskOwnerId?: string; reviewerId?: string }, sp?: SharePoint) {
  const r = await maybe<Row>(db, 'select * from app.amendment_requests where id = $1', [id]);
  if (!r) throw notFound('That amendment request doesn’t exist.');
  const d = await one<DocRow>(db, 'select * from app.documents where id = $1', [r.document_id]);
  if (!canDecide(me, d)) throw forbidden('A Quality Manager or the document’s owner decides on an amendment request.');
  if (r.state !== 'Requested') throw conflict(`${r.number} has already been decided.`);
  const note = (input.note ?? '').trim();
  const tellRaiser = async (title: string, body: string) => { if (r.raised_by && r.raised_by !== me.id) await notify(db, { to: [r.raised_by], kind: 'info', title, body, recordType: 'document', recordId: d.id, href: `/amendments/${r.id}` }); };
  if (!input.approve) {
    if (note.length < 5) throw badRequest('Say why the request is rejected.');
    await db.query(`update app.amendment_requests set state = 'Rejected', decided_by = $2, decided_at = now(), decision_note = $3 where id = $1`, [id, me.id, note]);
    await audit(db, 'amendment.reject', 'Document', d.number, `${r.number} rejected by ${me.name}: ${note}`, { state: 'Requested' }, { state: 'Rejected' });
    await closeTasks(db, { recordId: d.id, kinds: ['amendment-decide'], ref: r.id });
    await tellRaiser(`${r.number} rejected: ${d.number}`, note);
    return { state: 'Rejected' };
  }
  if (d.state !== 'Effective') throw conflict(`${d.number} already has a version in progress (${d.state}). Finish or return it first.`);
  if (!input.taskOwnerId) throw badRequest('Choose who makes the change.');
  const [owner] = await people(db, [input.taskOwnerId]);
  if (!owner || owner.status !== 'active' || owner.roles.includes('auditor')) throw badRequest('The person making the change must be an active user who can edit.');
  if (input.reviewerId && input.reviewerId === owner.id) throw badRequest('The reviewer must be someone other than the person making the change.');
  const reviewer = input.reviewerId ? await person(db, input.reviewerId) : null;
  if (input.reviewerId && (!reviewer || reviewer.status !== 'active')) throw badRequest('The reviewer must be an active user.');
  // The new version, written by the task owner (newVersion makes them the author and gives them the drafting task).
  const nv = await newVersion(db, owner, d.number, r.size === 'Major' ? 'major' : 'minor', `${r.number}: ${r.description}`, sp);
  const v = await one<{ id: string }>(db, `select id from app.document_versions where document_id = $1 and version = $2`, [d.id, nv.version]);
  if (reviewer) await db.query(`insert into app.document_reviewers (tenant_id, document_id, user_id) values (app.current_tenant(), $1, $2) on conflict do nothing`, [d.id, reviewer.id]);
  await db.query(`update app.amendment_requests set state = 'In progress', decided_by = $2, decided_at = now(), decision_note = $3, task_owner_id = $4, reviewer_id = $5, version_id = $6 where id = $1`,
    [id, me.id, note || null, owner.id, reviewer?.id ?? null, v.id]);
  await audit(db, 'amendment.approve', 'Document', d.number, `${r.number} approved by ${me.name}: ${owner.name} makes the change as v${nv.version}${reviewer ? ', ' + reviewer.name + ' reviews' : ''}`,
    { state: 'Requested' }, { state: 'In progress', version: nv.version, changeRequest: nv.changeRequest });
  await closeTasks(db, { recordId: d.id, kinds: ['amendment-decide'], ref: r.id });
  await notify(db, { to: [owner.id], kind: 'action', title: `Please make the change to ${d.number} (${r.number})`, body: r.description, recordType: 'document', recordId: d.id, href: `/documents/${d.number}` });
  if (reviewer) await notify(db, { to: [reviewer.id], kind: 'info', title: `You will review ${d.number} v${nv.version} (${r.number})`, body: r.description, recordType: 'document', recordId: d.id, href: `/documents/${d.number}` });
  await tellRaiser(`${r.number} approved: ${d.number} v${nv.version} started`, `${owner.name} makes the change.`);
  return { state: 'In progress', version: nv.version, changeRequest: nv.changeRequest };
}

// Called when a version becomes Effective: the request that produced it completes.
export async function completeFor(db: Db, versionId: string): Promise<void> {
  const r = await maybe<Row & { doc: string }>(db, `update app.amendment_requests a set state = 'Completed', completed_at = now() from app.documents d
    where a.version_id = $1 and a.state = 'In progress' and d.id = a.document_id returning a.*, d.number as doc`, [versionId]);
  if (!r) return;
  await audit(db, 'amendment.complete', 'Document', r.doc, `${r.number} completed: the new version is Effective`, { state: 'In progress' }, { state: 'Completed' });
  if (r.raised_by) await notify(db, { to: [r.raised_by], kind: 'info', title: `${r.number} completed: ${r.doc} updated`, body: r.description, recordType: 'document', recordId: r.document_id, href: `/amendments/${r.id}`, email: false });
}

// RULE-17: the periodic review a request was raised for has closed because a new version became Effective. A request
// still waiting for a decision is withdrawn with the reason and its decision tasks close; one already decided is left
// as it is. Only requests the daily job raised for a review are linked to one, so a person's request is never withdrawn.
export async function withdrawForReview(db: Db, d: { id: string; number: string }, review: { id: string; number: string }, why: string): Promise<string[]> {
  const w = await rows<{ id: string; number: string }>(db, `update app.amendment_requests set state = 'Withdrawn', withdrawn_at = now(), decision_note = $2
    where periodic_review_id = $1 and state = 'Requested' returning id, number`, [review.id, 'Withdrawn automatically: ' + why]);
  if (!w.length) return [];
  const owner = await one<{ owner_id: string }>(db, 'select owner_id from app.documents where id = $1', [d.id]);
  for (const a of w) {
    await audit(db, 'amendment.withdraw', 'Document', d.number, `${a.number} withdrawn automatically: ${why}`, { state: 'Requested' }, { state: 'Withdrawn' });
    await closeTasks(db, { recordId: d.id, kinds: ['amendment-decide'], ref: a.id });
    await notify(db, { to: [owner.owner_id, ...(await qualityManagers(db))], kind: 'info', title: `${a.number} withdrawn: ${d.number} has a new Effective version`, body: why,
      recordType: 'document', recordId: d.id, href: `/amendments/${a.id}`, email: false });
  }
  return w.map((a) => a.number);
}

const SELECT = `select a.*, d.number as doc_number, d.title as doc_title, d.owner_id, rb.name as raised_by_name, db.name as decided_by_name, t.name as task_owner_name,
  rv.name as reviewer_name, v.version as new_version, v.state as version_state
  from app.amendment_requests a join app.documents d on d.id = a.document_id
  left join app.users rb on rb.id = a.raised_by left join app.users db on db.id = a.decided_by left join app.users t on t.id = a.task_owner_id
  left join app.users rv on rv.id = a.reviewer_id left join app.document_versions v on v.id = a.version_id`;
type Full = Row & { doc_number: string; doc_title: string; owner_id: string; raised_by_name: string | null; decided_by_name: string | null; task_owner_name: string | null;
  reviewer_name: string | null; new_version: string | null; version_state: string | null };
const ref = (id: string | null, name: string | null) => (id ? { id, name: name ?? '' } : null);
function toApi(a: Full, me?: Person) {
  const now = Date.now();
  return { id: a.id, number: a.number, document: { number: a.doc_number, title: a.doc_title }, versionAtRequest: a.version_at_request,
    raisedBy: a.raised_by ? ref(a.raised_by, a.raised_by_name) : { id: null, name: 'System (periodic review due)' }, raisedAt: a.raised_at, reason: a.reason, description: a.description,
    priority: a.priority, size: a.size, targetAt: a.target_at, overdue: ['Requested', 'In progress'].includes(a.state) && new Date(a.target_at).getTime() < now,
    state: a.state, decidedBy: ref(a.decided_by, a.decided_by_name), decidedAt: a.decided_at, decisionNote: a.decision_note,
    taskOwner: ref(a.task_owner_id, a.task_owner_name), reviewer: ref(a.reviewer_id, a.reviewer_name), newVersion: a.new_version, versionState: a.version_state, completedAt: a.completed_at, withdrawnAt: a.withdrawn_at,
    can: me ? { decide: a.state === 'Requested' && (me.roles.includes('qm') || a.owner_id === me.id) } : undefined };
}

export async function list(db: Db, me: Person, f: { state?: string; document?: string }) {
  const r = await rows<Full>(db, SELECT + ` where ($1::text is null or a.state = any(string_to_array($1, ','))) and ($2::text is null or d.number = $2)
    order by (a.state in ('Requested', 'In progress')) desc, a.priority, a.target_at, a.raised_at desc limit 500`, [f.state ?? null, f.document ?? null]);
  return r.map((a) => toApi(a, me));
}

export async function detail(db: Db, me: Person, id: string) {
  const a = await maybe<Full>(db, SELECT + ' where a.id = $1', [id]);
  if (!a) throw notFound('That amendment request doesn’t exist.');
  return toApi(a, me);
}

// Daily: an earlier version's review still open is closed (RULE-17 catch-up); open requests past their target are
// flagged once (task owner, or the deciders while still requested); periodic reviews due within 30 days raise a request
// for the document, unless one is already open.
export async function housekeeping(db: Db): Promise<{ overdue: number; raisedForReviews: number; supersededReviews: number }> {
  // First, close any earlier version's review still open (RULE-17 catch-up), so no request is raised for it.
  const superseded = await closeEarlierReviews(db);
  const late = await rows<Full>(db, SELECT + ` where a.state in ('Requested', 'In progress') and a.target_at < now() and a.overdue_notified_at is null`);
  for (const a of late) {
    const to = a.state === 'In progress' && a.task_owner_id ? [a.task_owner_id] : [a.owner_id, ...(await qualityManagers(db))];
    await notify(db, { to, kind: 'overdue', title: `${a.number} is past its target (${a.doc_number}, priority ${a.priority})`, body: a.description, recordType: 'document', recordId: a.document_id, href: `/amendments/${a.id}` });
    await db.query('update app.amendment_requests set overdue_notified_at = now() where id = $1', [a.id]);
  }
  const due = await rows<{ review_id: string; due_at: Date }>(db, `select pr.id as review_id, pr.due_at from app.periodic_reviews pr join app.documents d on d.id = pr.document_id
    where pr.state = 'Open' and pr.due_at < now() + make_interval(days => $1::int) and d.state <> 'Obsolete'
      and not exists (select 1 from app.amendment_requests a where a.document_id = pr.document_id and (a.state in ('Requested', 'In progress') or a.periodic_review_id = pr.id))`, [REVIEW_REQUEST_DAYS]);
  let raised = 0;
  for (const p of due) {
    const d = await one<DocRow>(db, 'select d.* from app.documents d join app.periodic_reviews pr on pr.document_id = d.id where pr.id = $1', [p.review_id]);
    await insert(db, d, null, { reason: 'Periodic review', description: `Periodic review due ${new Date(p.due_at).toISOString().slice(0, 10)}: check ${d.number} is still fit for purpose. Approve to start a new version, or reject with a note if no change is needed (the review outcome itself is signed separately).`, priority: 2, size: 'Minor' }, p.review_id);
    raised++;
  }
  return { overdue: late.length, raisedForReviews: raised, supersededReviews: superseded };
}
