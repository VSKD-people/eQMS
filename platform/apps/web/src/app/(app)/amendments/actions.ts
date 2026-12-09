'use server';
import { redirect } from 'next/navigation';
import { api, errorMessage, str } from '@/lib/api';
import { mutate, withMsg } from '@/lib/actions';
import { AMENDMENT_REASONS } from '@/lib/types';

// Raise an amendment request against a document (anyone signed in except the auditor).
export async function raiseAmendment(number: string, fd: FormData) {
  const back = `/documents/${number}`;
  const reason = str(fd, 'reason');
  const description = str(fd, 'description');
  const priority = str(fd, 'priority') === '1' ? 1 : 2;
  const size = str(fd, 'size') === 'Major' ? 'Major' : 'Minor';
  if (!(AMENDMENT_REASONS as readonly string[]).includes(reason)) redirect(withMsg(back, 'err', 'Choose a reason for the request.'));
  if (description.length < 5) redirect(withMsg(back, 'err', 'Describe the change you’re asking for.'));
  let made: { id: string; number: string } | null = null; let err = '';
  try { made = await api<{ id: string; number: string }>(`/documents/${number}/amendments`, { method: 'POST', body: { reason, description, priority, size }, canWrite: true }); } catch (e) { err = errorMessage(e); }
  if (!made) redirect(withMsg(back, 'err', err));
  redirect(withMsg(`/amendments/${made.id}`, 'ok', `${made.number} raised. The document owner and the Quality Managers have been told.`));
}

// Approve (the task owner makes the change; the reviewer is pre-selected) or reject with a note.
export async function decideAmendment(id: string, fd: FormData) {
  const page = `/amendments/${id}`;
  const approve = str(fd, 'decision') === 'approve';
  const note = str(fd, 'note');
  const taskOwnerId = str(fd, 'taskOwnerId');
  const reviewerId = str(fd, 'reviewerId');
  if (!approve && note.length < 5) redirect(withMsg(page, 'err', 'Say why the request is rejected.'));
  if (approve && !taskOwnerId) redirect(withMsg(page, 'err', 'Choose who makes the change.'));
  if (approve && reviewerId && reviewerId === taskOwnerId) redirect(withMsg(page, 'err', 'The reviewer must be someone other than the person making the change.'));
  await mutate(`/amendments/${id}/decision`, { method: 'POST', body: { approve, note: note || undefined, taskOwnerId: approve ? taskOwnerId : undefined, reviewerId: approve && reviewerId ? reviewerId : undefined } },
    page, approve ? 'Approved. The new version has started and the person making the change has been told.' : 'Rejected. The person who raised it has been told why.', page);
}
