import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/index.js';
import { FaceController } from './face.controller.js';
import { OutboxService } from './outbox.service.js';

// Provider Bridge: the Student 360 client (STUDENT360 token) and the outbox that sends PASSED check-ins to it,
// plus Provider 2, the AI Face service (FACE_PROVIDER token).
@Module({
    imports: [AuthModule],
    controllers: [FaceController],
    providers: [OutboxService]
})
export class ProviderBridgeModule {}
