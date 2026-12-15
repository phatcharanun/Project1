import { Module } from '@nestjs/common';
import { OutboxService } from './outbox.service.js';

// Provider Bridge: the Student 360 client (STUDENT360 token) and the outbox that sends PASSED check-ins to it.
@Module({
    providers: [OutboxService]
})
export class ProviderBridgeModule {}
