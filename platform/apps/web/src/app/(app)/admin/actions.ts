'use server';
import { redirect } from 'next/navigation';
import { api, errorMessage, list, str } from '@/lib/api';
import { DOC_TYPES } from '@veqms/domain';
import { mutate, withMsg } from '@/lib/actions';

const BACK = '/admin?tab=settings';

function int(v: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(v)) return null;
  const n = Number(v);
  return n >= min && n <= max ? n : null;
}

export async function saveSettings(fd: FormData) {
  const signingAllowance = int(str(fd, 'signingAllowance'), 0, 100000);
  const allowanceYearStartMonth = int(str(fd, 'allowanceYearStartMonth'), 1, 12);
  const allowanceWarnAt = int(str(fd, 'allowanceWarnAt'), 0, 100000);
  const overdueRepeatDays = int(str(fd, 'overdueRepeatDays'), 1, 90);
  const reminderDays = str(fd, 'reminderDays').split(',').map((s) => s.trim()).filter(Boolean).map((s) => int(s, 0, 365));
  const ackStatement = str(fd, 'ackStatement');
  // Amendment request targets (days) and review periods (months): the default, and any document type that differs.
  const priority1Days = int(str(fd, 'priority1Days'), 1, 365);
  const priority2Days = int(str(fd, 'priority2Days'), 1, 365);
  const defaultReviewMonths = int(str(fd, 'defaultReviewMonths'), 1, 120);
  const reviewMonths: Record<string, number> = {};
  for (const t of DOC_TYPES) {
    const v = str(fd, `review:${t.type}`);
    if (!v) continue;
    const n = int(v, 1, 120);
    if (n === null) redirect(withMsg(BACK, 'err', `Review period for ${t.type}: whole months from 1 to 120, or leave it blank for the default.`));
    if (n !== defaultReviewMonths) reviewMonths[t.type] = n;
  }
  if (priority1Days === null || priority2Days === null || defaultReviewMonths === null) {
    redirect(withMsg(BACK, 'err', 'Check the amendment targets (1 to 365 days) and the default review period (1 to 120 months).'));
  }
  if (signingAllowance === null || allowanceYearStartMonth === null || allowanceWarnAt === null || overdueRepeatDays === null || reminderDays.some((d) => d === null)) {
    redirect(withMsg(BACK, 'err', 'Check the numbers: whole numbers only, and reminder days as a comma-separated list such as 7, 3, 1.'));
  }
  if (!ackStatement.includes('{doc}') || !ackStatement.includes('{version}')) {
    redirect(withMsg(BACK, 'err', 'The statement must include {doc} and {version}.'));
  }
  await mutate('/settings', {
    method: 'PUT',
    body: { signingAllowance, allowanceYearStartMonth, allowanceWarnAt, ackStatement, reminderDays: reminderDays as number[], overdueRepeatDays, priority1Days, priority2Days, defaultReviewMonths, reviewMonths }
  }, BACK, 'Settings saved. The change is logged with the old and new values.');
}

// ---------- SharePoint ----------
const SP_TAB = '/admin?tab=sharepoint';
export async function syncNow() {
  await mutate('/sharepoint/sync', { method: 'POST' }, SP_TAB, 'Synced: waiting versions published, and both libraries checked for changes.');
}
export async function resolveAlert(id: string, fd: FormData) {
  const note = str(fd, 'note');
  if (note.length < 10) redirect(withMsg(SP_TAB, 'err', 'Say what was found and what was done (at least a short sentence).'));
  await mutate(`/sharepoint/alerts/${id}/resolve`, { method: 'POST', body: { note } }, SP_TAB, 'Alert resolved. Your note is in the audit trail.');
}
export async function republish(versionId: string) {
  await mutate(`/sharepoint/versions/${versionId}/republish`, { method: 'POST' }, SP_TAB, 'Queued to publish again. Sync now to try at once.');
}
export async function simulateOutsideEdit(fd: FormData) {
  await mutate('/sharepoint/mock/outside-edit', { method: 'POST', body: { number: str(fd, 'number').toUpperCase() } }, SP_TAB, 'Simulated an outside edit. Sync now to see the alert.');
}

// ---------- Users and roles (System Administrator) ----------
const USERS = '/admin?tab=users';
const ROLES = ['admin', 'qm', 'author', 'reviewer', 'approver', 'process', 'employee', 'auditor'];
const reasonOf = (fd: FormData) => str(fd, 'reason');

// Add a person. With email and password sign-in the administrator sets a temporary password (told to the person
// directly, never by email), which they must change at their first sign-in. With Microsoft sign-in, SCIM adds people.
export async function addUser(fd: FormData) {
  const roles = list(fd, 'roles').filter((r) => ROLES.includes(r));
  if (!roles.length) redirect(withMsg(USERS, 'err', 'Choose at least one role.'));
  const body = { email: str(fd, 'email'), name: str(fd, 'name'), jobTitle: str(fd, 'jobTitle') || undefined, roles, groups: list(fd, 'groups'),
    clearance: str(fd, 'clearance') || 'Internal', temporaryPassword: str(fd, 'temporaryPassword') || undefined };
  await mutate('/users', { method: 'POST', body }, USERS, `${body.name} added. Give them their temporary password directly; they must change it when they first sign in.`);
}

