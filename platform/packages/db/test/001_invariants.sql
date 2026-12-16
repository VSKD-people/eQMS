-- Database invariants for VeQMS. Run after migrations and the demo seed:
--   psql -v ON_ERROR_STOP=1 -f test/001_invariants.sql
-- Each block raises if a rule is broken. Runs as the API role (veqms_app) wherever the rule concerns the API.
\set QUIET on
set client_min_messages = warning;

create or replace function pg_temp.k(key text) returns uuid language sql immutable as $$ select md5('veqms-seed:' || key)::uuid $$;
create or replace function pg_temp.expect_error(sql text, pattern text) returns void language plpgsql as $$
begin
  begin execute sql;
  exception when others then
    if sqlerrm !~* pattern then raise exception 'expected error matching "%", got "%" for: %', pattern, sqlerrm, sql; end if;
    return;
  end;
  raise exception 'expected an error matching "%" but the statement succeeded: %', pattern, sql;
end $$;
grant execute on function pg_temp.expect_error(text, text) to veqms_app;
grant execute on function pg_temp.k(text) to veqms_app;

-- A second tenant, to prove isolation.
set role veqms_owner;
select set_config('app.tenant_id', pg_temp.k('other-tenant')::text, false);
insert into app.tenants (id, name) values (pg_temp.k('other-tenant'), 'Other tenant');
insert into app.settings (tenant_id) values (pg_temp.k('other-tenant'));
insert into app.users (id, tenant_id, email, name, initials) values (pg_temp.k('other-user'), pg_temp.k('other-tenant'), 'x@other.example', 'Other Person', 'OP');
reset role;

\echo '1. Row-level security: a tenant sees only its own rows, and cannot write into another tenant'
set role veqms_app;
select set_config('app.tenant_id', pg_temp.k('tenant')::text, false), set_config('app.user_id', pg_temp.k('vic')::text, false);
do $$ begin
  assert (select count(*) from app.users where id = pg_temp.k('other-user')) = 0, 'other tenant user visible';
  assert (select count(*) from app.users) = 13, 'own users not visible';
  perform pg_temp.expect_error(format('insert into app.groups (tenant_id, name) values (%L, %L)', pg_temp.k('other-tenant'), 'Sneaky'), 'row-level security');
end $$;
select set_config('app.tenant_id', '', false);
do $$ begin assert (select count(*) from app.users) = 0, 'rows visible with no tenant set'; end $$;
select set_config('app.tenant_id', pg_temp.k('tenant')::text, false);

\echo '2. The API role can never delete, and cannot touch DDL or the tenant directory'
do $$ begin
  perform pg_temp.expect_error('delete from app.tasks', 'permission denied');
  perform pg_temp.expect_error('delete from app.training_records', 'permission denied');
  perform pg_temp.expect_error('truncate app.audit_log', 'permission denied');
  perform pg_temp.expect_error('create table app.x (id int)', 'permission denied');
  perform pg_temp.expect_error($q$insert into app.tenant_directory values ('t', gen_random_uuid())$q$, 'permission denied');
end $$;

