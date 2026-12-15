// Report exports (Excel and PDF). Each file is stamped with when (UTC) and by whom it was generated, and each export
// is written to the audit trail.
import type { FastifyInstance } from 'fastify';
import { xlsx, utc, matrixCellText, MATRIX_OUTSTANDING, REVIEW_REQUEST_DAYS, type MatrixStatus } from '@veqms/domain';
import type { Db } from '@veqms/db';
import type { Ctx } from '../app.ts';
import { badRequest } from '../lib/http.ts';
import type { Person } from '../lib/people.ts';
import { audit } from '../lib/work.ts';
import { download, need, param, query, uuid, z } from '../lib/params.ts';
import * as docs from '../services/documents.ts';
import * as signing from '../services/agreements.ts';
import * as training from '../services/training.ts';
import { tablePdf } from '../services/pdf.ts';

type Cell = string | number | null;
type Q = { group?: string; userId?: string; documentNumber?: string; status?: string; all?: string; year?: number; show?: string; within?: number; type?: string };

// note: a line under the stamp (a key to the cells, the filters used).
const REPORTS: Record<string, { title: string; note?: (q: Q) => string; build: (db: Db, me: Person, q: Q) => Promise<Cell[][]> }> = {
  'training-matrix': {
    title: 'Training matrix',
    note: (q) => [q.group ? `Group: ${q.group}.` : 'Everyone.', q.show === 'outstanding' ? 'Outstanding only.' : '',
      'Each cell: the status, then the completion date (done) or due date (open), in UTC. "author" or "reviewer": the person wrote or reviewed the version, and their training record comes from signing it. "Old version": trained on an earlier version only. "Missing": in the audience with no record.'].filter(Boolean).join(' '),
    async build(db, me, q) {
      need(me, 'training.org');
      const m = await training.matrix(db, q.group);
      // Outstanding only, as on screen: people with something still to do, and documents someone still has to do.
      const todo = (pid: string, did: string) => MATRIX_OUTSTANDING.includes(m.cells[pid]?.[did]?.status as MatrixStatus);
      const people = q.show === 'outstanding' ? m.people.filter((p) => m.documents.some((d) => todo(p.id, d.id))) : m.people;
      const documents = q.show === 'outstanding' ? m.documents.filter((d) => people.some((p) => todo(p.id, d.id))) : m.documents;
      const head: Cell[] = ['Person', 'Job title', ...documents.map((d) => `${d.number} v${d.currentVersion}`)];
      return [head, ...people.map((p) => [p.name, p.jobTitle ?? '', ...documents.map((d) => matrixCellText(m.cells[p.id]?.[d.id]))])];
    }
  },
  'training-records': {
    title: 'Training records',
    async build(db, me, q) {
      if (q.userId !== me.id) need(me, 'training.org');
      const list = await training.listRecords(db, { userId: q.userId, documentNumber: q.documentNumber, status: q.status, all: q.all === '1' });
      return [['Person', 'Document', 'Title', 'Version', 'Status', 'Allocated by', 'Reason', 'Assigned (UTC)', 'Due (UTC)', 'Completed (UTC)', 'Statement', 'Quiz', 'Via', 'Correction of', 'Correction reason'],
        ...list.map((r) => [r.user.name, r.documentNumber, r.title, r.version, r.status, r.allocatedBy?.name ?? 'System', r.allocReason, utc(r.assignedAt), utc(r.dueAt), utc(r.completedAt),
          r.statement ?? '', r.quizResult ?? '', r.via ?? '', r.correctionOf ?? '', r.correctionReason ?? ''])];
    }
  },
  'document-status': {
    title: 'Document status',
    async build(db, me) {
      const list = await docs.list(db, me, {});
      return [['Number', 'Title', 'Type', 'State', 'Classification', 'Owner', 'Current version', 'Effective version', 'Updated (UTC)'],
        ...list.map((d) => [d.number, d.title, d.docType, d.state, d.classification, d.owner.name, d.currentVersion, d.effectiveVersion ?? '', utc(d.updatedAt)])];
    }
  },
  'reviews-due': {
    title: 'Documents due for review',
    note: (q) => [q.within !== undefined ? `Due within ${q.within} days, and overdue.` : 'Every open periodic review.', q.type ? `Type: ${q.type}.` : '',
      `"Due soon": within ${REVIEW_REQUEST_DAYS} days, when the daily job raises an amendment request for the review if none is open.`].filter(Boolean).join(' '),
    async build(db, me, q) {
      const list = await docs.reviewsDue(db, me, { within: q.within, type: q.type });
      return [['Review', 'Document', 'Title', 'Type', 'Owner', 'Owning group', 'Effective version', 'Issued (UTC)', 'Review due (UTC)', 'Days left', 'Status', 'Amendment request', 'Note'],
        ...list.map((r) => [r.number, r.document.number, r.document.title, r.document.docType, r.owner.name, r.owningGroup ?? '', r.effectiveVersion ?? '',
          r.issuedAt ? r.issuedAt.slice(0, 10) : '', r.dueAt.slice(0, 10), r.daysLeft, r.status, r.amendment ? `${r.amendment.number} (${r.amendment.state})` : '',
          r.laterReview ? `Set for an earlier version; ${r.laterReview} is the current version's review` : ''])];
    }
  },
  'approvals-register': {
    title: 'Approvals register',
    async build(db, me) {
      need(me, 'approvals.view');
      const list = await signing.register(db);
      return [['Record', 'Version', 'Purpose', 'Adobe Sign agreement ID', 'Sent by', 'Sent (UTC)', 'Completed (UTC)', 'Signers', 'Transaction no.'],
        ...list.map((e) => [e.recordNumber, e.version ?? '', e.purpose, e.providerAgreementId ?? '', e.sentBy.name, utc(e.sentAt), utc(e.completedAt),
          e.signers.map((s) => `${s.name} (${s.meaning}, ${utc(s.signedAt)})`).join('; '), e.transactionNo ? `${e.transactionNo}/${e.allowanceYear}` : ''])];
    }
  },
  'signing-transactions': {
    title: 'Adobe Sign transactions',
    async build(db, me, q) {
      need(me, 'approvals.view');
      const list = await signing.list(db, { year: q.year });
      return [['Transaction no.', 'Allowance year', 'Record', 'Version', 'Purpose', 'Status', 'Sent by', 'Sent (UTC)', 'Correction of', 'Reason'],
        ...list.map((e) => [e.transactionNo, e.allowanceYear, e.recordNumber, e.version ?? '', e.purpose, e.status, e.sentBy.name, utc(e.sentAt), e.correctionOf ?? '', e.reason ?? ''])];
    }
  }
};