export async function resetPassword(userId: string, fd: FormData) {
  const reason = reasonOf(fd);
  if (reason.length < 5) redirect(withMsg(USERS, 'err', 'Give a reason for the reset (at least 5 characters).'));
  await mutate(`/users/${encodeURIComponent(userId)}/password`, { method: 'POST', body: { temporaryPassword: str(fd, 'temporaryPassword'), reason } }, USERS,
    'Password reset and any lock cleared. Their open sessions have ended; they must change the temporary password when they sign in.');
}

export async function saveRoles(userId: string, fd: FormData) {
  const roles = list(fd, 'roles').filter((r) => ROLES.includes(r));
  const reason = reasonOf(fd);
  if (!roles.length) redirect(withMsg(USERS, 'err', 'Choose at least one role.'));
  if (reason.length < 5) redirect(withMsg(USERS, 'err', 'Give a reason for the change (at least 5 characters).'));
  await mutate(`/users/${encodeURIComponent(userId)}/roles`, { method: 'PUT', body: { roles, reason } }, USERS, 'Roles changed. The change is logged and the person has been told.');
}

export async function saveStatus(userId: string, fd: FormData) {
  const status = str(fd, 'status');
  const reason = reasonOf(fd);
  if (!['active', 'revoked', 'left'].includes(status)) redirect(withMsg(USERS, 'err', 'Choose a status.'));
  if (reason.length < 5) redirect(withMsg(USERS, 'err', 'Give a reason for the change (at least 5 characters).'));
  await mutate(`/users/${encodeURIComponent(userId)}/status`, { method: 'PUT', body: { status, reason } }, USERS,
    status === 'active' ? 'Access restored. Training has been allocated again.' : 'Access removed and sessions ended. Open training is closed; completed records are kept.');
}

export async function endSessions(userId: string) {
  await mutate(`/users/${encodeURIComponent(userId)}/revoke-sessions`, { method: 'POST' }, USERS, 'All sessions ended. They must sign in again.');
}

// ---------- Groups (System Administrator) ----------
const GROUPS = '/admin?tab=groups';
const groupPage = (id: string) => `${GROUPS}&group=${encodeURIComponent(id)}`;

export async function createGroup(fd: FormData) {
  const name = str(fd, 'name');
  if (name.length < 2 || /[,;\t]/.test(name)) redirect(withMsg(GROUPS, 'err', 'Give the group a name of at least 2 characters, without commas or semicolons.'));
  let made: { id: string } | null = null; let err = '';
  try { made = await api<{ id: string }>('/groups', { method: 'POST', body: { name, description: str(fd, 'description') || undefined }, canWrite: true }); } catch (e) { err = errorMessage(e); }
  if (!made) redirect(withMsg(GROUPS, 'err', err));
  redirect(withMsg(groupPage(made.id), 'ok', `${name} created. Add its members below.`));
}

export async function saveGroupMembers(id: string, fd: FormData) {
  const reason = reasonOf(fd);
  if (reason.length < 5) redirect(withMsg(groupPage(id), 'err', 'Give a reason for the change (at least 5 characters).'));
  await mutate(`/groups/${encodeURIComponent(id)}/members`, { method: 'PUT', body: { userIds: list(fd, 'members'), reason } }, groupPage(id),
    'Members saved. Training for documents this group must read has been allocated or closed to match.');
}

export async function saveGroupDescription(id: string, fd: FormData) {
  await mutate(`/groups/${encodeURIComponent(id)}`, { method: 'PUT', body: { description: str(fd, 'description') } }, groupPage(id), 'Description saved.');
}

// Import "Group,Email" rows. "Check" is a dry run; "Import" adds the members (nobody is removed).
export async function importGroups(fd: FormData) {
  const csv = String(fd.get('csv') ?? '');
  const dryRun = str(fd, 'mode') !== 'import';
  if (!csv.trim()) redirect(withMsg(GROUPS, 'err', 'Paste the rows first: one “Group,Email” per line.'));
  let r: { rows: number; valid: number; groupsCreated: string[]; added: number | null; problems: string[] } | null = null; let err = '';
  try { r = await api('/groups/import', { method: 'POST', body: { csv, dryRun }, canWrite: true }); } catch (e) { err = errorMessage(e); }
  if (!r) redirect(withMsg(GROUPS, 'err', err));
  const created = r.groupsCreated.length ? ` ${dryRun ? 'Would create' : 'Created'}: ${r.groupsCreated.join(', ')}.` : '';
  const problems = r.problems.length ? ` ${r.problems.length} row${r.problems.length === 1 ? '' : 's'} skipped: ${r.problems.slice(0, 5).join('; ')}${r.problems.length > 5 ? '; …' : ''}.` : '';
  const msg = dryRun ? `Check only, nothing changed: ${r.valid} of ${r.rows} rows can be imported.${created}${problems}` : `Imported: ${r.added} memberships added.${created}${problems}`;
  redirect(withMsg(GROUPS, r.problems.length && !r.valid ? 'err' : 'ok', msg));
}
