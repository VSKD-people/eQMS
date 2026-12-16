# 03 · API contract (Phase 1)

The API is the only thing that touches the database. The web app calls it from its server (never from the
browser), passing the signed-in user's Microsoft Entra ID access token. All JSON; dates are ISO 8601 UTC strings.

- Base path: `/api/v1`
- Auth: `Authorization: Bearer <Entra access token for the API>` (audience = the API app registration).
  Development only (`DEV_AUTH=1` and `NODE_ENV` not `production`): `X-Dev-User: dev-vic` picks a seeded persona.
- Errors: `{ "error": { "code": "conflict", "message": "Plain-English reason" } }` with 400, 401, 403, 404, 409 or 500.
  Database rule violations (locked records, allowance used up, segregation of duties) come back as 409 or 403 with
  the rule's message.
- Every request runs in one database transaction with the tenant and the acting user set (row-level security).

## Shared shapes

```ts
type Person = { id: string; name: string };
type Role = 'admin' | 'qm' | 'author' | 'reviewer' | 'approver' | 'process' | 'employee' | 'auditor';

type Me = { user: { id: string; name: string; email: string; initials: string; jobTitle: string | null; roles: Role[]; groups: string[]; clearance: string };
            permissions: string[]; tenant: { id: string; name: string };
            via: 'Microsoft 365 single sign-on' | 'Development sign-in'; esignMode: 'live' | 'mock'; sharepointMode: 'live' | 'mock' };

type Task = { id: string; kind: 'esign' | 'send-approval' | 'training' | 'review-doc' | 'author' | 'resubmit' | 'effectiveness' | 'qe-assess' | 'fyi' | string;
              recordType: 'document' | 'capa' | 'quality_event'; recordId: string; recordNumber: string; title: string;
              dueAt: string | null; note: string | null; ref: string | null; fyi: boolean };

type DocumentSummary = { id: string; number: string; title: string; docType: string; state: string; classification: string;
                         owner: Person; currentVersion: string; effectiveVersion: string | null; updatedAt: string };

type Audience = { groups: string[]; roles: Role[]; users: Person[]; daysToComplete: number; quiz: boolean };

type Signer = { userId: string; name: string; roleLabel: string; meaning: 'Authored' | 'Reviewed' | 'Approved'; routingOrder: number;
                status: 'waiting' | 'sent' | 'signed' | 'declined' | 'cancelled'; signedAt: string | null };

type AgreementSummary = { id: string; providerAgreementId: string | null; recordType: string; recordNumber: string; version: string | null;
                         subject: string; purpose: string; status: 'sent' | 'completed' | 'declined' | 'cancelled';
                         sentBy: Person; sentAt: string; completedAt: string | null; transactionNo: number; allowanceYear: number;
                         signed: number; signers: Signer[]; correctionOf: string | null; reason: string | null };

type Agreement = AgreementSummary & {
  verification: { footer: true; version: true; documentId: true; dates: true; note: string; by: string; at: string };
  events: { at: string; type: string; user: Person | null; detail: string | null; source: 'app' | 'webhook' | 'poll' }[];
  files: { original: { sha256: string }; signed: { sha256: string } | null; auditReport: { sha256: string } | null };
};

type Allowance = { allowance: number; used: number; remaining: number; low: boolean; exhausted: boolean; year: number; from: string; to: string };

type TrainingRecord = { id: string; user: Person; documentId: string; documentNumber: string; title: string; version: string;
                        allocatedBy: Person | null /* null = System */; allocReason: string; assignedAt: string; dueAt: string | null;
                        completedAt: string | null; statement: string | null; quizResult: string | null; via: string | null;
                        agreementId: string | null; correctionOf: string | null; correctionReason: string | null; noRetrain: boolean;
                        closedAt: string | null; closedReason: string | null;
                        status: 'Assigned' | 'Overdue' | 'Complete' | 'Superseded' | 'Withdrawn' | 'Corrected' | 'Correction' | 'Obsolete';
                        changeSummary: string | null /* what changed in this version, shown to the trainee */ };

type AuditEntry = { seq: number; at: string; actor: string; action: string; objectType: string; objectId: string; summary: string; before: unknown; after: unknown };
```

## Endpoints

