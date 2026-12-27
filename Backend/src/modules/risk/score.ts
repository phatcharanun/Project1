import net from 'node:net';
import type { Queryable } from '../../common/types.js';

// Multi-factor risk model for one check-in:
// 1. QR (Dynamic QR anti-replay) is pass/fail: an invalid token is REJECTED, no score needed.
// 2-4. Every other failed factor adds its weight to riskScore.
// PASSED needs every factor except the SOFT ones; a soft factor alone only raises the score.
// Defaults: an admin can change each weight and soft flag on the admin page (risk_config, loadRiskConfig).
// The factor labels in Frontend/student-pwa/lib/labels.js follow these keys: change both together.
export const WEIGHTS: Record<string, number> = {
    GEOFENCE: 0.35, // high: inside the session's area (ray-casting / PostGIS)
    NETWORK: 0.15, // medium: request from a campus network (CAMPUS_CIDRS)
    BIOMETRIC: 0.2, // WebAuthn fingerprint/face close to the scan time
    DEVICE_KEY: 0.1, // device integrity: scan signed by the student's registered device key
    TIME: 0.1, // session open now, scan inside its time and sent while fresh
    TRAVEL: 0.1 // anomaly: no impossible travel from the student's other check-ins
};
// A student on mobile data is off the campus network, so NETWORK alone must not flag a real check-in.
export const SOFT = new Set(['NETWORK']);

export const BIOMETRIC_MAX_GAP_MS = 5 * 60 * 1000;

// Impossible travel: faster than this between two check-ins of one student means a faked GPS or a shared account.
export const TRAVEL_MAX_KMH = 50;
// shortcut: fixed GPS error taken off each distance, so two scans from one spot seconds apart do not look like
// travel; use the phone's coords.accuracy instead once the scan sends (and signs) it.
export const GPS_TOLERANCE_M = 100;

export type Status = 'REJECTED' | 'FLAGGED' | 'PASSED';
export type NetworkCheck = (ip: string | undefined) => boolean | null;
export interface RiskConfig {
    weights: Record<string, number>;
    soft: Set<string>;
}

// True when the WebAuthn check happened within BIOMETRIC_MAX_GAP_MS of the scan, before or after it.
export function biometricNear(biometricAt: unknown, scannedAtMs: number) {
    return Number.isFinite(biometricAt) && Math.abs(scannedAtMs - (biometricAt as number)) <= BIOMETRIC_MAX_GAP_MS;
}

// metersPerSecond: fastest speed to any other check-in, or null when there is none (first scan of the day).
export function travelPossible(metersPerSecond: number) {
    return !(metersPerSecond * 3.6 > TRAVEL_MAX_KMH);
}

// cidrs: comma-separated list such as "10.0.0.0/8,203.0.113.0/24". Returns ip => true/false,
// or ip => null (not checked) when no range is configured.
export function createNetworkCheck(cidrs: unknown): NetworkCheck {
    const ranges = String(cidrs ?? '').split(',').map(range => range.trim()).filter(Boolean);
    if (ranges.length === 0) return () => null;
    const list = new net.BlockList();
    for (const range of ranges) {
        const [address, prefix] = range.split('/');
        const family = net.isIPv6(address) ? 'ipv6' : 'ipv4';
        if (!net.isIP(address)) throw new Error(`CAMPUS_CIDRS: invalid range "${range}"`);
        list.addSubnet(address, Number(prefix ?? (family === 'ipv6' ? 128 : 32)), family);
    }
    return ip => {
        // Express gives IPv4 clients of a dual-stack server as ::ffff:a.b.c.d.
        const plain = typeof ip === 'string' ? ip.replace(/^::ffff:(?=\d+\.)/, '') : '';
        const family = net.isIP(plain);
        return family !== 0 && list.check(plain, family === 6 ? 'ipv6' : 'ipv4');
    };
}

// factors: { QR, GEOFENCE, NETWORK, BIOMETRIC, DEVICE_KEY, TIME, TRAVEL }, true = passed.
// null = not checked (NETWORK before CAMPUS_CIDRS is set): neither a reason nor weight. Anything else fails.
// config: { weights, soft } from loadRiskConfig; the defaults when left out.
export function scoreScan(factors: Record<string, unknown>, { weights = WEIGHTS, soft = SOFT }: Partial<RiskConfig> = {}):
    { riskScore: number; status: Status; reasons: string[] } {
    if (factors.QR !== true) return { riskScore: 1, status: 'REJECTED', reasons: ['QR'] };
    const reasons = Object.keys(weights).filter(name => factors[name] !== true && factors[name] !== null);
    const riskScore = Math.round(reasons.reduce((sum, name) => sum + weights[name], 0) * 100) / 100;
    const status = reasons.every(name => soft.has(name)) ? 'PASSED' : 'FLAGGED';
    return { riskScore, status, reasons };
}

// Admin-set weights (risk_config) over the defaults; a factor with no row keeps its default.
export async function loadRiskConfig(pool: Queryable): Promise<RiskConfig> {
    const { rows } = await pool.query('SELECT factor, weight, soft FROM risk_config');
    const weights = { ...WEIGHTS };
    const soft = new Set(SOFT);
    for (const row of rows) {
        if (!Object.hasOwn(WEIGHTS, row.factor)) continue;
        weights[row.factor] = Number(row.weight);
        if (row.soft) soft.add(row.factor);
        else soft.delete(row.factor);
    }
    return { weights, soft };
}
