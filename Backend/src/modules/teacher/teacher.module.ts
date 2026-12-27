import { Module } from '@nestjs/common';
import { AdminModule } from '../admin/index.js';
import { TeacherController } from './teacher.controller.js';
import { TeacherGateway } from './teacher.gateway.js';
import { TeacherGuard } from './teacher.guard.js';
import { TeacherService } from './teacher.service.js';

// Teacher Module: the classroom dashboard API and its live WebSocket (QR + check-ins).
@Module({
    imports: [AdminModule],
    controllers: [TeacherController],
    providers: [TeacherService, TeacherGuard, TeacherGateway]
})
export class TeacherModule {}