\echo '3. Audit trail: append-only, contiguous, hash-chained; tampering is detected; IP and device kept apart and purged'
do $$
declare n0 bigint; r record; ci uuid;
begin
  select count(*) into n0 from app.audit_log;
  perform app.audit('test', 'Test', 'T-1', 'First test entry', null, '{"a":1}');
  perform app.audit('test', 'Test', 'T-1', 'Second test entry');
  assert (select count(*) from app.audit_log) = n0 + 2, 'audit rows not added';
  select * into r from app.verify_audit_chain(); assert r.ok, 'chain should verify';
  assert (select max(seq) from app.audit_log) = n0 + 2, 'sequence not contiguous';
  perform pg_temp.expect_error('update app.audit_log set summary = ''x''', 'permission denied|insert-only');
  -- A forged sequence number or hash is overwritten by the database, so the chain stays intact.
  insert into app.audit_log (tenant_id, actor_label, action, object_type, object_id, summary, prev_hash, hash, seq) values (app.current_tenant(), 'x', 'x', 'x', 'x', 'forged entry', 'forged', 'forged', 1);
  assert (select hash <> 'forged' and seq = n0 + 3 from app.audit_log where summary = 'forged entry'), 'forged values were kept';
  select * into r from app.verify_audit_chain(); assert r.ok, 'chain should still verify';
  -- IP address and device: recorded once per request, linked from the chain by ID.
  perform set_config('app.client_ip', '203.0.113.7', true); perform set_config('app.user_agent', 'Test browser', true);
  perform app.audit('test', 'Test', 'T-2', 'Entry with client info');
  perform app.audit('test', 'Test', 'T-2', 'Second entry in the same request');
  assert (select count(distinct client_info_id) = 1 and count(client_info_id) = 2 from app.audit_log where object_id = 'T-2'), 'client info not linked once per request';
  assert (select c.ip = '203.0.113.7'::inet and c.user_agent = 'Test browser' from app.audit_client_info c where c.id = (select client_info_id from app.audit_log where object_id = 'T-2' limit 1)), 'client info not stored';
  perform pg_temp.expect_error('delete from app.audit_client_info', 'permission denied');
  perform pg_temp.expect_error('update app.audit_client_info set ip = null', 'permission denied');
  -- At the end of retention the values are deleted; the chain still verifies because it covers only the link.
  insert into app.audit_client_info (tenant_id, ip, user_agent, retain_until) values (app.current_tenant(), '198.51.100.1', 'Old browser', now() - interval '1 day') returning id into ci;
  perform set_config('app.client_info_id', ci::text, true);
  perform app.audit('test', 'Test', 'T-3', 'Entry whose client info has expired');
  assert app.purge_client_info() >= 1, 'expired client info not deleted';
  assert not exists (select 1 from app.audit_client_info where id = ci), 'expired client info still there';
  assert exists (select 1 from app.audit_client_info where ip = '203.0.113.7'::inet), 'unexpired client info deleted';
  select * into r from app.verify_audit_chain(); assert r.ok, 'chain should verify after the purge';
end $$;
reset role;
-- A superuser bypassing the trigger to edit history is caught by the verifier.
alter table app.audit_log disable trigger audit_no_update;
update app.audit_log set summary = 'tampered' where tenant_id = pg_temp.k('tenant') and seq = 5;
alter table app.audit_log enable trigger audit_no_update;
set role veqms_app;
do $$ declare r record; begin
  select * into r from app.verify_audit_chain();
  assert not r.ok and r.broken_at = 5, format('tamper not detected: %s', row_to_json(r));
end $$;
reset role;

