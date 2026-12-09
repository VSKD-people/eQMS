// Groups: who trains on what (document audiences) and who hears about amendment requests (a document's owning group).
// A group synchronised from Entra ID (SCIM) is managed there; the rest are managed here, by a System Administrator.
// Audiences refer to groups by name, so a group can't be renamed: create a new one and move the members.
import { rows, one, maybe, type Db } from '@veqms/db';
import { z } from 'zod';
import { badRequest, conflict, forbidden, notFound } from '../lib/http.ts';
import type { Person } from '../lib/people.ts';
import { audit } from '../lib/work.ts';
import { reconcileUser } from './training.ts';

export const groupInput = z.object({
  name: z.string().trim().min(2).max(80).regex(/^[^,;\t]+$/, 'No commas, semicolons or tabs in a group name'),
  description: z.string().trim().max(500).optional()
});
type G = { id: string; name: string; description: string | null; entra_group_id: string | null };

async function load(db: Db, id: string): Promise<G> {
  const g = await maybe<G>(db, 'select id, name, description, entra_group_id from app.groups where id = $1', [id]);
  if (!g) throw notFound('That group doesn’t exist.');
  return g;
}

export async function detail(db: Db, me: Person, id: string) {
  const g = await load(db, id);
  // Email addresses for those who manage the system, as GET /users.
  const full = me.roles.some((r) => ['qm', 'admin', 'auditor', 'process'].includes(r));
  const members = await rows<{ id: string; name: string; email: string; jobTitle: string | null; status: string; addedAt: Date }>(db,
    `select u.id, u.name, u.email, u.job_title as "jobTitle", u.status, m.added_at as "addedAt" from app.group_members m join app.users u on u.id = m.user_id where m.group_id = $1 order by u.name`, [g.id]);
  const owns = await rows<{ number: string; title: string }>(db, 'select number, title from app.documents where owning_group_id = $1 order by number', [g.id]);
  const trains = await rows<{ number: string; title: string }>(db, 'select d.number, d.title from app.audience_groups a join app.documents d on d.id = a.document_id where a.group_id = $1 order by d.number', [g.id]);
  return { id: g.id, name: g.name, description: g.description, fromEntra: !!g.entra_group_id, members: members.map((m) => (full ? m : { ...m, email: undefined })), owns, trains };
}

export async function create(db: Db, input: z.infer<typeof groupInput>) {
  if (await maybe(db, 'select 1 from app.groups where lower(name) = lower($1)', [input.name])) throw conflict(`There is already a group called ${input.name}.`);
  const g = await one<{ id: string }>(db, 'insert into app.groups (tenant_id, name, description) values (app.current_tenant(), $1, $2) returning id', [input.name, input.description || null]);
  await audit(db, 'group.create', 'Group', input.name, `Created the group ${input.name}`, null, { name: input.name, description: input.description || null });
  return { id: g.id };
}

export async function describe(db: Db, id: string, description: string) {
  const g = await load(db, id);
  await db.query('update app.groups set description = $2 where id = $1', [g.id, description || null]);
  await audit(db, 'group.update', 'Group', g.name, `Changed the description of ${g.name}`, { description: g.description }, { description: description || null });
  return { ok: true };
}

// The whole member list. People added or removed have their training reconciled, as a change on the person does.
export async function setMembers(db: Db, me: Person, id: string, userIds: string[], reason: string) {
  const g = await load(db, id);
  if (g.entra_group_id) throw conflict(`${g.name} is synchronised from Microsoft Entra ID. Change its members there.`);
  const wantedIds = [...new Set(userIds)];
  const isMember = !!(await maybe(db, 'select 1 from app.group_members where group_id = $1 and user_id = $2', [g.id, me.id]));
  if (wantedIds.includes(me.id) !== isMember) throw forbidden('You can’t change your own groups. Ask another System Administrator.');
  const wanted = await rows<{ id: string; name: string }>(db, 'select id, name from app.users where id = any($1::uuid[])', [wantedIds]);
  if (wanted.length !== wantedIds.length) throw badRequest('Some of those people don’t exist.');
  const before = await rows<{ id: string; name: string }>(db, 'select u.id, u.name from app.group_members m join app.users u on u.id = m.user_id where m.group_id = $1', [g.id]);
  const added = wanted.filter((w) => !before.some((x) => x.id === w.id));
  const removed = before.filter((x) => !wanted.some((w) => w.id === x.id));
  const training = { added: 0, closed: 0 };
  if (!added.length && !removed.length) return { added: 0, removed: 0, training };
  await db.query('delete from app.group_members where group_id = $1 and user_id <> all($2::uuid[])', [g.id, wantedIds]);
  for (const u of added) await db.query('insert into app.group_members (tenant_id, group_id, user_id) values (app.current_tenant(), $1, $2) on conflict do nothing', [g.id, u.id]);
  await audit(db, 'group.members', 'Group', g.name, `Changed the members of ${g.name}: ${added.length} added, ${removed.length} removed. Reason: ${reason}`,
    { members: before.map((x) => x.name).sort() }, { members: wanted.map((x) => x.name).sort() });
  for (const u of [...added, ...removed]) { const t = await reconcileUser(db, u.id, 'Group change'); training.added += t.added; training.closed += t.closed; }
  return { added: added.length, removed: removed.length, training };
}

