import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ApiError } from '../../common/api-error.js';
import { FACE_PROVIDER, REDIS } from '../../common/tokens.js';
import type { RedisLike } from '../../common/types.js';
import { AuthService } from '../auth/index.js';
import type { FaceProvider } from './face.js';

// Version of the face consent text in Frontend/student-pwa/lib/privacy.js: change both together.
// Kept in privacy_consent beside the Privacy Notice versions (20 characters at most).
export const FACE_CONSENT_VERSION = 'FACE-2026-12-22';

// Each call runs the AI model, and unlimited tries would help someone search for a photo that matches.
const MAX_TRIES_PER_MINUTE = 10;

// Provider 2, AI Face (/api/face), PoC: shows a result to the student only.
// Nothing about the face is saved or logged here, and the check-in and its risk score do not use it.
@Controller('face')
export class FaceController {
    constructor(
        private readonly auth: AuthService,
        @Inject(REDIS) private readonly redis: RedisLike,
        @Inject(FACE_PROVIDER) private readonly face: FaceProvider | null
    ) {}

    // The PWA shows its face section only when this says true.
    @Get()
    status() {
        return { enabled: this.face !== null };
    }

    @Post('enroll')
    @HttpCode(200)
    async enroll(@Body() body: any, @Req() req: Request) {
        const { studentId, face, image } = await this.start(body, req);
        // Biometric data needs its own explicit consent (PDPA section 26), apart from the Privacy Notice.
        if (body.consent_version !== FACE_CONSENT_VERSION) throw new ApiError(400, 'FACE_CONSENT_REQUIRED');
        await this.auth.saveConsent(studentId, FACE_CONSENT_VERSION);
        const { template } = await face.enroll(studentId, image);
        return { template };
    }

    @Post('verify')
    @HttpCode(200)
    async verify(@Body() body: any, @Req() req: Request) {
        const { studentId, face, image } = await this.start(body, req);
        if (typeof body.template !== 'string') throw new ApiError(422, 'INVALID_TEMPLATE');
        await this.auth.requireConsent(studentId, FACE_CONSENT_VERSION, 'FACE_CONSENT_REQUIRED');
        const { match, score } = await face.verify(studentId, image, body.template);
        return { match, score };
    }

    // The phone deletes its template; the server only has the consent to end. Works with the provider unplugged.
    @Post('withdraw')
    @HttpCode(200)
    async withdraw(@Req() req: Request) {
        await this.auth.withdrawConsent(await this.requireStudent(req), FACE_CONSENT_VERSION);
        return { consented: false };
    }

    private async requireStudent(req: Request) {
        const login = await this.auth.readSession(req);
        if (!login) throw new ApiError(401, 'LOGIN_REQUIRED');
        return login.studentId;
    }

    // Checks shared by enroll and verify, before any photo reaches the AI service.
    private async start(body: any, req: Request) {
        const face = this.face;
        if (!face) throw new ApiError(503, 'FACE_SERVICE_UNAVAILABLE');
        const studentId = await this.requireStudent(req);
        await this.auth.requireConsent(studentId);
        const image = body?.image;
        if (typeof image !== 'string' || !image) throw new ApiError(422, 'INVALID_IMAGE');
        const key = `face:tries:${studentId}`;
        const tries = await this.redis.incr(key);
        if (tries === 1) await this.redis.expire(key, 60);
        if (tries > MAX_TRIES_PER_MINUTE) throw new ApiError(429, 'FACE_TOO_MANY_TRIES');
        return { studentId, face, image };
    }
}
