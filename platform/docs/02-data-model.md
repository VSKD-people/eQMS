# 02 · Data model

PostgreSQL 16, schema `app`, 43 tables. Migrations are in `packages/db/migrations` and run in order; each runs once
(`app.schema_migrations`). The demo seed is `packages/db/seed/001_demo.sql`; the invariant tests are
`packages/db/test/001_invariants.sql`.

## Roles and tenancy

| Database role | Used by | Can |
|---|---|---|
| `veqms_owner` | migrations, seed, imports | own the schema; switch on import mode |
| `veqms_app` | the API (its managed identity is granted this role) | select, insert and update on tenant tables; delete only on configuration that is replaced as a whole (audiences, reviewer and approver lists, group members, role assignments). No delete on quality records, no update on insert-only tables, cannot bypass row-level security |
| `veqms_readonly` | reporting, auditors' database access if ever needed | select |

Every tenant table has a `tenant_id` and a row-level security policy `tenant_id = app.current_tenant()`, forced
for the table owner too. `app.current_tenant()` and `app.current_actor()` read the transaction settings that
`withTenant` sets. Three tables have no tenant data and no row-level security: `tenant_directory` (Entra tenant ID →
VeQMS tenant), `agreement_directory` (Adobe Sign agreement ID → tenant, for webhooks) and `schema_migrations`.

## Tables by migration

| Migration | Tables |
|---|---|
| `000_roles_and_helpers` | roles, schema `app`, helper functions (`current_tenant`, `current_actor`, `import_mode`, `forbid_change`, `touch_updated_at`), `schema_migrations` |
| `001_core` | `tenants`, `tenant_directory`, `users`, `user_roles`, `role_requests`, `groups`, `group_members`, `settings`, `counters`, `audit_log`, `signatures`, `tasks`, `notifications`, `notification_log` |
| `002_documents_signing` | `templates`, `documents`, `document_versions`, `document_reviewers`, `document_approvers`, `document_comments`, `audience_groups`, `audience_roles`, `audience_users`, `agreements`, `agreement_directory`, `agreement_signers`, `agreement_events`, `signing_transactions` |
| `003_training` | `training_records`, `quiz_questions` |
| `004_quality_reviews_automation` | `change_requests`, `cr_actions`, `observations`, `quality_events`, `capas`, `capa_actions`, `evidence`, `periodic_reviews`, `record_links`, `automation_rules`, `automation_runs`, `dead_letters` |
| `005_rls_and_grants` | row-level security on every tenant table; grants |
| `006_webhook_inbox` | `webhook_inbox`: Adobe Sign notifications queued for the worker, unique per notification ID. No tenant (like `agreement_directory`); the API can't delete from it |
| `007_audit_anchors` | `audit_anchors`: each anchor written to the `records` container (tenant, entry number, hash, time, blob key); insert-only |
| `008_sharepoint` | `documents.draft_item_id`, `draft_web_url`, `draft_edited_at` (the Word file); `document_versions.pdf_source_tag`, `published_item_id`, `published_web_url`, `published_at`, `publish_status`, `publish_attempts`, `publish_error`; `sync_runs` (one row per delta sync, with the token to resume from); `integrity_alerts` (outside changes, missing files, hash mismatches, failed publishing). See [10 · SharePoint](10-sharepoint.md) |
| `009_pilot` | `local_credentials` (email and password sign-in: scrypt hash, must-change flag, failed count, lock, when the password was set); `file_store` (files kept in the database, write-once); `settings.allow_simulated_signatures`; `simulated` added to `agreements.provider` and `signatures.source`. See [11 · Configuration](11-configuration.md) |
| `010_amendments_and_groups` | `amendment_requests` (a request to change a document: reason, description, priority 1 or 2, major or minor, target date; the decision, task owner, reviewer and the version it produced; the periodic review that raised it, if any); `documents.owning_group_id`; `settings.review_months` (by document type), `default_review_months`, `priority1_days`, `priority2_days` |
| `011_review_supersede` | `periodic_reviews.state` gains `Superseded`, with `closed_at` and `superseded_by` (the review that replaces it); `periodic_review_guard`; `amendment_requests.state` gains `Withdrawn`, with `withdrawn_at` (decision of 16 December 2026, automation rule RULE-17) |

## Rules enforced in the database

