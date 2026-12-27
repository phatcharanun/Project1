import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/index.js';
import { AdminController, AdminLoginController } from './admin.controller.js';
import { AdminGuard } from './admin.guard.js';
import { AuditService } from './audit.service.js';

// Admin Module: geofence per course, risk weights, device reset, and the audit log the teacher module writes to.
@Module({
    imports: [AuthModule],
    controllers: [AdminLoginController, AdminController],
    providers: [AuditService, AdminGuard],
    exports: [AuditService]
})
export class AdminModule {}
