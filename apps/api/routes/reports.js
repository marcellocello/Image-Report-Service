import pool from '../plugins/db.js';
import { authMiddleware } from '../middleware/auth.js';

const REPORT_TYPES = ['field_inspection', 'product_check', 'document_extract', 'general'];
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export default async function reportsRoutes(app) {
  app.addHook('preHandler', authMiddleware);

  // POST /v1/reports
  app.post('/', async (request, reply) => {
    const { report_type, context, image_url, request_id } = request.body ?? {};

    if (!report_type || !REPORT_TYPES.includes(report_type)) {
      return reply.code(400).send({
        error: `report_type must be one of: ${REPORT_TYPES.join(', ')}`,
      });
    }

    // Idempotency check
    if (request_id) {
      const existing = await pool.query(
        'SELECT id, status, result FROM reports WHERE request_id = $1 AND api_key_id = $2',
        [request_id, request.apiKeyId]
      );
      if (existing.rows[0]) return reply.code(200).send(existing.rows[0]);
    }

    const { rows } = await pool.query(
      `INSERT INTO reports (api_key_id, report_type, context, request_id, image_path)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, report_type, status, created_at`,
      [request.apiKeyId, report_type, context ?? null, request_id ?? null, image_url ?? null]
    );

    const report = rows[0];

    // Log usage
    await pool.query(
      'INSERT INTO usage_logs (api_key_id, report_id, report_type) VALUES ($1, $2, $3)',
      [request.apiKeyId, report.id, report_type]
    );

    // TODO fase 2: enqueue job ke BullMQ

    return reply.code(202).send(report);
  });

  // GET /v1/reports/:id
  app.get('/:id', async (request, reply) => {
    const { rows } = await pool.query(
      `SELECT id, report_type, context, status, result, error, attempt_count, created_at, updated_at
       FROM reports
       WHERE id = $1 AND api_key_id = $2`,
      [request.params.id, request.apiKeyId]
    );

    if (!rows[0]) return reply.code(404).send({ error: 'Report not found' });
    return rows[0];
  });

  // GET /v1/reports
  app.get('/', async (request, reply) => {
    const { status, report_type, from, to, page = 1, limit = DEFAULT_LIMIT } = request.query;

    const safeLimit = Math.min(parseInt(limit), MAX_LIMIT);
    const offset = (Math.max(parseInt(page), 1) - 1) * safeLimit;

    const conditions = ['api_key_id = $1'];
    const params = [request.apiKeyId];

    if (status) {
      params.push(status);
      conditions.push(`status = $${params.length}`);
    }
    if (report_type) {
      params.push(report_type);
      conditions.push(`report_type = $${params.length}`);
    }
    if (from) {
      params.push(from);
      conditions.push(`created_at >= $${params.length}`);
    }
    if (to) {
      params.push(to);
      conditions.push(`created_at <= $${params.length}`);
    }

    const where = conditions.join(' AND ');

    const [dataResult, countResult] = await Promise.all([
      pool.query(
        `SELECT id, report_type, status, created_at, updated_at
         FROM reports WHERE ${where}
         ORDER BY created_at DESC
         LIMIT ${safeLimit} OFFSET ${offset}`,
        params
      ),
      pool.query(`SELECT COUNT(*) FROM reports WHERE ${where}`, params),
    ]);

    return {
      data: dataResult.rows,
      pagination: {
        total: parseInt(countResult.rows[0].count),
        page: parseInt(page),
        limit: safeLimit,
      },
    };
  });

  // DELETE /v1/reports/:id
  app.delete('/:id', async (request, reply) => {
    const { rows } = await pool.query(
      `DELETE FROM reports
       WHERE id = $1 AND api_key_id = $2
       RETURNING id`,
      [request.params.id, request.apiKeyId]
    );

    if (!rows[0]) return reply.code(404).send({ error: 'Report not found' });

    // TODO fase 3: invalidate cache entry
    return reply.code(204).send();
  });

  // POST /v1/reports/:id/webhook
  app.post('/:id/webhook', async (request, reply) => {
    const { url, secret } = request.body ?? {};

    if (!url || typeof url !== 'string') {
      return reply.code(400).send({ error: 'url is required' });
    }

    try { new URL(url); } catch {
      return reply.code(400).send({ error: 'url is not a valid URL' });
    }

    // Verify report belongs to this key
    const report = await pool.query(
      'SELECT id FROM reports WHERE id = $1 AND api_key_id = $2',
      [request.params.id, request.apiKeyId]
    );
    if (!report.rows[0]) return reply.code(404).send({ error: 'Report not found' });

    const { rows } = await pool.query(
      `INSERT INTO webhooks (report_id, url, secret)
       VALUES ($1, $2, $3)
       RETURNING id, url, status, created_at`,
      [request.params.id, url, secret ?? null]
    );

    return reply.code(201).send(rows[0]);
  });
}