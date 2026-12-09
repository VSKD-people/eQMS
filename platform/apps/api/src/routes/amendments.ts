// Amendment requests: raise one against a document, decide on it (a Quality Manager or the document's owner), and the
// register of open, completed and rejected requests.
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../app.ts';
import { body, number, param, query, uuid, z } from '../lib/params.ts';
import * as amendments from '../services/amendments.ts';

export function amendmentRoutes(api: FastifyInstance, ctx: Ctx): void {
  api.get('/amendments', (req) => ctx.run(req, (db, me) => {
    const q = query({ state: z.string().regex(/^[A-Za-z ,]+$/).max(80).optional(), document: number.optional() }, req.query);
    return amendments.list(db, me, q);
  }));

  api.get('/amendments/:id', (req) => ctx.run(req, (db, me) => amendments.detail(db, me, param({ id: uuid }, req.params).id)));

  // Anyone signed in except the auditor (read-only roles are refused before any change reaches a route).
  api.post('/documents/:number/amendments', (req) => ctx.run(req, (db, me) => {
    const { number: n } = param({ number }, req.params);
    const b = body(z.object({ reason: z.enum(amendments.REASONS), description: z.string().trim().min(5).max(4000),
      priority: z.union([z.literal(1), z.literal(2)]), size: z.enum(['Major', 'Minor']) }), req.body);
    return amendments.raise(db, me, n, b);
  }));

  api.post('/amendments/:id/decision', (req) => ctx.run(req, (db, me) => {
    const { id } = param({ id: uuid }, req.params);
    const b = body(z.object({ approve: z.boolean(), note: z.string().trim().max(2000).optional(), taskOwnerId: uuid.optional(), reviewerId: uuid.optional() }), req.body);
    return amendments.decide(db, me, id, b, ctx.sharepoint);
  }));
}
