import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import pool from './plugins/db.js';
import reportsRoutes from './routes/reports.js';
import keysRoutes from './routes/keys.js';

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? 'info',
      serializers: {
        req: (req) => ({ method: req.method, url: req.url }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    },
  });

  await app.register(helmet);
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024 } }); // 10MB

  await app.register(rateLimit, {
    global: false,
    max: 100,
    timeWindow: '1 hour',
    keyGenerator: (request) => request.headers['x-api-key'] ?? request.ip,
    errorResponseBuilder: (request, context) => ({
      error: 'Rate limit exceeded',
      reset: new Date(context.reset).toISOString(),
    }),
  });

  // Apply rate limit to all routes
  app.addHook('onRoute', (routeOptions) => {
    routeOptions.config = { ...routeOptions.config, rateLimit: {} };
  });

  // Health check (no auth)
  app.get('/health', async () => {
    const db = await pool.query('SELECT 1').then(() => 'ok').catch(() => 'error');
    return { status: 'ok', db };
  });

  await app.register(reportsRoutes, { prefix: '/v1/reports' });
  await app.register(keysRoutes, { prefix: '/v1/keys' });

  app.setErrorHandler((err, request, reply) => {
    app.log.error({ err, url: request.url }, 'Unhandled error');
    if (err.statusCode) return reply.code(err.statusCode).send({ error: err.message });
    return reply.code(500).send({ error: 'Internal server error' });
  });

  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({ error: 'Route not found' });
  });

  return app;
}