### Session, tasks, people
| Method | Path | Who | Returns |
|---|---|---|---|
| GET | `/health` (no auth, no prefix) | anyone | `{ ok: true }` |
| GET | `/ready` (no auth, no prefix) | anyone | `{ ok: true }` once the database answers |
| GET | `/me` | signed in | `Me` (also `mode`: development, pilot or production; `authMode`: entra or local; `mustChange`) |
| POST | `/auth/local/login` (no auth, no prefix; `AUTH_MODE=local` only, else 404) | anyone | `{ email, password }` → `{ token, expiresAt, mustChange, name, email }`, or 401 with one message for every cause. Every attempt is audited; five wrong passwords lock the account for 15 minutes |
| POST | `/auth/password` | signed in, `AUTH_MODE=local` | `{ current, next }` → `{ token, expiresAt }`. Ends every other session. With a temporary password, this and `/me` are the only calls allowed |
| GET | `/tasks` | signed in | `Task[]` (open, assigned to me) |
| GET | `/notifications` | signed in | `{ id, kind, title, body, href, createdAt, readAt }[]` |
| POST | `/notifications/:id/read` | signed in | `204` |
| GET | `/users` | signed in | qm, admin, auditor, process: `{ id, name, email, jobTitle, status, roles, groups, clearance }[]` (everyone). Others: `{ id, name, jobTitle, status, roles, groups }[]`, active people only, for picking reviewers, approvers and audiences |
| GET | `/users/:id` | self, training.org, admin.users | `{ id, name, email, jobTitle, status, roles, groups, clearance, managerId }` |
| GET | `/groups` | signed in | `{ id, name, description, members: number }[]` |
| GET | `/groups/:id` | signed in | `{ id, name, description, fromEntra, members: { id, name, email?, jobTitle, status, addedAt }[], owns: { number, title }[], trains: { number, title }[] }`. Email addresses for qm, admin, auditor and process only |

