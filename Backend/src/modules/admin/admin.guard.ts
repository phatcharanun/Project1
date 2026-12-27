import { CanActivate, ExecutionContext, Inject, Injectable, createParamDecorator } from '@nestjs/common';
import type { Request } from 'express';
import { ApiError } from '../../common/api-error.js';
import { ADMIN_EMAILS, REDIS } from '../../common/tokens.js';
import type { RedisLike } from '../../common/types.js';
import { sha256 } from './admin.util.js';

export type AdminRequest = Request & { adminEmail: string; adminKey: string };

// A logged-in admin whose address is still in ADMIN_EMAILS (Bearer token from POST /api/admin/otp/verify).
@Injectable()
export class AdminGuard implements CanActivate {
    constructor(
        @Inject(REDIS) private readonly redis: RedisLike,
        @Inject(ADMIN_EMAILS) private readonly adminEmails: Set<string>
    ) {}

    async canActivate(context: ExecutionContext) {
        const req = context.switchToHttp().getRequest<AdminRequest>();
        const token = req.get('authorization')?.replace(/^Bearer /, '');
        const email = token && await this.redis.get(`admin:${sha256(token)}`);
        if (!email || !this.adminEmails.has(email)) throw new ApiError(401, 'ADMIN_LOGIN_REQUIRED');
        req.adminEmail = email;
        req.adminKey = `admin:${sha256(token)}`;
        return true;
    }
}

export const AdminEmail = createParamDecorator((_: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<AdminRequest>().adminEmail);