\echo '4. Training records: system dates, trainee-only confirmation, locked once completed, never deleted'
set role veqms_app;
select set_config('app.user_id', pg_temp.k('vic')::text, false);
do $$
declare rec uuid; v_assigned timestamptz; v_completed timestamptz; c uuid;
begin
  -- A typed date is ignored: the system sets assigned_at.
  insert into app.training_records (tenant_id, user_id, document_id, document_number, title, version, alloc_reason, assigned_at, due_at, completed_at, statement)
  select app.current_tenant(), pg_temp.k('lena'), id, number, title, '1.1', 'Group change', '2000-01-01', now() + interval '14 days', '2000-01-02', 'forged'
  from app.documents where number = 'SOP-018' returning id, assigned_at, completed_at into rec, v_assigned, v_completed;
  assert v_assigned > now() - interval '1 minute', 'assigned_at should be system time';
  assert v_completed is null, 'a new allocation cannot arrive completed';

  -- Victoria cannot confirm Lena's record.
  perform pg_temp.expect_error(format($q$update app.training_records set completed_at = now(), statement = 'x' where id = %L$q$, rec), 'only .* can confirm');
  -- Allocation details cannot change.
  perform pg_temp.expect_error(format($q$update app.training_records set due_at = now() + interval '90 days' where id = %L$q$, rec), 'allocation details cannot change');

  -- Lena confirms her own record; the time is the system's, not the one supplied.
  perform set_config('app.user_id', pg_temp.k('lena')::text, false);
  update app.training_records set completed_at = '1999-12-31', statement = 'I confirm I have read and understood SOP-018, version 1.1', via = 'Microsoft 365 single sign-on' where id = rec;
  assert (select completed_at from app.training_records where id = rec) > now() - interval '1 minute', 'completed_at should be system time';

  -- Locked once completed: nobody can change it.
  perform pg_temp.expect_error(format($q$update app.training_records set statement = 'changed' where id = %L$q$, rec), 'completed and locked');
  perform pg_temp.expect_error(format($q$update app.training_records set closed_at = now(), closed_reason = 'x' where id = %L$q$, rec), 'completed and locked');

  -- The audit trail has the allocation and the completion, with old and new values.
  assert (select count(*) from app.audit_log where object_id = rec::text and action in ('training.allocate', 'training.complete')) = 2, 'record changes not audited';
  assert (select before->>'completedAt' from app.audit_log where object_id = rec::text and action = 'training.complete') is null, 'old value missing';
  assert (select after->>'completedAt' from app.audit_log where object_id = rec::text and action = 'training.complete') is not null, 'new value missing';

  -- A correction is a new record with a reason; the original stays as it was.
  perform set_config('app.user_id', pg_temp.k('vic')::text, false);
  perform pg_temp.expect_error(format($q$insert into app.training_records (tenant_id, user_id, document_id, document_number, title, version, alloc_reason, correction_of) select tenant_id, user_id, document_id, document_number, title, version, 'Correction', id from app.training_records where id = %L$q$, rec), 'check constraint');
  insert into app.training_records (tenant_id, user_id, document_id, document_number, title, version, allocated_by, alloc_reason, due_at, correction_of, correction_reason)
  select tenant_id, user_id, document_id, document_number, title, version, pg_temp.k('vic'), 'Correction', now() + interval '14 days', id, 'Confirmed during a demo, not a real read'
  from app.training_records where id = rec returning id into c;
  assert (select completed_at from app.training_records where id = rec) is not null, 'original must stay completed';
  assert exists (select 1 from app.audit_log where object_id = c::text and action = 'training.correct'), 'correction not audited';

  -- Only one live allocation per person, document and version.
  perform pg_temp.expect_error(format($q$insert into app.training_records (tenant_id, user_id, document_id, document_number, title, version, alloc_reason) select tenant_id, user_id, document_id, document_number, title, version, 'Duplicate' from app.training_records where id = %L$q$, rec), 'duplicate key');

  -- Closing an open allocation needs a reason and locks it.
  update app.training_records set closed_at = now(), closed_reason = 'Superseded by v1.2' where id = c;
  perform pg_temp.expect_error(format($q$update app.training_records set closed_reason = 'other' where id = %L$q$, c), 'closed and locked');
end $$;
reset role;
do $$ begin perform pg_temp.expect_error('delete from app.training_records', 'cannot be deleted'); end $$; -- even the owner/superuser path is refused by the trigger
set role veqms_app;

\echo '5. Import mode is not available to the API role'
do $$
declare v timestamptz;
begin
  perform set_config('app.import_mode', 'on', false);
  insert into app.training_records (tenant_id, user_id, document_id, document_number, title, version, alloc_reason, assigned_at)
  select app.current_tenant(), pg_temp.k('jake'), id, number, title, '1.0', 'Import attempt', '2001-01-01' from app.documents where number = 'VEN-001' returning assigned_at into v;
  assert v > now() - interval '1 minute', 'API role must not be able to backdate records';
  perform set_config('app.import_mode', '', false);
end $$;

