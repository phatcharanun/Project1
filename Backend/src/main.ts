import { createApp } from './app.js';
import { createPool } from './infra/database.js';
import { createMailer } from './infra/mailer.js';
import { createRedis } from './infra/redis.js';
import { parseAdminEmails } from './modules/admin/index.js';
import { createAuthConfig } from './modules/auth/index.js';
import { createFaceProvider, createStudent360 } from './modules/provider-bridge/index.js';
import { createNetworkCheck, createQrTokens } from './modules/risk/index.js';
import { parseTeacherTokens } from './modules/teacher/index.js';
import type { RedisLike } from './common/types.js';

const env = process.env;
const pool = createPool(env);
const redis = createRedis(env);
const teacherTokens = parseTeacherTokens(env.TEACHER_TOKENS);
const adminEmails = parseAdminEmails(env.ADMIN_EMAILS);
const port = Number(env.PORT || 3000);

const app = await createApp({
    pool,
    redis: redis as unknown as RedisLike,
    sendMail: createMailer(env),
    config: createAuthConfig(env),
    student360: createStudent360(env),
    face: createFaceProvider(env),
    qr: createQrTokens(env.QR_SECRET),
    network: createNetworkCheck(env.CAMPUS_CIDRS),
    teacherTokens,
    adminEmails,
    // Sends PASSED check-ins to Student 360 (API 3); a failed send is retried on the next tick.
    outboxIntervalMs: 30 * 1000
}, {
    trustProxy: env.TRUST_PROXY ? Number(env.TRUST_PROXY) : undefined,
    logger: ['log', 'warn', 'error']
});
await app.listen(port, '0.0.0.0');
console.log(`API and frontend listening on port ${port}`);
if (teacherTokens.size === 0) console.warn('TEACHER_TOKENS is empty: no teacher can log in to /teacher/');
if (adminEmails.size === 0) console.warn('ADMIN_EMAILS is empty: no admin can log in to /teacher/');

// app.close() stops the server, the teacher sockets and the outbox; then the connections close.
async function shutdown() {
    await app.close();
    await Promise.all([pool.end(), redis.quit()]);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
