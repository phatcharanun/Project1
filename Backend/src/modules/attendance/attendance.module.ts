import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/index.js';
import { AttendanceController } from './attendance.controller.js';

// Attendance Module: the student check-in, scored by the Risk module.
@Module({
    imports: [AuthModule],
    controllers: [AttendanceController]
})
export class AttendanceModule {}
