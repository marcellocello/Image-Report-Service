import crypto from 'crypto';
import pool from '../plugins/db.js';

const cache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;

function hashKey(rawKey) {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

async function lookupKey(keyHash) {
  const cached = cache.get(keyHash);
  if (cached && cached.expiresAt > Date.now()) return cached.row;

  const { rows } = await pool.query(
    'SELECT id, is_active FROM api_keys WHERE key_hash = $1',
    [keyHash]
  );

  const row = rows[0] ?? null;
  cache.set(keyHash, { row, expiresAt: Date.now() + CACHE_TTL_MS });
  return row;
}

export async function authMiddleware(request, reply) {
  const header = request.headers['x-api-key'];
  if (!header) {
    return reply.code(401).send({ error: 'Missing X-Api-Key header' });
  }

  const keyHash = hashKey(header);
  const keyRow = await lookupKey(keyHash).catch(() => null);

  if (!keyRow || !keyRow.is_active) {
    return reply.code(401).send({ error: 'Invalid or revoked API key' });
  }

  request.apiKeyId = keyRow.id;
}

export function invalidateCachedKey(keyHash) {
  cache.delete(keyHash);
}