\echo '6. Adobe Sign agreements: verification check required, one open per record, fixed once sent, terminal states locked'
do $$
declare e uuid; vid uuid;
begin
  select id into vid from app.document_versions where document_id = pg_temp.k('POL-003') and version = '1.1';
  perform pg_temp.expect_error(format($q$insert into app.agreements (tenant_id, record_type, record_id, record_number, document_version_id, version, subject, purpose, sent_by, verification, pdf_blob, pdf_sha256)
    values (app.current_tenant(), 'document', %L, 'POL-003', %L, '1.1', 's', 'Document approval', %L, '{"footer":true,"version":true,"documentId":true,"dates":false}', 'b', 'h')$q$, pg_temp.k('POL-003'), vid, pg_temp.k('vic')), 'check constraint');
  perform pg_temp.expect_error(format($q$insert into app.agreements (tenant_id, record_type, record_id, record_number, version, subject, purpose, sent_by, verification, pdf_blob, pdf_sha256)
    values (app.current_tenant(), 'document', %L, 'POL-004', '2.0', 's', 'Document approval', %L, '{"footer":true,"version":true,"documentId":true,"dates":true}', 'b', 'h')$q$, pg_temp.k('POL-004'), pg_temp.k('sam')), 'one_open_agreement_per_record|duplicate key');
  insert into app.agreements (tenant_id, record_type, record_id, record_number, document_version_id, version, subject, purpose, sent_by, verification, pdf_blob, pdf_sha256)
  values (app.current_tenant(), 'document', pg_temp.k('POL-003'), 'POL-003', vid, '1.1', 'POL-003 v1.1 · Approval', 'Document approval', pg_temp.k('vic'), '{"footer":true,"version":true,"documentId":true,"dates":true}', 'agreements/x/original.pdf', 'abc') returning id into e;
  perform pg_temp.expect_error(format($q$update app.agreements set subject = 'changed' where id = %L$q$, e), 'fixed once sent');
  perform pg_temp.expect_error(format($q$update app.agreements set status = 'completed' where id = %L$q$, e), 'must store the signed PDF');
  perform pg_temp.expect_error(format($q$update app.agreements set status = 'cancelled' where id = %L$q$, e), 'needs a reason');
  update app.agreements set status = 'cancelled', cancelled_by = pg_temp.k('vic'), cancel_reason = 'Footer showed the wrong version' where id = e;
  perform pg_temp.expect_error(format($q$update app.agreements set cancel_reason = 'other' where id = %L$q$, e), 'cancelled and cannot change');
  perform pg_temp.expect_error(format($q$insert into app.agreement_events (tenant_id, agreement_id, type) values (app.current_tenant(), %L, 'x'); update app.agreement_events set detail = 'x'$q$, e), 'permission denied|insert-only');
end $$;

\echo '7. Adobe Sign transactions: numbered per allowance year, insert-only, refused beyond the allowance'
do $$
declare e uuid; n integer; used integer;
begin
  select count(*) into used from app.signing_transactions where allowance_year = app.allowance_year(now(), 1);
  select id into e from app.agreements where record_number = 'POL-003' and status = 'cancelled';
  insert into app.signing_transactions (tenant_id, allowance_year, transaction_no, agreement_id, sent_by) values (app.current_tenant(), 1900, 999, e, pg_temp.k('vic')) returning transaction_no into n;
  assert n = used + 1, format('send number should be %s, got %s', used + 1, n);
  assert (select allowance_year from app.signing_transactions where agreement_id = e) = app.allowance_year(now(), 1), 'allowance year not set by the database';
  perform pg_temp.expect_error(format($q$update app.signing_transactions set transaction_no = 1 where agreement_id = %L$q$, e), 'permission denied|insert-only');
end $$;
reset role;
update app.settings set signing_allowance = (select count(*) from app.signing_transactions where tenant_id = pg_temp.k('tenant') and allowance_year = app.allowance_year(now(), 1)) where tenant_id = pg_temp.k('tenant');
set role veqms_app;
select set_config('app.tenant_id', pg_temp.k('tenant')::text, false);
do $$
declare e uuid; vid uuid;
begin
  select id into vid from app.document_versions where document_id = pg_temp.k('VP-001');
  insert into app.agreements (tenant_id, record_type, record_id, record_number, document_version_id, version, subject, purpose, sent_by, verification, pdf_blob, pdf_sha256)
  values (app.current_tenant(), 'document', pg_temp.k('VP-001'), 'VP-001', vid, '1.0', 'VP-001 v1.0 · Approval', 'Document approval', pg_temp.k('vic'), '{"footer":true,"version":true,"documentId":true,"dates":true}', 'b', 'h') returning id into e;
  perform pg_temp.expect_error(format($q$insert into app.signing_transactions (tenant_id, allowance_year, transaction_no, agreement_id, sent_by) values (app.current_tenant(), 0, 0, %L, %L)$q$, e, pg_temp.k('vic')), 'allowance of .* is used up');
end $$;
reset role;
update app.settings set signing_allowance = 500 where tenant_id = pg_temp.k('tenant');
set role veqms_app;
select set_config('app.tenant_id', pg_temp.k('tenant')::text, false);

