import { ArgumentsHost, Catch, ExceptionFilter, HttpException, NotFoundException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError } from './api-error.js';

const apiPath = /^\/api(\/|$)/;

// Every HTTP error leaves as JSON: ApiError as thrown, an unknown /api route as API_ROUTE_NOT_FOUND,
// and anything unexpected as INTERNAL_SERVER_ERROR (logged, never sent to the client).
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
    catch(exception: unknown, host: ArgumentsHost) {
        if (host.getType() !== 'http') return;
        const res = host.switchToHttp().getResponse<Response>();
        const req = host.switchToHttp().getRequest<Request>();
        if (res.headersSent) return;
        if (exception instanceof ApiError) {
            res.status(exception.getStatus()).json(exception.getResponse());
        } else if (exception instanceof NotFoundException && apiPath.test(req.path)) {
            res.status(404).json({ error: 'API_ROUTE_NOT_FOUND' });
        } else if (exception instanceof HttpException) {
            res.status(exception.getStatus()).json(exception.getResponse());
        } else {
            console.error('Request failed:', exception);
            res.status(500).json({ error: 'INTERNAL_SERVER_ERROR' });
        }
    }
}