// Bulk load from a spreadsheet saved as CSV: one "Group,Email" row per membership (a header row is skipped). Groups not
// yet in VeQMS are created; nobody is removed. A dry run reports what would happen and changes nothing.
export async function importCsv(db: Db, me: Person, csv: string, dryRun: boolean) {
  const lines = csv.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const problems: string[] = [];
  const pairs: { group: string; email: string; line: number }[] = [];
  lines.forEach((l, i) => {
    const cells = l.split(/[,;\t]/).map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim());
    if (i === 0 && /^group/i.test(cells[0] ?? '')) return;
    const [group, email] = cells;
    if (!group || !email || !/^[^@\s]+@[^@\s]+$/.test(email)) { problems.push(`Line ${i + 1}: expected "Group,Email"`); return; }
    if (!groupInput.shape.name.safeParse(group).success) { problems.push(`Line ${i + 1}: “${group.slice(0, 80)}” can’t be a group name`); return; }
    pairs.push({ group, email: email.toLowerCase(), line: i + 1 });
  });
  const users = await rows<{ id: string; email: string }>(db, 'select id, lower(email) as email from app.users where lower(email) = any($1::text[])', [[...new Set(pairs.map((x) => x.email))]]);
  const groups = await rows<{ id: string; name: string; entra_group_id: string | null }>(db, 'select id, name, entra_group_id from app.groups');
  const find = (n: string) => groups.find((g) => g.name.toLowerCase() === n.toLowerCase());
  const plan: { group: string; userId: string }[] = [];
  for (const x of pairs) {
    const u = users.find((y) => y.email === x.email);
    if (!u) { problems.push(`Line ${x.line}: nobody has the email address ${x.email}`); continue; }
    if (u.id === me.id) { problems.push(`Line ${x.line}: you can’t change your own groups`); continue; }
    const g = find(x.group);
    if (g?.entra_group_id) { problems.push(`Line ${x.line}: ${g.name} is synchronised from Microsoft Entra ID`); continue; }
    plan.push({ group: g?.name ?? x.group, userId: u.id });
  }
  const created: string[] = [];
  for (const x of plan) if (!find(x.group) && !created.some((c) => c.toLowerCase() === x.group.toLowerCase())) created.push(x.group);
  let added = 0;
  if (!dryRun) {
    for (const n of created) {
      const g = await one<{ id: string; name: string }>(db, 'insert into app.groups (tenant_id, name) values (app.current_tenant(), $1) returning id, name', [n]);
      groups.push({ ...g, entra_group_id: null });
      await audit(db, 'group.create', 'Group', n, `Created the group ${n} (import)`, null, { name: n });
    }
    const touched = new Set<string>();
    for (const x of plan) {
      const r = await db.query('insert into app.group_members (tenant_id, group_id, user_id) values (app.current_tenant(), $1, $2) on conflict do nothing', [find(x.group)!.id, x.userId]);
      if (r.rowCount) { added++; touched.add(x.userId); }
    }
    await audit(db, 'group.import', 'Group', 'import', `Imported group members: ${added} added, ${created.length} groups created, ${problems.length} rows skipped`, null,
      { added, groupsCreated: created, skipped: problems.length });
    for (const u of touched) await reconcileUser(db, u, 'Group change');
  }
  return { dryRun, rows: pairs.length + problems.filter((p) => /expected|can’t be a group/.test(p)).length, valid: plan.length, groupsCreated: created, added: dryRun ? null : added, problems };
}
