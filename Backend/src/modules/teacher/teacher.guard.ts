import { CanActivate, ExecutionContext, Inject, Injectable, createParamDecorator } from '@nestjs/common';
import type { Request } from 'express';
import { ApiError } from '../../common/api-error.js';
import { TEACHER_TOKENS } from '../../common/tokens.js';
import { teacherFromToken } from './teacher.util.js';

type TeacherRequest = Request & { teacherId: string };

// Every teacher route needs a token from TEACHER_TOKENS: "Authorization: Bearer <token>".
@Injectable()
export class TeacherGuard implements CanActivate {
    constructor(@Inject(TEACHER_TOKENS) private readonly tokens: Map<string, string>) {}

    canActivate(context: ExecutionContext) {
        const req = context.switchToHttp().getRequest<TeacherRequest>();
        const teacherId = teacherFromToken(this.tokens, req.get('authorization')?.replace(/^Bearer /, ''));
        if (!teacherId) throw new ApiError(401, 'TEACHER_LOGIN_REQUIRED');
        req.teacherId = teacherId;
        return true;
    }
}

export const TeacherId = createParamDecorator((_: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<TeacherRequest>().teacherId);