\echo '8. Document versions: content and locked PDF fixed after draft; retraining decision needs a reason and is fixed once signing; approved versions only move to Superseded or Obsolete; the change request behind a version is fixed'
do $$ begin
  perform pg_temp.expect_error(format($q$update app.document_versions set pdf_blob = 'other.pdf' where id = %L$q$, (select id from app.document_versions where document_id = pg_temp.k('SOP-012') and version = '3.0')), 'is locked');
  perform pg_temp.expect_error(format($q$update app.document_versions set retrain = false, retrain_reason = 'Typo' where id = %L$q$, (select id from app.document_versions where document_id = pg_temp.k('SOP-012') and version = '3.0')), 'retraining decision');
  perform pg_temp.expect_error(format($q$update app.document_versions set retrain = false where id = %L$q$, (select id from app.document_versions where document_id = pg_temp.k('VP-001'))), 'document_versions_check');
  perform pg_temp.expect_error(format($q$update app.document_versions set content = '[]' where id = %L$q$, (select id from app.document_versions where document_id = pg_temp.k('SOP-012') and version = '3.0')), 'is locked');
  perform pg_temp.expect_error(format($q$update app.document_versions set state = 'Draft' where id = %L$q$, (select id from app.document_versions where document_id = pg_temp.k('SOP-012') and version = '3.0')), 'can only become');
  perform pg_temp.expect_error(format($q$update app.document_versions set state = 'Effective' where id = %L$q$, (select id from app.document_versions where document_id = pg_temp.k('SOP-012') and version = '2.1')), 'cannot change state');
  perform pg_temp.expect_error(format($q$update app.document_versions set change_request_id = null where id = %L$q$, (select id from app.document_versions where document_id = pg_temp.k('VP-001'))), 'change request behind version');
end $$;

\echo '9. Signatures are insert-only and only come from Adobe Sign (or KSTARRS); record numbers are gap-free'
do $$ begin
  perform pg_temp.expect_error('update app.signatures set meaning = ''Reviewed''', 'permission denied|insert-only');
  perform pg_temp.expect_error(format($q$insert into app.signatures (tenant_id, record_type, record_id, record_number, user_id, meaning, signed_at, source, content_sha256, statement)
    values (app.current_tenant(), 'document', %L, 'SOP-012', %L, 'Approved', now(), 'in_app', 'x', 'Signed in the app')$q$, pg_temp.k('SOP-012'), pg_temp.k('vic')), 'signatures_source_check');
  assert app.next_number('WI') = 'WI-005' and app.next_number('WI') = 'WI-006', 'numbering not sequential';
end $$;

\echo '10. SharePoint: a published file never moves; a finished sync run and a resolved integrity alert are fixed; neither is ever deleted'
do $$ declare v uuid; r uuid; a uuid; begin
  select id into v from app.document_versions where document_id = pg_temp.k('VEN-001');
  update app.document_versions set published_item_id = 'item-1', published_at = now(), publish_status = 'published' where id = v;
  perform pg_temp.expect_error(format($q$update app.document_versions set published_item_id = 'item-2' where id = %L$q$, v), 'published file');
  perform pg_temp.expect_error(format($q$update app.document_versions set published_at = now() - interval '1 day' where id = %L$q$, v), 'publish time');
  perform pg_temp.expect_error(format($q$update app.document_versions set pdf_source_tag = 'x' where id = %L$q$, v), 'PDF source');
  insert into app.sync_runs (tenant_id, library) values (app.current_tenant(), 'controlled') returning id into r;
  update app.sync_runs set finished_at = now(), outcome = 'ok', delta_token = 't1' where id = r;
  perform pg_temp.expect_error(format($q$update app.sync_runs set delta_token = 't2' where id = %L$q$, r), 'finished sync run');
  perform pg_temp.expect_error(format($q$delete from app.sync_runs where id = %L$q$, r), 'permission denied|cannot be deleted');
  insert into app.integrity_alerts (tenant_id, kind, library, item_id, detail) values (app.current_tenant(), 'outside-change', 'controlled', 'item-1', 'Changed outside VeQMS') returning id into a;
  perform pg_temp.expect_error(format($q$update app.integrity_alerts set detail = 'Nothing to see' where id = %L$q$, a), 'only the resolution');
  perform pg_temp.expect_error(format($q$update app.integrity_alerts set resolved_at = now() where id = %L$q$, a), 'integrity_alerts_check');
  update app.integrity_alerts set resolved_at = now(), resolved_by = pg_temp.k('vic'), resolution = 'Restored from the locked PDF' where id = a;
  perform pg_temp.expect_error(format($q$update app.integrity_alerts set resolution = 'Changed my mind' where id = %L$q$, a), 'resolved integrity alert');
  perform pg_temp.expect_error(format($q$delete from app.integrity_alerts where id = %L$q$, a), 'permission denied|cannot be deleted');