export function reportRoutes(api: FastifyInstance, ctx: Ctx): void {
  api.get('/reports/:file', async (req, reply) => {
    const { file } = param({ file: z.string().regex(/^[a-z-]+\.(xlsx|pdf)$/) }, req.params);
    const [name, format] = file.split('.') as [string, 'xlsx' | 'pdf'];
    const r = REPORTS[name];
    if (!r) throw badRequest(`Unknown report. Choose one of: ${Object.keys(REPORTS).join(', ')}.`);
    const q = query({ group: z.string().max(100).optional(), userId: uuid.optional(), documentNumber: z.string().max(20).optional(),
      status: z.string().max(20).optional(), all: z.string().optional(), year: z.coerce.number().int().optional(),
      show: z.enum(['outstanding']).optional(), within: z.coerce.number().int().min(0).max(3660).optional(), type: z.string().max(40).optional() }, req.query);
    const out = await ctx.run(req, async (db, me) => {
      const table = await r.build(db, me, q);
      const at = new Date();
      await audit(db, 'export', 'Report', name, `Exported ${r.title} as ${format.toUpperCase()} (${Math.max(0, table.length - 1)} rows)`, null, { filters: q, format });
      const stamp = { at, by: me.name, note: r.note?.(q) };
      const bytes = format === 'xlsx' ? xlsx(r.title, table, stamp) : await tablePdf(r.title, table, stamp);
      return { bytes, name: `${name}_${at.toISOString().slice(0, 10)}.${format}` };
    });
    return download(reply, out.bytes, out.name, format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf');
  });
}
