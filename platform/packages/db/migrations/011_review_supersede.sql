-- Decision of 16 December 2026: when a new version of a document becomes Effective, the open periodic review of the
-- earlier version closes (Superseded, pointing to the review that replaces it) and the next review is scheduled for the
-- new version (automation rule RULE-17, apps/api/src/services/documents.ts). An amendment request the daily job raised
-- for the closed review, and nobody has decided on yet, is withdrawn with a note. A request a person raised is never
-- withdrawn: it is approved or rejected as before.
set role veqms_owner;

alter table app.periodic_reviews drop constraint periodic_reviews_state_check;
alter table app.periodic_reviews add constraint periodic_reviews_state_check check (state in ('Open', 'Completed', 'Superseded'));
alter table app.periodic_reviews add column closed_at timestamptz;
alter table app.periodic_reviews add column superseded_by uuid references app.periodic_reviews(id);
alter table app.periodic_reviews add constraint periodic_reviews_superseded
  check ((state = 'Superseded') = (superseded_by is not null and closed_at is not null) and superseded_by is distinct from id);

-- A review stays with its document and number; a closed review (completed or superseded) is final; reviews are never
-- deleted.
create or replace function app.periodic_review_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'periodic reviews cannot be deleted' using errcode = 'P0001'; end if;
  if (new.number, new.document_id, new.tenant_id) is distinct from (old.number, old.document_id, old.tenant_id) then
    raise exception 'periodic review % cannot change its number or document', old.number using errcode = 'P0001';
  end if;
  if old.state <> 'Open' and new is distinct from old then
    raise exception 'periodic review % is closed (%)', old.number, old.state using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger periodic_reviews_guard before update or delete on app.periodic_reviews for each row execute function app.periodic_review_guard();

-- Withdrawn: only a request raised for a periodic review, only while waiting for a decision, always with the reason.
alter table app.amendment_requests drop constraint amendment_requests_state_check;
alter table app.amendment_requests add constraint amendment_requests_state_check check (state in ('Requested', 'In progress', 'Completed', 'Rejected', 'Withdrawn'));
alter table app.amendment_requests add column withdrawn_at timestamptz;
alter table app.amendment_requests add constraint amendment_requests_withdrawn
  check ((state = 'Withdrawn') = (withdrawn_at is not null)
    and (state <> 'Withdrawn' or (periodic_review_id is not null and decided_at is null and coalesce(decision_note, '') <> '')));

create or replace function app.amendment_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'amendment requests cannot be deleted' using errcode = 'P0001'; end if;
  if (new.number, new.document_id, new.version_at_request, new.raised_by, new.raised_at, new.reason, new.description, new.priority, new.size, new.tenant_id, new.periodic_review_id)
     is distinct from (old.number, old.document_id, old.version_at_request, old.raised_by, old.raised_at, old.reason, old.description, old.priority, old.size, old.tenant_id, old.periodic_review_id) then
    raise exception 'what an amendment request asks for cannot change: raise a new one' using errcode = 'P0001';
  end if;
  if old.state in ('Completed', 'Rejected', 'Withdrawn') and (new.state, new.decided_at, new.decision_note, new.task_owner_id, new.reviewer_id, new.version_id, new.completed_at, new.withdrawn_at)
     is distinct from (old.state, old.decided_at, old.decision_note, old.task_owner_id, old.reviewer_id, old.version_id, old.completed_at, old.withdrawn_at) then
    raise exception 'amendment request % is closed (%)', old.number, old.state using errcode = 'P0001';
  end if;
  if old.decided_at is not null and (new.decided_at, new.decided_by, new.decision_note, new.task_owner_id, new.reviewer_id, new.version_id)
     is distinct from (old.decided_at, old.decided_by, old.decision_note, old.task_owner_id, old.reviewer_id, old.version_id) then
    raise exception 'the decision on amendment request % is recorded once', old.number using errcode = 'P0001';
  end if;
  if (old.state, new.state) not in (('Requested', 'Requested'), ('Requested', 'In progress'), ('Requested', 'Rejected'), ('Requested', 'Withdrawn'),
      ('In progress', 'In progress'), ('In progress', 'Completed'), ('Completed', 'Completed'), ('Rejected', 'Rejected'), ('Withdrawn', 'Withdrawn')) then
    raise exception 'amendment request % cannot go from % to %', old.number, old.state, new.state using errcode = 'P0001';
  end if;
  return new;
end $$;

reset role;
