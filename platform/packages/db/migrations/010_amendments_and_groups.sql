-- From the meeting of 1 December 2026 (the Monday board and KSTARRS, recommendations agreed on 9 December 2026):
--   amendment requests before drafting, with priority, an approve or reject decision in VeQMS (audited, not a
--   signature: the finished version is signed in Adobe Sign), and a register of open, completed and rejected
--   requests; an owning group per document, notified of requests; review periods per document type; and the target
--   days for priority 1 and 2 as settings.
set role veqms_owner;

-- An owning group (optional) beside the one owner: notified when an amendment is requested.
alter table app.documents add column owning_group_id uuid references app.groups(id);

-- Review period by document type (months; used when a version becomes Effective, in place of the per-document value),
-- and priority targets (days). Defaults to confirm: work instructions every
-- 24 months, everything else 12; priority 1 within 5 days, priority 2 within 30.
alter table app.settings add column review_months jsonb not null default '{"Work instruction": 24}'::jsonb;
alter table app.settings add column default_review_months integer not null default 12 check (default_review_months between 1 and 120);
alter table app.settings add column priority1_days integer not null default 5 check (priority1_days between 1 and 365);
alter table app.settings add column priority2_days integer not null default 30 check (priority2_days between 1 and 365);

create table app.amendment_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references app.tenants(id),
  number text not null,                                   -- AR-001
  document_id uuid not null references app.documents(id),
  version_at_request text not null,                       -- the version in force when it was raised
  raised_by uuid references app.users(id),                -- null: raised by the system (periodic review due)
  raised_at timestamptz not null default now(),
  reason text not null check (reason in ('Periodic review', 'Process change', 'Error or correction', 'Regulatory or audit', 'Other')),
  description text not null check (length(description) between 5 and 4000),
  priority smallint not null check (priority in (1, 2)),
  size text not null check (size in ('Major', 'Minor')),
  target_at timestamptz not null,
  state text not null default 'Requested' check (state in ('Requested', 'In progress', 'Completed', 'Rejected')),
  decided_by uuid references app.users(id),
  decided_at timestamptz,
  decision_note text,
  task_owner_id uuid references app.users(id),            -- makes the change (the version's author)
  reviewer_id uuid references app.users(id),
  version_id uuid references app.document_versions(id),   -- the version it produced
  periodic_review_id uuid references app.periodic_reviews(id), -- raised because the periodic review fell due
  completed_at timestamptz,
  overdue_notified_at timestamptz,
  unique (tenant_id, number),
  check ((decided_at is null) = (decided_by is null)),
  check (state <> 'Rejected' or (decided_at is not null and coalesce(decision_note, '') <> '')),
  check (state not in ('In progress', 'Completed') or (decided_at is not null and task_owner_id is not null and version_id is not null)),
  check ((state = 'Completed') = (completed_at is not null))
);
create index amendment_requests_open on app.amendment_requests (tenant_id, state) where state in ('Requested', 'In progress');

-- The request's facts never change; a decision (with its note, task owner, reviewer and version) is recorded once; a
-- closed request (completed or rejected) is final.
create or replace function app.amendment_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'amendment requests cannot be deleted' using errcode = 'P0001'; end if;
  if (new.number, new.document_id, new.version_at_request, new.raised_by, new.raised_at, new.reason, new.description, new.priority, new.size, new.tenant_id)
     is distinct from (old.number, old.document_id, old.version_at_request, old.raised_by, old.raised_at, old.reason, old.description, old.priority, old.size, old.tenant_id) then
    raise exception 'what an amendment request asks for cannot change: raise a new one' using errcode = 'P0001';
  end if;
  if old.state in ('Completed', 'Rejected') and (new.state, new.decided_at, new.decision_note, new.task_owner_id, new.reviewer_id, new.version_id, new.completed_at)
     is distinct from (old.state, old.decided_at, old.decision_note, old.task_owner_id, old.reviewer_id, old.version_id, old.completed_at) then
    raise exception 'amendment request % is closed (%)', old.number, old.state using errcode = 'P0001';
  end if;
  if old.decided_at is not null and (new.decided_at, new.decided_by, new.decision_note, new.task_owner_id, new.reviewer_id, new.version_id)
     is distinct from (old.decided_at, old.decided_by, old.decision_note, old.task_owner_id, old.reviewer_id, old.version_id) then
    raise exception 'the decision on amendment request % is recorded once', old.number using errcode = 'P0001';
  end if;
  if (old.state, new.state) not in (('Requested', 'Requested'), ('Requested', 'In progress'), ('Requested', 'Rejected'), ('In progress', 'In progress'), ('In progress', 'Completed'), ('Completed', 'Completed'), ('Rejected', 'Rejected')) then
    raise exception 'amendment request % cannot go from % to %', old.number, old.state, new.state using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger amendment_requests_guard before update or delete on app.amendment_requests for each row execute function app.amendment_guard();

alter table app.amendment_requests enable row level security;
alter table app.amendment_requests force row level security;
create policy tenant_isolation on app.amendment_requests using (tenant_id = app.current_tenant()) with check (tenant_id = app.current_tenant());
revoke delete, truncate on app.amendment_requests from veqms_app;


reset role;