### Users and roles (admin.users)
Nobody changes their own roles, groups or access. A System Administrator can't also hold Approver or Quality
Manager (segregation of duties). Every change is audited with old and new values and reconciles training at once.

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/users` | `{ email, name, jobTitle?, roles: Role[], groups: string[], managerId?, clearance?, temporaryPassword? }` | `{ id, training: { added, closed } }` (for tenants without SCIM). `temporaryPassword` is required with `AUTH_MODE=local` |
| POST | `/users/:id/password` | `{ temporaryPassword, reason }` | `{ ok: true }`. `AUTH_MODE=local` only: resets a password (and any lock); ends the person's sessions; must be changed at the next sign-in. Not for your own account |
| PUT | `/users/:id/roles` | `{ roles: Role[], reason }` | `{ roles, training }` (the person is notified) |
| PUT | `/users/:id/groups` | `{ groups: string[] }` (group names) | `{ groups, training }` |
| PUT | `/users/:id/status` | `{ status: 'active'|'revoked'|'left', reason }` | `{ status, training }`. Revoked or left also ends every session at once |
| POST | `/users/:id/revoke-sessions` | | `{ ok: true }` (tokens issued before now are refused) |
| POST | `/groups` | `{ name, description? }` | `{ id }`. Names are unique (ignoring case) and can't be changed afterwards: audiences refer to groups by name |
| PUT | `/groups/:id` | `{ description }` | `{ ok: true }` |
| PUT | `/groups/:id/members` | `{ userIds: string[], reason }` | `{ added, removed, training }`. The whole member list; refused for a group synchronised from Entra ID and for a change to your own membership |
| POST | `/groups/import` | `{ csv, dryRun }` | `{ dryRun, rows, valid, groupsCreated, added, problems }`. One `Group,Email` row per membership (header optional). Creates missing groups; never removes anyone. `dryRun: true` changes nothing |

### Documents (Route 1 starts here)
| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/documents?state=&type=&q=` | | `DocumentSummary[]` (classification-filtered) |
| GET | `/document-types` | | `{ type, prefix }[]` |
| GET | `/reviews-due?within=&type=` | | `ReviewDue[]`: every open periodic review, soonest first (obsolete documents left out, classification-filtered). `within` = days ahead (0 to 3660; overdue reviews always included); `type` = a document type. Each: `{ id, number, dueAt, daysLeft, status: 'Overdue'|'Due soon'|'Upcoming', reviewer, document: { id, number, title, docType, state, classification }, owner, owningGroup, effectiveVersion, issuedAt, amendment: { id, number, state, forReview } | null }`. "Due soon" is within 30 days (`REVIEW_REQUEST_DAYS`), when the daily job raises a request; `amendment` is the request raised for this review (`forReview`), else any open request on the document. A document has one open review, its current version's: when a new version becomes Effective the earlier review closes as Superseded (RULE-17), so it isn't listed |
| POST | `/documents` | `{ docType, title, classification, ownerId, process, tags?, audience?, owningGroupId? }` | `{ id, number }`; opens a change request for v0.1 |
| PUT | `/documents/:number/owning-group` | `{ groupId: string | null }` | `{ owningGroup }`. The owner or a Quality Manager; audited |
| POST | `/documents/:number/amendments` | `{ reason: 'Periodic review'|'Process change'|'Error or correction'|'Regulatory or audit'|'Other', description, priority: 1|2, size: 'Major'|'Minor' }` | `{ id, number }`. Anyone signed in except the auditor. The owner, the owning group and the Quality Managers are told; the owner and Quality Managers get a task to decide |
| GET | `/documents/:number` | | document detail (below) |
| PUT | `/documents/:number/draft` | `{ content?: {t:'h'|'p', x:string}[], summary }` | `204` (draft only). With `content` (mock SharePoint: text written in VeQMS) it clears a PDF made from the old text. Without it, only the change summary: with live SharePoint the text is in Word, and sending `content` is refused |
| POST | `/documents/:number/pdf` | `{ reviewers: string[], approvers: string[] }` | `{ sha256 }`. Submit, step 1: saves the people, converts the draft to PDF with a signature field per signer, hashes and locks it (the version hash becomes the PDF hash). With live SharePoint the Word file is converted by SharePoint and the signature page added. Segregation-of-duties problems are refused here and logged |
| POST | `/documents/:number/submit` | `{ verification: { footer, version, documentId, dates, note? }, pdfSha256 }` | `204` → In review, or In approval if no reviewers. Submit, step 2: the four checks on the locked PDF; `pdfSha256` must be the PDF the author was shown, and (live SharePoint) the Word file must not have changed since |
| POST | `/documents/:number/review` | `{ comment? }` | `204` (the last reviewer moves it to In approval) |
| POST | `/documents/:number/approve` | `{ retrain: boolean, reason?, comment? }` | `{ sent }`. A QA approver approves in VeQMS. `retrain: false` needs a reason. The last approval sends the locked PDF to Adobe Sign at once (one transaction, every signer) → Signing; if the send fails, the approval rolls back |
| POST | `/documents/:number/send-back` | `{ reason }` | `204` → Draft. A reviewer, approver, the owner, the author or a Quality Manager, while In review or In approval |
| POST | `/documents/:number/versions` | `{ kind: 'major'|'minor', summary }` | `{ version, changeRequest }` (opens a change request) |
| GET | `/documents/:number/approval-plan?reviewers=id,id&approvers=id,id` | | `{ subject, signers: Signer[], problems: string[], allowance: Allowance }` (the saved people when the lists are left out) |
| PUT | `/documents/:number/audience` | `{ groups, roles, users: string[], daysToComplete, quiz }` | `{ added, closed }` |
| GET | `/documents/:number/pdf?version=` | | `application/pdf`: the locked PDF (the one checked, signed and published); a draft not yet converted gets a preview without signature fields |
| GET | `/documents/:number/training?all=1` | | `TrainingRecord[]` for the effective version (all versions with `all=1`) |
| GET | `/documents/:number/quiz` | | `{ questions: { q: string; options: string[] }[] }` (no answers) |

Document detail:
```ts
{ id, number, title, docType, state, classification, process, tags, owner: Person, author: Person, effectiveAt, approvalDue,
  owningGroup: { id, name } | null, firstIssuedAt /* first version approved */, nextReviewAt /* latest open periodic review */,
  amendments: { id, number, state, priority, reason, description, targetAt, raisedAt }[] /* newest 20 */,
  versions: { id, version, kind, state, summary, createdAt, approvedAt, agreementId, migratedFrom,
    published: { status /* pending, published, superseded, failed */, webUrl, at } | null }[],
  draft: { webUrl, editedAt } | null /* the Word file in the SharePoint Drafts library */,
  current: { version, state, summary, content: { t: 'h'|'p'; x: string }[], contentSha256,
    pdf: { sha256, checkedAt } | null /* the locked PDF */, retrain, retrainReason, changeRequest: { number, state } | null },
  reviewers: { user: Person; status; reviewedAt }[],
  approvers: { user: Person; position: 1|2; status /* Waiting, To approve, Approved, Signed */; decidedAt; retrain; retrainReason }[],
  audience: Audience, agreement: AgreementSummary | null /* open or most recent */,
  can: { edit, submit, review, approve, sendBack, sign, cancel, newVersion, changeAudience, requestAmendment, setOwningGroup: boolean } }
```

