// Response shapes from the VeQMS API (docs/03-api.md). Keep in step with the API.
import type { Role } from '@veqms/domain';

export type Person = { id: string; name: string };

export type Me = {
  user: { id: string; name: string; email: string; initials: string; jobTitle: string | null; roles: Role[]; groups: string[]; clearance: string };
  permissions: string[];
  tenant: { id: string; name: string };
  esignMode?: 'live' | 'mock';   // 'mock': Adobe Sign not connected; signatures are simulated (not Part 11)
  sharepointMode?: 'live' | 'mock' | 'off';   // 'mock': a local folder stands in; 'off': not connected. Either way drafts are written in VeQMS
  mode?: 'development' | 'pilot' | 'production';
  authMode?: 'entra' | 'local';  // 'local': email and password accounts held in VeQMS
  mustChange?: boolean;          // signed in with a temporary password
};

// GET /sharepoint (Administration): last sync of each library, publishing, integrity alerts.
export type SharePointOverview = {
  mode: 'live' | 'mock' | 'off';
  runs: { library: string; startedAt: string; finishedAt: string | null; outcome: string; changes: number; alerts: number; error: string | null }[];
  alerts: { id: string; raisedAt: string; kind: string; library: string | null; detail: string; document: string | null; version: string | null;
    resolvedAt: string | null; resolution: string | null; resolvedBy: string | null }[];
  publishing: { versionId: string; number: string; version: string; status: string; attempts: number; error: string | null; publishedAt: string | null; webUrl: string | null }[];
};

export type Task = {
  id: string; kind: string; recordType: 'document' | 'capa' | 'quality_event'; recordId: string; recordNumber: string; title: string;
  dueAt: string | null; note: string | null; ref: string | null; fyi: boolean;
};

export type DocumentSummary = {
  id: string; number: string; title: string; docType: string; state: string; classification: string;
  owner: Person; currentVersion: string; effectiveVersion: string | null; updatedAt: string;
};

// GET /reviews-due: open periodic reviews, soonest first.
export type ReviewDue = {
  id: string; number: string; dueAt: string; daysLeft: number; status: 'Overdue' | 'Due soon' | 'Upcoming'; reviewer: Person;
  document: { id: string; number: string; title: string; docType: string; state: string; classification: string };
  owner: Person; owningGroup: string | null; effectiveVersion: string | null; issuedAt: string | null;
  amendment: { id: string; number: string; state: string; forReview: boolean } | null;
};

export type Audience = { groups: string[]; roles: Role[]; users: Person[]; daysToComplete: number; quiz: boolean };

export type Signer = {
  userId: string; name: string; roleLabel: string; meaning: 'Authored' | 'Reviewed' | 'Approved'; routingOrder: number;
  status: 'waiting' | 'sent' | 'signed' | 'declined' | 'cancelled'; signedAt: string | null;
};

export type AgreementSummary = {
  id: string; provider?: 'adobe' | 'simulated'; providerAgreementId: string | null; recordType: string; recordNumber: string; version: string | null;
  subject: string; purpose: string; status: 'sent' | 'completed' | 'declined' | 'cancelled';
  sentBy: Person; sentAt: string; completedAt: string | null; transactionNo: number; allowanceYear: number;
  signed: number; signers: Signer[]; correctionOf: string | null; reason: string | null;
};

export type Agreement = AgreementSummary & {
  verification: { footer: true; version: true; documentId: true; dates: true; note: string; by: string; at: string };
  events: { at: string; type: string; user: Person | null; detail: string | null; source: 'app' | 'webhook' | 'poll' }[];
  files: { original: { sha256: string }; signed: { sha256: string } | null; auditReport: { sha256: string } | null };
};

export type Allowance = { allowance: number; used: number; remaining: number; low: boolean; exhausted: boolean; year: number; from: string; to: string };

export type Block = { t: 'h' | 'p'; x: string };

export type DocumentDetail = {
  id: string; number: string; title: string; docType: string; state: string; classification: string; process: string; tags: string[];
  owner: Person; author: Person; effectiveAt: string | null; approvalDue: string | null;
  owningGroup: { id: string; name: string } | null;   // told of amendment requests
  firstIssuedAt: string | null; nextReviewAt: string | null;
  amendments: { id: string; number: string; state: AmendmentState; priority: 1 | 2; reason: string; description: string; targetAt: string; raisedAt: string }[];
  versions: { id: string; version: string; kind: string; state: string; summary: string; createdAt: string; approvedAt: string | null; agreementId: string | null; migratedFrom: string | null;
    published: { status: string; webUrl: string | null; at: string | null } | null }[];
  draft: { webUrl: string | null; editedAt: string | null } | null;   // the Word file in the SharePoint Drafts library
  // pdf: the locked PDF made at submit (its hash is contentSha256); checkedAt: when the author made the four checks.
  current: { version: string; state: string; summary: string; content: Block[]; contentSha256: string; pdf: { sha256: string; checkedAt: string | null } | null;
    retrain: boolean; retrainReason: string | null; changeRequest: { number: string; state: string } | null };
  reviewers: { user: Person; status: string; reviewedAt: string | null }[];
  approvers: { user: Person; position: 1 | 2; status: string; decidedAt: string | null; retrain: boolean | null; retrainReason: string | null }[];
  audience: Audience;
  agreement: AgreementSummary | null;
  can: { edit: boolean; submit: boolean; review: boolean; approve: boolean; sendBack: boolean; sign: boolean; cancel: boolean; newVersion: boolean; changeAudience: boolean;
    requestAmendment: boolean; setOwningGroup: boolean };
};

