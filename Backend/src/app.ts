import 'reflect-metadata';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { WsAdapter } from '@nestjs/platform-ws';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ApiExceptionFilter } from './common/api-exception.filter.js';
import { AppModule, type AppDeps } from './app.module.js';
import { HELLO } from './modules/teacher/index.js';

// dist/ -> Backend/ -> the repository root, where both frontends are built.
const root = path.join(import.meta.dirname, '..', '..');
// Student PWA: the Next.js static export (`npm run build` in Frontend/student-pwa writes out/).
const frontendPath = path.join(root, 'Frontend', 'student-pwa', 'out');
// Teacher Dashboard: the Next.js static export with basePath /teacher (`npm run build` in Frontend/teacher-dashboard).
const teacherPath = path.join(root, 'Frontend', 'teacher-dashboard', 'out');

export interface AppOptions {
    // Number of proxies in front of the app (the TLS reverse proxy), so req.ip is the student's own IP and the
    // per-IP OTP limit does not count every student as the proxy. Unset: no proxy (Docker locally).
    trustProxy?: number;
    logger?: false | ('log' | 'error' | 'warn')[];
}

// The whole server: API under /api, the teacher WebSocket, and both frontends on the same origin.
// Not listening yet: main.ts and the tests call listen().
export async function createApp(deps: AppDeps, { trustProxy, logger = false }: AppOptions = {}) {
    const app = await NestFactory.create<NestExpressApplication>(AppModule.register(deps), {
        bodyParser: false,
        abortOnError: false,
        logger
    });
    if (trustProxy) app.set('trust proxy', trustProxy);

    // A face photo as base64; every other route keeps the small limit.
    app.use('/api/face', express.json({ limit: '1mb' }));
    app.use(express.json({ limit: '16kb' }));
    // Body parser errors happen before Nest routes the request, so they are answered here.
    app.use((error: any, req: Request, res: Response, next: NextFunction) => {
        if (error instanceof SyntaxError && (error as any).status === 400 && 'body' in error) {
            return res.status(400).json({ error: 'INVALID_JSON' });
        }
        if (error.type === 'entity.too.large') {
            return res.status(413).json({ error: 'REQUEST_TOO_LARGE' });
        }
        return next(error);
    });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new ApiExceptionFilter());
    // The dashboard's first frame is plain JSON, so every frame goes to the gateway's hello handler as text.
    app.useWebSocketAdapter(new WsAdapter(app, {
        messageParser: data => ({ event: HELLO, data: data.toString() })
    }));

    app.useStaticAssets(teacherPath, {
        prefix: '/teacher',
        setHeaders: res => res.setHeader('Cache-Control', 'no-cache')
    });
    app.useStaticAssets(frontendPath, {
        setHeaders: (res, filePath) => {
            if (filePath.endsWith('sw.js')) {
                res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
                res.setHeader('Pragma', 'no-cache');
                res.setHeader('Expires', '0');
            }
        }
    });
    return app;
}
