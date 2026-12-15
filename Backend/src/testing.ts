// Test helper: the real Nest app on a random port, with the fakes a test passes in.
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createApp } from './app.js';
import type { AppDeps } from './app.module.js';

const apps: INestApplication[] = [];

export async function startApp(deps: AppDeps) {
    const app = await createApp(deps);
    await app.listen(0, '127.0.0.1');
    apps.push(app);
    const { port } = app.getHttpServer().address() as AddressInfo;
    return { app, host: `127.0.0.1:${port}`, base: `http://127.0.0.1:${port}` };
}

// For afterEach: closes every app started since, with its open sockets.
export async function closeApps() {
    await Promise.all(apps.splice(0).map(app => {
        app.getHttpServer().closeAllConnections?.();
        return app.close();
    }));
}