end $$;

\echo '11. Pilot: passwords only as hashes and never deleted; stored files are write-once; simulated signatures only where the tenant allows them'
do $$ declare k text := 'test/' || gen_random_uuid() || '.pdf'; begin
  perform pg_temp.expect_error(format($q$insert into app.local_credentials (user_id, tenant_id, password_hash) values (%L, %L, 'plain-text')$q$, pg_temp.k('daniel'), pg_temp.k('tenant')), 'local_credentials_password_hash_check');
  insert into app.local_credentials (user_id, tenant_id, password_hash) values (pg_temp.k('daniel'), pg_temp.k('tenant'), 'scrypt$32768$8$1$c2FsdA==$aGFzaA==');
  perform pg_temp.expect_error(format($q$delete from app.local_credentials where user_id = %L$q$, pg_temp.k('daniel')), 'permission denied');
  insert into app.file_store (key, content_type, bytes, sha256, size) values (k, 'application/pdf', '\x25504446', repeat('a', 64), 4);
  perform pg_temp.expect_error(format($q$insert into app.file_store (key, content_type, bytes, sha256, size) values (%L, 'application/pdf', '\x00', %L, 1)$q$, k, repeat('b', 64)), 'duplicate key');
  perform pg_temp.expect_error(format($q$update app.file_store set bytes = '\x00' where key = %L$q$, k), 'permission denied|insert-only');
  perform pg_temp.expect_error(format($q$delete from app.file_store where key = %L$q$, k), 'permission denied|insert-only');
  update app.settings set allow_simulated_signatures = false where tenant_id = app.current_tenant();
  perform pg_temp.expect_error(format($q$insert into app.signatures (tenant_id, record_type, record_id, record_number, user_id, meaning, signed_at, source, content_sha256, statement)
    values (app.current_tenant(), 'document', %L, 'SOP-012', %L, 'Approved', now(), 'simulated', 'x', 'Simulated')$q$, pg_temp.k('SOP-012'), pg_temp.k('vic')), 'simulated signatures are not allowed');
  update app.settings set allow_simulated_signatures = true where tenant_id = app.current_tenant();
  insert into app.signatures (tenant_id, record_type, record_id, record_number, user_id, meaning, signed_at, source, content_sha256, statement)
    values (app.current_tenant(), 'document', pg_temp.k('SOP-012'), 'SOP-012', pg_temp.k('vic'), 'Approved', now(), 'simulated', 'x', 'Simulated (not Part 11)');
end $$;

\echo '12. Amendment requests: what was asked never changes, a decision is recorded once, a rejection needs a note, closed requests are final, never deleted'
do $$ declare a uuid; begin
  insert into app.amendment_requests (tenant_id, number, document_id, version_at_request, raised_by, reason, description, priority, size, target_at)
    values (app.current_tenant(), 'AR-T01', pg_temp.k('SOP-012'), '3.0', pg_temp.k('daniel'), 'Error or correction', 'Step 4 names the old backup tool', 1, 'Minor', now() + interval '5 days') returning id into a;
  perform pg_temp.expect_error(format($q$update app.amendment_requests set description = 'Something else entirely' where id = %L$q$, a), 'cannot change');
  perform pg_temp.expect_error(format($q$update app.amendment_requests set state = 'Rejected', decided_by = %L, decided_at = now() where id = %L$q$, pg_temp.k('vic'), a), 'amendment_requests_check');
  perform pg_temp.expect_error(format($q$update app.amendment_requests set state = 'Completed', completed_at = now() where id = %L$q$, a), 'amendment_requests_check|cannot go from');
  update app.amendment_requests set state = 'Rejected', decided_by = pg_temp.k('vic'), decided_at = now(), decision_note = 'Will be combined into SOP-018' where id = a;
  perform pg_temp.expect_error(format($q$update app.amendment_requests set decision_note = 'Changed my mind' where id = %L$q$, a), 'is closed');
  perform pg_temp.expect_error(format($q$delete from app.amendment_requests where id = %L$q$, a), 'permission denied|cannot be deleted');