// Amendment requests (GET /amendments, /amendments/:id).
export type AmendmentState = 'Requested' | 'In progress' | 'Completed' | 'Rejected' | 'Withdrawn';
export const AMENDMENT_REASONS = ['Periodic review', 'Process change', 'Error or correction', 'Regulatory or audit', 'Other'] as const;
export type Amendment = {
  id: string; number: string; document: { number: string; title: string }; versionAtRequest: string;
  raisedBy: { id: string | null; name: string }; raisedAt: string; reason: string; description: string; priority: 1 | 2; size: 'Major' | 'Minor';
  targetAt: string; overdue: boolean; state: AmendmentState; decidedBy: Person | null; decidedAt: string | null; decisionNote: string | null;
  taskOwner: Person | null; reviewer: Person | null; newVersion: string | null; versionState: string | null; completedAt: string | null;
  withdrawnAt: string | null; // withdrawn automatically: the periodic review it was raised for closed (RULE-17)
  can?: { decide: boolean };
};

export type ApprovalPlan = { subject: string; signers: Signer[]; problems: string[]; allowance: Allowance };

// GET /capas/:number and /quality-events/:number. `agreement` is the latest closure agreement, if any.
export type ClosureRecord = {
  id: string; number: string; title: string; state: string; severity: string; owner: Person; closedAt: string | null; agreement: AgreementSummary | null;
  effectivenessResult?: string | null; effectivenessVerdict?: string | null; // CAPA
  type?: string; closureJustification?: string | null; // quality event
};

export type TrainingStatus = 'Assigned' | 'Overdue' | 'Complete' | 'Superseded' | 'Withdrawn' | 'Corrected' | 'Correction' | 'Obsolete';

export type TrainingRecord = {
  id: string; user: Person; documentId: string; documentNumber: string; title: string; version: string;
  allocatedBy: Person | null; allocReason: string; assignedAt: string; dueAt: string | null;
  completedAt: string | null; statement: string | null; quizResult: string | null; via: string | null;
  agreementId: string | null; correctionOf: string | null; correctionReason: string | null; noRetrain: boolean;
  closedAt: string | null; closedReason: string | null; status: TrainingStatus;
  changeSummary: string | null;   // what changed in this version
};

export type AuditEntry = { seq: number; at: string; actor: string; action: string; objectType: string; objectId: string; summary: string; before: unknown; after: unknown };

export type MatrixCell = { status: 'Complete' | 'Assigned' | 'Overdue' | 'Superseded' | 'Not allocated' | 'Not required'; versionTrained: string | null; currentVersion: string; recordId: string | null;
  dueAt?: string | null; completedAt?: string | null; role?: 'author' | 'reviewer' | null };

export type Matrix = {
  documents: { id: string; number: string; title: string; currentVersion: string }[];
  people: { id: string; name: string; jobTitle: string | null }[];
  cells: Record<string, Record<string, MatrixCell | null>>;
};

export type UserRow = { id: string; name: string; email: string; jobTitle: string | null; status: string; roles: Role[]; groups: string[] };
export type Group = { id: string; name: string; description: string | null; members: number };
export type GroupDetail = { id: string; name: string; description: string | null; fromEntra: boolean;
  members: { id: string; name: string; email?: string; jobTitle: string | null; status: string; addedAt: string }[];
  owns: { number: string; title: string }[]; trains: { number: string; title: string }[] };
export type GroupImport = { dryRun: boolean; rows: number; valid: number; groupsCreated: string[]; added: number | null; problems: string[] };
export type Settings = { signingAllowance: number; allowanceYearStartMonth: number; allowanceWarnAt: number; ackStatement: string; reminderDays: number[]; overdueRepeatDays: number;
  priority1Days: number; priority2Days: number; defaultReviewMonths: number; reviewMonths: Record<string, number> };
export type Notification = { id: string; kind: string; title: string; body: string; href: string | null; createdAt: string; readAt: string | null };