| Rule | How |
|---|---|
| IP address and device kept apart | `audit_log.client_info_id` (covered by the hash) links to `audit_client_info` (IP, user agent), which the API can't change or delete; `app.purge_client_info()` deletes rows after `settings.client_info_retention_days`, and the chain still verifies |
| Audit log is append-only and tamper-evident | `audit_log` insert trigger takes a per-tenant advisory lock, numbers entries without gaps (`seq`), and stores `hash = sha256(previous hash + entry)`. Update and delete are refused. `app.verify_audit_chain()` recomputes the chain and returns the first broken entry |
| Everything important is audited | Triggers on training records; the API calls `app.audit()` for every other change, inside the same transaction |
| Signatures are insert-only and only from Adobe Sign | `signatures` refuses update and delete. `source` is `adobe`, or `kstarrs` for migrated approvals: nothing is signed inside VeQMS |
| Training records | `training_guard`: system sets `assigned_at` and `completed_at`; only the trainee (`app.current_actor()`) can complete their own record (SQLSTATE P0003); a completed or closed record can't change; nothing is deleted. Corrections are new rows with `correction_of`. One live record per person, document and version (partial unique index) |
| Adobe Sign agreements | Must carry the four verification ticks (check constraint); one open agreement per record (partial unique index); subject, PDF hash, verification, sender and record fixed once sent; completed, declined and cancelled are final; completed needs the signed PDF and audit report hashes; declined and cancelled need a reason |
| Adobe Sign transactions | `signing_transactions` numbers each transaction within its allowance year under an advisory lock and refuses a transaction beyond the allowance (SQLSTATE P0002). Insert-only |
| Document versions | Content, locked PDF (`pdf_blob`) and the author's four checks (`verification`) fixed once out of draft; the retraining decision (`retrain`, with `retrain_reason` required when false) fixed once signing starts; approved versions only move to Superseded or Obsolete; the change request behind a version (`change_request_id`) can't change |
| Pilot placeholders | A password is stored only as a scrypt hash and a credentials row is never deleted; stored files are write-once; a simulated signature is refused unless the organisation's settings allow it (on for the pilot, off for production) |
| SharePoint | A version's published file and publish time are set once; its PDF source tag is fixed with the PDF; a finished sync run can't change; an integrity alert can only be resolved, once, with a note; neither is ever deleted |
| Amendment requests | `amendment_guard`: what was asked (document, version, reason, description, priority, size, who and when, the periodic review that raised it) never changes; the decision (who, when, note, task owner, reviewer, version) is recorded once; a rejection needs a note; only Requested → In progress, Rejected or Withdrawn, and In progress → Completed; only a request raised for a periodic review can be withdrawn, with no decision recorded and a note giving the reason; a completed, rejected or withdrawn request is final; never deleted |
| Periodic reviews | `periodic_review_guard`: a review keeps its number and document; a Superseded review names the review that replaces it and when it closed; a completed or superseded review is final; never deleted |
| Training that still counts | `app.training_versions(document)`: the effective version plus earlier versions back to the last one that needed retraining. Training on any of them counts, so a no-retraining version allocates nobody new |
| Record numbers | `app.next_number(prefix)` from `counters`, gap-free per tenant |
| Import mode | `app.import_mode()` is true only for `veqms_owner` with `app.import_mode = 'on'`. It allows historical dates on migrated records (training, transactions). The API role can never use it |

Errors from these rules come back to the API as SQLSTATE `P0001` (rule broken, HTTP 409), `P0002` (allowance used
up, 409), `P0003` (not yours to confirm, 403) or `42501` (permission denied, 403).

## Key relationships

- `documents` 1 — n `document_versions`; the current version is the newest; at most one is Effective.
- `documents` — `audience_groups` / `audience_roles` / `audience_users` decide who must read the effective version.
  `training_days` and `training_quiz` on the document set the due period and whether the quiz applies.
- `agreements` belong to one record (`record_type` + `record_id`): a document version, a CAPA or a quality event.
  `agreement_signers` hold the signing order; `agreement_events` the history; `signing_transactions` the transaction number.
  `correction_of` links a resend to the cancelled or declined agreement it replaces.
- `training_records` belong to a person, a document and a version; `agreement_id` is set for records created from an
  approval agreement (author and reviewers).
- `amendment_requests` belong to a document; `version_id` → the version an approved request started (its change
  request follows from that version); `periodic_review_id` → the periodic review that raised it. The request completes
  when that version is Effective.
- `periodic_reviews` belong to a document; one is open per document, the current version's. When a new version becomes
  Effective, its review is created and any other open one closes with `superseded_by` → the new review (RULE-17).
- `documents.owning_group_id` → `groups`: the group told when someone requests an amendment.
- `capas.source_event_id` → `quality_events`; `capas.closure_agreement_id` and `quality_events.closure_agreement_id`
  → the open closure agreement.

## Changing the schema

- Add a new numbered migration; never edit one that has run anywhere outside a developer's machine.
- New tenant tables need a `tenant_id`, an entry in the row-level security loop in `005` (or a later migration that
  does the same), and grants. Add an invariant test.
- Run `npm run db:test` (needs `psql` and a PostgreSQL 16 server) before you push.
