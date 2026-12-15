import { Inject, Injectable, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { OUTBOX_INTERVAL_MS, PG_POOL, STUDENT360 } from '../../common/tokens.js';
import type { Queryable } from '../../common/types.js';
import type { Student360 } from './client.js';
import { createAttendanceOutbox } from './outbox.js';

// Runs the outbox every OUTBOX_INTERVAL_MS (null: never, as in the tests); a failed send is retried next tick.
@Injectable()
export class OutboxService implements OnApplicationBootstrap, OnApplicationShutdown {
    private timer?: NodeJS.Timeout;

    constructor(
        @Inject(PG_POOL) private readonly pool: Queryable,
        @Inject(STUDENT360) private readonly student360: Student360,
        @Inject(OUTBOX_INTERVAL_MS) private readonly intervalMs: number | null
    ) {}

    onApplicationBootstrap() {
        if (!this.intervalMs) return;
        const outbox = createAttendanceOutbox({ pool: this.pool, student360: this.student360 });
        this.timer = setInterval(() => {
            outbox.flush().catch(error => console.error('[Student360 outbox] Run failed:', error.message));
        }, this.intervalMs);
    }

    onApplicationShutdown() {
        clearInterval(this.timer);
    }
}