### Amendment requests
A request to change a controlled document, raised before anyone drafts. A Quality Manager or the document's owner
decides in VeQMS; the decision is audited but isn't a signature (the finished version is signed in Adobe Sign).

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/amendments?state=Requested,In progress&document=SOP-012` | | `Amendment[]`, open first, then by priority and target |
| GET | `/amendments/:id` | | `Amendment` |
| POST | `/amendments/:id/decision` | `{ approve: boolean, note?, taskOwnerId?, reviewerId? }` | Approve: `{ state: 'In progress', version, changeRequest }`: starts the new version (major or minor as requested) with the task owner as author, the reviewer pre-selected, and its change request; the document must be Effective. Reject: `{ state: 'Rejected' }`, needs a note. The person who raised it is told either way |

```ts
type Amendment = { id, number, document: { number, title }, versionAtRequest, raisedBy: { id | null, name } /* null: raised by the system */,
  raisedAt, reason, description, priority: 1|2, size: 'Major'|'Minor', targetAt, overdue, state: 'Requested'|'In progress'|'Completed'|'Rejected'|'Withdrawn',
  decidedBy, decidedAt, decisionNote /* for Withdrawn: the reason */, taskOwner, reviewer, newVersion, versionState, completedAt, withdrawnAt, can: { decide } }
```
The request completes when its version becomes Effective. The daily job flags requests past their target once, and
raises a request (reason Periodic review, priority 2) for each periodic review due within 30 days. Recording the
periodic review's own outcome is a separate Adobe Sign sign-off, built with the periodic review screens (Phase 2).

When a new version of a document becomes Effective (automation rule RULE-17, decision of 16 December 2026), its next
periodic review is scheduled (the review period for its type from that day) and any other open review of the document
closes as Superseded. A request the daily job raised for that review, still waiting for a decision, is withdrawn with
the reason; its decision tasks close and the owner and Quality Managers are told in the app. A request a person raised
is never withdrawn. Each step is audited against the document (`review.schedule`, `review.supersede`,
`amendment.withdraw`) and logged in `automation_runs`. The daily job runs the same closing step for documents left with
more than one open review (the latest stays open).

### CAPA and deviation closure (Route 1)
Phase 1 has the closure path only. The full CAPA and quality event screens are Phase 2.

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/capas`, `/capas/:number` | | `{ id, number, title, state, severity, owner, problem, effectivenessCriteria, effectivenessResult, effectivenessVerdict, effectivenessAt, closedAt, agreement: AgreementSummary | null }` |
| GET | `/quality-events`, `/quality-events/:number` | | `{ id, number, type, title, state, severity, owner, description, assessment, closureJustification, closedAt, agreement }` |
| GET | `/capas/:number/pdf?approver=`, `/quality-events/:number/pdf?approver=` | | `application/pdf`: the closure PDF as it would go into the agreement |
| POST | `/capas/:number/effectiveness` | `{ result, verdict: 'Effective'|'Not effective' }` | `204`. Effective: ready to send the closure. Not effective: back to Execution for more actions. Refused while a closure agreement is out |
| GET | `/capas/:number/approval-plan?approver=` | | as for documents |
| POST | `/capas/:number/agreements` | `{ verification, approverId }` | `AgreementSummary` |
| POST | `/quality-events/:number/closure` | `{ justification }` | `204` (deviations only) |
| GET | `/quality-events/:number/approval-plan?approver=` | | as for documents |
| POST | `/quality-events/:number/agreements` | `{ verification, approverId }` | `AgreementSummary` |

