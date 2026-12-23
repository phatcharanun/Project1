import { DynamicModule, Module } from '@nestjs/common';
import {
    ADMIN_EMAILS, AUTH_CONFIG, FACE_PROVIDER, NETWORK_CHECK, OUTBOX_INTERVAL_MS, PG_POOL, QR_TOKENS, REDIS, SEND_MAIL,
    STUDENT360, TEACHER_TOKENS
} from './common/tokens.js';
import type { Queryable, RedisLike, SendMail } from './common/types.js';
import { AdminModule } from './modules/admin/index.js';
import { AttendanceModule } from './modules/attendance/attendance.module.js';
import { AuthModule, createAuthConfig, type AuthConfig } from './modules/auth/index.js';
import { ProviderBridgeModule } from './modules/provider-bridge/provider-bridge.module.js';
import type { FaceProvider, Student360 } from './modules/provider-bridge/index.js';
import { RiskModule } from './modules/risk/risk.module.js';
import type { NetworkCheck, QrTokens } from './modules/risk/index.js';
import { TeacherModule } from './modules/teacher/index.js';

// What the app runs on: main.ts builds the real ones from the environment, the tests pass fakes.
export interface AppDeps {
    pool: Queryable;
    redis?: RedisLike;
    sendMail?: SendMail;
    config?: AuthConfig;
    student360?: Student360;
    // Provider 2 (AI Face); null or left out: unplugged.
    face?: FaceProvider | null;
    qr?: QrTokens;
    network?: NetworkCheck;
    teacherTokens?: Map<string, string>;
    adminEmails?: Set<string>;
    // How often the Student 360 outbox runs; left out, it never runs.
    outboxIntervalMs?: number;
}

// Modular monolith (Figure 2.1): one Nest module per box, wired together here.
@Module({})
export class AppModule {
    static register(deps: AppDeps): DynamicModule {
        const values: [string, unknown][] = [
            [PG_POOL, deps.pool],
            [REDIS, deps.redis ?? null],
            [SEND_MAIL, deps.sendMail ?? null],
            [AUTH_CONFIG, deps.config ?? createAuthConfig({})],
            [STUDENT360, deps.student360 ?? null],
            [FACE_PROVIDER, deps.face ?? null],
            [QR_TOKENS, deps.qr ?? null],
            [NETWORK_CHECK, deps.network ?? (() => null)],
            [TEACHER_TOKENS, deps.teacherTokens ?? new Map()],
            [ADMIN_EMAILS, deps.adminEmails ?? new Set()],
            [OUTBOX_INTERVAL_MS, deps.outboxIntervalMs ?? null]
        ];
        const providers = values.map(([provide, useValue]) => ({ provide, useValue }));
        return {
            module: AppModule,
            global: true,
            imports: [AuthModule, AttendanceModule, RiskModule, ProviderBridgeModule, TeacherModule, AdminModule],
            providers,
            exports: providers.map(provider => provider.provide)
        };
    }
}
