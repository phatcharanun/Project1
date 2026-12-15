import { Inject, Injectable } from '@nestjs/common';
import { PG_POOL } from '../../common/tokens.js';
import type { Queryable } from '../../common/types.js';

export interface AuditEntry {
    actor: string;
    role: 'admin' | 'teacher';
    action: string;
    target?: string | null;
    detail?: unknown;
}

// Audit log of admin and teacher actions, shown on the admin page.
@Injectable()
export class AuditService {
    constructor(@Inject(PG_POOL) private readonly pool: Queryable) {}

    // A failed audit write is logged, not thrown: the change it describes is already saved.
    async log({ actor, role, action, target = null, detail = null }: AuditEntry) {
        try {
            await this.pool.query(
                'INSERT INTO audit_log (actor, role, action, target, detail) VALUES ($1, $2, $3, $4, $5)',
                [actor, role, action, target, detail === null ? null : JSON.stringify(detail)]
            );
        } catch (error) {
            console.error('[audit] write failed:', (error as Error).message);
        }
    }
}
