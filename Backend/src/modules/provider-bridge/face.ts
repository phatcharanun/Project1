// Provider 2 (PoC): the only code that calls the AI Face service (FaceService/, FastAPI + InsightFace).
// It stores nothing: `template` is the student's sealed face embedding, kept on the phone only.
import { ApiError } from '../../common/api-error.js';

const TIMEOUT_MS = 10_000;

export interface FaceProvider {
    enroll(studentId: string, image: string): Promise<{ template: string }>;
    verify(studentId: string, image: string, template: string): Promise<{ match: boolean; score: number }>;
}

// Refusals the student can act on; any other failure means the service is not usable now.
const REFUSALS = new Set([
    'NO_FACE', 'MULTIPLE_FACES', 'NOT_LIVE', 'FACE_TOO_CLOSE', 'INVALID_IMAGE', 'INVALID_TEMPLATE'
]);

// null when FACE_SERVICE_URL is empty: the provider is unplugged and the PWA hides it.
export function createFaceProvider(
    env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch
): FaceProvider | null {
    const baseUrl = env.FACE_SERVICE_URL;
    if (!baseUrl) return null;

    async function call(path: string, body: Record<string, string>) {
        let status: number;
        let data: any;
        try {
            const response = await fetchImpl(new URL(path, baseUrl), {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(TIMEOUT_MS)
            });
            status = response.status;
            data = await response.json();
        } catch (error) {
            console.error('Face service unreachable:', (error as Error).message);
            throw new ApiError(503, 'FACE_SERVICE_UNAVAILABLE');
        }
        if (status === 200) return data;
        if (REFUSALS.has(data?.error)) throw new ApiError(422, data.error);
        console.error('Face service failed:', status, data?.error);
        throw new ApiError(503, 'FACE_SERVICE_UNAVAILABLE');
    }

    return {
        enroll: (studentId, image) => call('/v1/enroll', { student_id: studentId, image }),
        verify: (studentId, image, template) => call('/v1/verify', { student_id: studentId, image, template })
    };
}
