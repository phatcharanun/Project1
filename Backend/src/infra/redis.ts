import { Redis } from 'ioredis';

export function createRedis(env: NodeJS.ProcessEnv) {
    const redis = new Redis(env.REDIS_URL || 'redis://127.0.0.1:6379', {
        maxRetriesPerRequest: 2
    });
    redis.on('error', error => {
        console.error('Redis error:', error.message);
    });
    return redis;
}
