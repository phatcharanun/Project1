import crypto from 'node:crypto';

// shortcut: admins are the addresses in ADMIN_EMAILS; take the admin role from Microsoft SSO (an Entra ID
// group) once the institute's app is registered.
export function parseAdminEmails(value: unknown) {
    return new Set(String(value ?? '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean));
}

export const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
export const inRange = (value: unknown, min: number, max: number): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

// The polygon from what geojson.io shows: a FeatureCollection, a Feature or a bare geometry; the first
// Polygon wins. null unless every ring is closed, has 4+ points and stays in longitude/latitude range.
export function polygonFrom(geojson: any): { type: 'Polygon'; coordinates: number[][][] } | null {
    const geometry = geojson?.type === 'FeatureCollection'
        ? geojson.features?.find?.((feature: any) => feature?.geometry?.type === 'Polygon')?.geometry
        : geojson?.type === 'Feature' ? geojson.geometry : geojson;
    const rings = geometry?.type === 'Polygon' ? geometry.coordinates : null;
    if (!Array.isArray(rings) || rings.length === 0) return null;
    const valid = rings.every(ring => Array.isArray(ring) && ring.length >= 4 && ring.length <= 1000
        && ring.every(point => Array.isArray(point) && inRange(point[0], -180, 180) && inRange(point[1], -90, 90))
        && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]);
    return valid ? { type: 'Polygon', coordinates: rings.map(ring => ring.map(([lng, lat]) => [lng, lat])) } : null;
}
