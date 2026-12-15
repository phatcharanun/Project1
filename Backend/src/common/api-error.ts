import { HttpException } from '@nestjs/common';

// An API error reply, { error: CODE, ...extra } with its HTTP status: the shape both frontends read.
export class ApiError extends HttpException {
    constructor(status: number, error: string, extra: Record<string, unknown> = {}) {
        super({ error, ...extra }, status);
    }
}
