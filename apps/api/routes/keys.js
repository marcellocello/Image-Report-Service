import crypto from 'crypto';
import pool from '../plugins/db.js';
import { invalidateCachedKey } from '../middleware/auth.js';

const REPORT_TYPES = ['field_inspection', 'product_check', 'document_extract', 'general'];

export default async function keysRoutes(app) {
  // POST /v1/keys
  app.post('/', async (request, reply) => {
    const { name } = request.body ?? {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return reply.code(400).send({ error: 'name is required' });
    }

    const rawKey = `irs_${crypto.randomBytes(32).toString('hex')}`;
    const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
    const keyPrefix = rawKey.slice(0, 10);

    const { rows } = await pool.query(
      `INSERT INTO api_keys (name, key_hash, key_prefix)
       VALUES ($1, $2, $3)
       RETURNING id, name, key_prefix, is_active, created_at`,
      [name.trim(), keyHash, keyPrefix]
    );

    return reply.code(201).send({ ...rows[0], key: rawKey });
  });

  // DELETE /v1/keys/:id
  app.delete('/:id', async (request, reply) => {
    const { id } = request.params;

    const { rows } = await pool.query(
      `UPDATE api_keys SET is_active = FALSE
       WHERE id = $1 AND is_active = TRUE
       RETURNING id, key_hash`,
      [id]
    );

    if (!rows[0]) return reply.code(404).send({ error: 'Key not found or already revoked' });

    invalidateCachedKey(rows[0].key_hash);
    return reply.code(204).send();
  });

  // GET /v1/keys/:id/usage
  app.get('/:id/usage', async (request, reply) => {
    const { id } = request.params;
    const { from, to } = request.query;

    const key = await pool.query(
      'SELECT id, name, key_prefix, is_active, created_at FROM api_keys WHERE id = $1',
      [id]
    );
    if (!key.rows[0]) return reply.code(404).send({ error: 'Key not found' });

    const params = [id];
    let dateFilter = '';
    if (from) { params.push(from); dateFilter += ` AND created_at >= $${params.length}`; }
    if (to)   { params.push(to);   dateFilter += ` AND created_at <= $${params.length}`; }

    const totalResult = await pool.query(
      `SELECT COUNT(*) AS total FROM usage_logs WHERE api_key_id = $1${dateFilter}`,
      params
    );

    const byTypeResult = await pool.query(
      `SELECT report_type, COUNT(*) AS count
       FROM usage_logs
       WHERE api_key_id = $1${dateFilter}
       GROUP BY report_type`,
      params
    );

    const byType = {};
    REPORT_TYPES.forEach(t => (byType[t] = 0));
    byTypeResult.rows.forEach(r => { byType[r.report_type] = parseInt(r.count); });

    return {
      key: key.rows[0],
      usage: {
        total: parseInt(totalResult.rows[0].total),
        by_type: byType,
        from: from ?? null,
        to: to ?? null,
      },
    };
  });
}