end $$;

\echo '13. Periodic reviews: a superseded review names the open one replacing it, a closed review is final, never deleted; only a request raised for a review is withdrawn, with the reason'
do $$ declare r1 uuid; r2 uuid; a uuid; b uuid; begin
  select id into r1 from app.periodic_reviews where number = 'PR-034';
  insert into app.periodic_reviews (tenant_id, number, document_id, reviewer_id, due_at)
    select app.current_tenant(), 'PR-T01', document_id, reviewer_id, due_at + interval '1 year' from app.periodic_reviews where id = r1 returning id into r2;
  insert into app.amendment_requests (tenant_id, number, document_id, version_at_request, raised_by, reason, description, priority, size, target_at, periodic_review_id)
    values (app.current_tenant(), 'AR-T02', pg_temp.k('POL-001'), '2.0', null, 'Periodic review', 'Periodic review due: check it is still fit for purpose', 2, 'Minor', now() + interval '30 days', r1) returning id into a;
  perform pg_temp.expect_error(format($q$update app.periodic_reviews set state = 'Superseded' where id = %L$q$, r1), 'periodic_reviews_superseded');
  perform pg_temp.expect_error(format($q$update app.periodic_reviews set state = 'Superseded', closed_at = now(), superseded_by = %L where id = %L$q$, r1, r1), 'periodic_reviews_superseded');
  update app.periodic_reviews set state = 'Superseded', closed_at = now(), superseded_by = r2 where id = r1;
  perform pg_temp.expect_error(format($q$update app.periodic_reviews set due_at = now() where id = %L$q$, r1), 'is closed');
  perform pg_temp.expect_error(format($q$update app.periodic_reviews set state = 'Open', closed_at = null, superseded_by = null where id = %L$q$, r1), 'is closed');
  perform pg_temp.expect_error(format($q$update app.periodic_reviews set document_id = %L where id = %L$q$, pg_temp.k('SOP-012'), r2), 'cannot change its number or document');
  perform pg_temp.expect_error(format($q$delete from app.periodic_reviews where id = %L$q$, r2), 'permission denied|cannot be deleted');
  perform pg_temp.expect_error(format($q$update app.amendment_requests set state = 'Withdrawn', withdrawn_at = now() where id = %L$q$, a), 'amendment_requests_withdrawn');
  perform pg_temp.expect_error(format($q$update app.amendment_requests set periodic_review_id = %L where id = %L$q$, r2, a), 'cannot change');
  update app.amendment_requests set state = 'Withdrawn', withdrawn_at = now(), decision_note = 'Withdrawn automatically: PR-034 was closed' where id = a;
  perform pg_temp.expect_error(format($q$update app.amendment_requests set state = 'Requested', withdrawn_at = null where id = %L$q$, a), 'is closed');
  insert into app.amendment_requests (tenant_id, number, document_id, version_at_request, raised_by, reason, description, priority, size, target_at)
    values (app.current_tenant(), 'AR-T03', pg_temp.k('POL-001'), '2.0', pg_temp.k('daniel'), 'Other', 'Add the new supplier clause', 2, 'Minor', now() + interval '30 days') returning id into b;
  perform pg_temp.expect_error(format($q$update app.amendment_requests set state = 'Withdrawn', withdrawn_at = now(), decision_note = 'Tidying up' where id = %L$q$, b), 'amendment_requests_withdrawn');
end $$;

\echo '14. Audit chain still verifies after all the tests (except the deliberate tamper, entry 5)'
do $$ declare r record; begin select * into r from app.verify_audit_chain(); assert r.broken_at = 5, 'unexpected chain state'; end $$;
reset role;
\echo 'All database invariants hold.'