### Agreements, approvals register, Adobe Sign
| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/signing/allowance` | | `Allowance` (Adobe Sign transactions this allowance year) |
| GET | `/agreements?year=&status=&record=` | | `{ allowance: Allowance; items: AgreementSummary[] }`. The whole transactions log needs approvals.view; `record=POL-004` (one record's agreements) is open to anyone who can see that record |
| GET | `/agreements/:id` | | `Agreement` |
| POST | `/agreements/:id/cancel` | `{ reason }` | `AgreementSummary` (record returns with the reason) |
| POST | `/agreements/:id/refresh` | | `AgreementSummary` (polls Adobe Sign: fallback for a missed webhook) |
| GET | `/agreements/:id/files/:kind` | kind = `original` · `signed` · `audit-report` | `application/pdf` |
| GET | `/approvals/register` | | `AgreementSummary[]` (completed approvals) |
| GET, POST | `/webhooks/adobe-sign/:token` (no prefix, no bearer) | Adobe Sign webhook notification (POST) or verification of intent (GET) | `200` with the `X-AdobeSign-ClientId` echoed (header and `{ xAdobeSignClientId }`) when the token and client ID match; plain `404` otherwise. POST answers at once with `{ xAdobeSignClientId, queued }` (`queued: false` for a repeated notification ID); the queue worker then reads the agreement from Adobe Sign and acts on that |
| POST | `/agreements/:id/mock/sign` | | `AgreementSummary`. **Mock mode only** (`ADOBE_SIGN_MODE=mock`): signs as the caller when it is their turn; `403` in live mode |
| POST | `/agreements/:id/mock/decline` | `{ reason }` | `AgreementSummary`. Mock mode only |

Signers sign in Adobe Sign from the Adobe Sign email (remote signing). In live mode the app shows status only; it
never signs on anyone's behalf. The mock endpoints exist so development and UAT can walk the whole route without a
Adobe Sign account.

### Training (Route 2)
| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/training/my` | | `{ open: TrainingRecord[]; history: TrainingRecord[] }` |
| POST | `/training/records/:id/complete` | `{ confirm: true, quizAnswers?: number[] }` | `TrainingRecord` (trainee only; system time). `409` until the trainee has opened the PDF of that version since it was allocated |
| GET | `/training/records/:id/opened` | | `{ opened: boolean }`: whether the trainee has opened the PDF of the record's version |
| GET | `/training/records?userId=&documentNumber=&status=&all=1` | | `TrainingRecord[]` (training.org). Without `status`, only live records unless `all=1`; with `status`, every record in that status |
| GET | `/training/records/:id` | | `{ record: TrainingRecord; corrections: TrainingRecord[]; audit: AuditEntry[] }` |
| POST | `/training/records/:id/corrections` | `{ reason, retrain: boolean }` | `TrainingRecord` (Quality Manager) |
| GET | `/training/matrix?group=` | | `{ documents: {id, number, title, currentVersion}[]; people: {id, name, jobTitle}[]; cells: Record<userId, Record<documentId, { status, versionTrained, currentVersion, recordId, dueAt, completedAt, role: 'author'|'reviewer'|null } | null>> }` |
| POST | `/training/reminders` | | `{ sent, overdue }` (Quality Manager; also run daily by the scheduled job) |

