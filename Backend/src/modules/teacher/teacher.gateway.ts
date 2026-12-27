import { Inject } from '@nestjs/common';
import {
    ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, SubscribeMessage, WebSocketGateway
} from '@nestjs/websockets';
import type { WebSocket } from 'ws';
import { PG_POOL, QR_TOKENS, TEACHER_TOKENS } from '../../common/tokens.js';
import { sessionIdPattern, type Queryable } from '../../common/types.js';
import type { QrTokens } from '../risk/index.js';
import { TeacherService } from './teacher.service.js';
import { qrMessage, teacherCourses, teacherFromToken } from './teacher.util.js';

// How often the dashboard gets the check-in list over the socket.
const ATTENDANCE_PUSH_MS = 3000;

// The WsAdapter in app.ts hands every frame to 'hello' as raw text: the dashboard sends plain JSON, not {event, data}.
export const HELLO = 'hello';

// WebSocket /api/teacher/ws. A browser cannot set headers on a WebSocket, so the first message carries the
// token: {"token": "...", "session_id": "..."}. Then the server pushes {type:"qr"} each QR step and
// {type:"attendance"} every ATTENDANCE_PUSH_MS, and {type:"closed"} once the session ends.
// shortcut: check-ins are polled from Postgres; publish them on Redis from attendance if many classes run at once.
@WebSocketGateway({ path: '/api/teacher/ws', maxPayload: 1024 })
export class TeacherGateway implements OnGatewayConnection, OnGatewayDisconnect {
    // [hello timeout or QR timer, attendance timer] per socket; a socket that said hello once ignores the rest.
    private readonly timers = new WeakMap<WebSocket, NodeJS.Timeout[]>();
    private readonly greeted = new WeakSet<WebSocket>();

    constructor(
        private readonly teacher: TeacherService,
        @Inject(PG_POOL) private readonly pool: Queryable,
        @Inject(TEACHER_TOKENS) private readonly tokens: Map<string, string>,
        @Inject(QR_TOKENS) private readonly qr: QrTokens
    ) {}

    handleConnection(socket: WebSocket) {
        // A socket that never says hello is closed after 10 s.
        this.timers.set(socket, [setTimeout(() => socket.close(), 10_000)]);
    }

    handleDisconnect(socket: WebSocket) {
        this.timers.get(socket)?.forEach(clearTimeout);
    }

    @SubscribeMessage(HELLO)
    async hello(@ConnectedSocket() socket: WebSocket, @MessageBody() data: string) {
        if (this.greeted.has(socket)) return;
        this.greeted.add(socket);
        const timers = this.timers.get(socket)!;
        clearTimeout(timers[0]);
        const send = (message: object) => socket.readyState === socket.OPEN && socket.send(JSON.stringify(message));
        const fail = (error: string) => {
            send({ type: 'error', error });
            socket.close();
        };

        let hello;
        try {
            hello = JSON.parse(data);
        } catch {
            return fail('INVALID_JSON');
        }
        const teacherId = teacherFromToken(this.tokens, hello?.token);
        if (!teacherId) return fail('TEACHER_LOGIN_REQUIRED');
        if (typeof hello.session_id !== 'string' || !sessionIdPattern.test(hello.session_id)) {
            return fail('INVALID_SESSION_ID');
        }
        const sessionId: string = hello.session_id;
        try {
            const { rows } = await this.pool.query(
                'SELECT course_id FROM attendance_session WHERE session_id = $1::uuid', [sessionId]);
            if (!rows[0] || !teacherCourses(teacherId).some(c => c.course_code === rows[0].course_id)) {
                return fail('SESSION_NOT_FOUND');
            }
        } catch {
            return fail('INTERNAL_SERVER_ERROR');
        }

        const pushQr = async () => {
            try {
                const active = await this.pool.query(
                    'SELECT valid_time_range @> NOW() AS active FROM attendance_session WHERE session_id = $1::uuid',
                    [sessionId]);
                if (!active.rows[0]?.active) {
                    send({ type: 'closed' });
                    return;
                }
                const message = await qrMessage(this.qr, sessionId);
                send(message);
                // Redraw right when the token changes.
                timers[0] = setTimeout(pushQr, Math.max(message.expires_at - Date.now(), 200));
            } catch (error) {
                console.error('[teacher ws] QR push failed:', (error as Error).message);
                timers[0] = setTimeout(pushQr, 2000);
            }
        };
        const pushAttendance = async () => {
            try {
                send({ type: 'attendance', attendance: await this.teacher.readAttendance(sessionId) });
            } catch (error) {
                console.error('[teacher ws] attendance push failed:', (error as Error).message);
            }
            timers[1] = setTimeout(pushAttendance, ATTENDANCE_PUSH_MS);
        };
        pushQr();
        pushAttendance();
        return undefined;
    }
}
