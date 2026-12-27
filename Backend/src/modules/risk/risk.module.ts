import { Module } from '@nestjs/common';
import { GeofenceController } from './geofence.controller.js';

// Risk Scoring & Geofence Module. Scoring itself is plain functions (index.ts) that attendance and admin import.
@Module({
    controllers: [GeofenceController]
})
export class RiskModule {}