### Reports, audit, settings
| Method | Path | Returns |
|---|---|---|
| GET | `/reports/:name.:format` name = `training-matrix` · `training-records` · `document-status` · `reviews-due` · `approvals-register` · `signing-transactions`; format = `xlsx` · `pdf`; same query filters as the screens (`training-matrix`: `group`, `show=outstanding`; `reviews-due`: `within`, `type`) | file, stamped "Generated (UTC) … by …", with a note line where the report has one (the matrix's key and filters), export logged. Matrix cells read like "Complete v3.1, 2026-06-25, author", "Due 2026-12-20" or "Overdue, due 2026-06-22" (UTC dates) |
| GET | `/audit?objectType=&objectId=&action=&before=&limit=` | `AuditEntry[]` newest first (audit.read; `before` = seq for paging; viewing is itself logged). Object types: Document, CAPA, Quality event, Training record, Training, User, Group, Settings, Report, Audit trail |
| GET | `/audit/verify` | `{ ok, entries, brokenAt, anchor: { anchored, seq, at, matches, problem } }`. `ok` is false if the chain is broken or doesn't match its latest anchor |
| GET | `/sharepoint` | `{ mode, runs: last sync per library, alerts: integrity alerts (open first), publishing: versions and their publish status }` (`audit.read`) |
| POST | `/sharepoint/sync` | Publishes waiting versions, then syncs both libraries now (`admin.settings`) |
| POST | `/sharepoint/alerts/:id/resolve` | `{ note }` (at least 10 characters). Quality Manager only (`integrity.resolve`); once |
| POST | `/sharepoint/versions/:id/republish` | A version whose publishing failed goes back in the queue (`integrity.resolve`) |
| POST | `/sharepoint/mock/outside-edit` | `{ number }`. Mock SharePoint only: simulates someone editing the published file outside VeQMS |
| GET / PUT | `/settings` | `{ signingAllowance, allowanceYearStartMonth, allowanceWarnAt, ackStatement, reminderDays, overdueRepeatDays, priority1Days?, priority2Days?, defaultReviewMonths?, reviewMonths? }` (PUT: qm, admin; logged with old and new values; the last four are left unchanged when left out; `reviewMonths` is `{ [documentType]: months }`). `ackStatement` must contain `{doc}` and `{version}`. GET also returns `signingGoLive` and `signatureStatement` (read-only) |

### SCIM 2.0 for Entra ID provisioning (no prefix)
`/scim/v2/Users` (GET with `filter=userName eq "…"`, POST), `/scim/v2/Users/:id` (GET, PATCH, PUT), `/scim/v2/Groups`
(GET, POST), `/scim/v2/Groups/:id` (GET, PATCH members), `DELETE /scim/v2/Users/:id` (marks a leaver; nothing is
deleted). Bearer = the SCIM secret from Key Vault. New users get the Employee role; other roles are granted in VeQMS.
`active: false` revokes access and ends sessions. Creating a user,
changing groups or deactivating a user reconciles training at once (new starters get every current version their
audience needs; leavers' open items close, records kept). Run Microsoft's SCIM validator before go-live.

## Configuration

API (`apps/api`), from environment variables (Key Vault references in Azure):

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string for the `veqms_app` login (no password with Entra auth) |
| `DATABASE_ENTRA_AUTH` | `1` to use the managed identity's token as the password (Azure Database for PostgreSQL) |
| `ENTRA_TENANT_ID` | Directory (tenant) ID |
| `ENTRA_API_AUDIENCE` | API app registration's Application ID URI or client ID |
| `DEV_AUTH` | `1` enables `X-Dev-User` (refused when `NODE_ENV=production`) |
| `ADOBE_SIGN_MODE` | `live` or `mock` (mock: nothing goes to Adobe Sign; signers act through the mock endpoints; development and UAT only; refused in production) |
| `ADOBE_SIGN_AUTH` | `oauth` (OAuth app and refresh token) or `integration-key` (Enterprise integration key) |
| `ADOBE_SIGN_API_ACCESS_POINT` | The account's API address, e.g. `https://api.eu1.adobesign.com/`. Required for `oauth`; discovered for an integration key if empty |
| `ADOBE_SIGN_DISCOVERY_URL` | Where to discover the API address: `https://api.adobesign.com` (default) or `https://api.adobesignsandbox.com` |
| `ADOBE_SIGN_CLIENT_ID`, `ADOBE_SIGN_CLIENT_SECRET`, `ADOBE_SIGN_REFRESH_TOKEN` | OAuth app and refresh token (secret and token in Key Vault) |
| `ADOBE_SIGN_INTEGRATION_KEY` | Enterprise integration key (Key Vault) |
| `ADOBE_SIGN_WEBHOOK_TOKEN` | 32+ random characters in the webhook URL (Key Vault). Required in live mode |
| `ADOBE_SIGN_WEBHOOK_CLIENT_ID` | Expected `X-AdobeSign-ClientId` on webhooks; defaults to `ADOBE_SIGN_CLIENT_ID` |
| `STORAGE_MODE` | `azure` or `local` |
| `STORAGE_ACCOUNT_URL`, `STORAGE_CONTAINER` | Blob storage for PDFs, signed PDFs and audit reports (immutable container) |
| `LOCAL_STORAGE_DIR` | folder for `local` mode |
| `SCIM_TOKEN` | bearer secret for the SCIM endpoint |
| `GRAPH_MAIL_FROM` | shared QMS mailbox for email notifications (empty = in-app only) |
| `APP_BASE_URL` | web app address, for links in notifications |
| `PORT` | default 8080 |
| `DATABASE_SSL` | `1` to require TLS without Entra auth (Entra auth always uses TLS) |
| `LOG_LEVEL` | default `info` |

Web (`apps/web`):

| Variable | Meaning |
|---|---|
| `API_BASE_URL` | internal address of the API (e.g. `http://veqms-api` inside Container Apps) |
| `ENTRA_TENANT_ID`, `ENTRA_WEB_CLIENT_ID`, `ENTRA_WEB_CLIENT_SECRET` | web app registration (confidential client, auth code + PKCE) |
| `ENTRA_API_SCOPE` | e.g. `api://<api-client-id>/access_as_user` |
| `SESSION_SECRET` | 32+ random bytes, base64; encrypts the session cookie |
| `APP_BASE_URL` | public address, for the redirect URI `/auth/callback` |
| `DEV_AUTH` | `1` shows the persona picker instead of Microsoft sign-in (never in production) |
