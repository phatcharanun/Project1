import { Body, Controller, Get, HttpCode, Inject, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiError } from '../../common/api-error.js';
import { PG_POOL } from '../../common/tokens.js';
import { sessionIdPattern, type Queryable } from '../../common/types.js';

// Health check and the PostGIS geofence check the student app runs before scanning.
@Controller()
export class GeofenceController {
    constructor(@Inject(PG_POOL) private readonly pool: Queryable) {}

    @Get('health')
    async health(@Res({ passthrough: true }) res: Response) {
        const result = await this.pool.query(`
            SELECT
                to_regprocedure('point_in_geofence(geometry,geometry)') IS NOT NULL
                    AS geofence_function_available,
                to_regclass('geofence_config') IS NOT NULL
                    AS default_geofence_table_available
        `);
        if (!result.rows[0].geofence_function_available
            || !result.rows[0].default_geofence_table_available) {
            res.status(503);
            return { status: 'unavailable', reason: 'geofence_schema_missing' };
        }
        const config = await this.pool.query(
            'SELECT EXISTS (SELECT 1 FROM geofence_config WHERE config_id = 1) AS available'
        );
        if (!config.rows[0].available) {
            res.status(503);
            return { status: 'unavailable', reason: 'default_geofence_missing' };
        }
        return { status: 'ok', database: 'connected', geofence: 'available' };
    }

    @Post('geofence/check')
    @HttpCode(200)
    async check(@Body() body: any) {
        const { session_id: sessionId, latitude, longitude } = body ?? {};
        if (sessionId != null && (typeof sessionId !== 'string' || !sessionIdPattern.test(sessionId))) {
            throw new ApiError(400, 'INVALID_SESSION_ID');
        }
        if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
            throw new ApiError(400, 'INVALID_LATITUDE');
        }
        if (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
            throw new ApiError(400, 'INVALID_LONGITUDE');
        }

        const result = await this.pool.query(
            `WITH input AS (
                SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326) AS point
            ),
            geofences AS (
                SELECT session_id, geofence_polygon,
                    valid_time_range @> NOW() AS active, 'SESSION'::text AS source
                FROM attendance_session
                WHERE session_id = $3::uuid
                UNION ALL
                SELECT NULL::uuid, geofence_polygon, TRUE, 'DEFAULT'::text
                FROM geofence_config
                WHERE $3::uuid IS NULL AND config_id = 1
            ),
            classified AS (
                SELECT geofences.session_id, geofences.geofence_polygon,
                    geofences.active, geofences.source, input.point,
                    point_in_geofence(input.point, geofences.geofence_polygon) AS inside
                FROM geofences CROSS JOIN input
            )
            SELECT session_id, active, source, inside,
                CASE WHEN inside THEN NULL
                    ELSE ST_Distance(point::geography, ST_Boundary(geofence_polygon)::geography)
                END AS distance_meters
            FROM classified`,
            [longitude, latitude, sessionId || null]
        );

        if (result.rowCount === 0) {
            throw sessionId
                ? new ApiError(404, 'SESSION_NOT_FOUND')
                : new ApiError(503, 'DEFAULT_GEOFENCE_NOT_CONFIGURED');
        }
        if (!result.rows[0].active) {
            throw new ApiError(410, 'SESSION_NOT_ACTIVE');
        }

        return {
            session_id: result.rows[0].session_id,
            source: result.rows[0].source,
            inside: result.rows[0].inside,
            status: result.rows[0].inside ? 'INSIDE' : 'OUTSIDE',
            distance_meters: result.rows[0].distance_meters
        };
    }
}
