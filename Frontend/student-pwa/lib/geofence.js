// GPS position and the PostGIS area check behind the GPS badge on the map.

export const DEFAULT_MAP_URL = 'https://www.openstreetmap.org/export/embed.html?bbox=100.5139%2C13.7670%2C100.5147%2C13.7675&layer=mapnik&marker=13.76725%2C100.51427';

export function mapUrl(lat, lng) {
    const west = (lng - 0.0004).toFixed(6);
    const south = (lat - 0.00025).toFixed(6);
    const east = (lng + 0.0004).toFixed(6);
    const north = (lat + 0.00025).toFixed(6);
    return `https://www.openstreetmap.org/export/embed.html?bbox=${west}%2C${south}%2C${east}%2C${north}&layer=mapnik&marker=${lat}%2C${lng}`;
}

// Resolves with {lat, lng}; rejects with the Thai message to show.
export function getPosition() {
    if (!window.isSecureContext) return Promise.reject(new Error('GPS ต้องใช้งานผ่าน HTTPS หรือ localhost'));
    if (!('geolocation' in navigator)) return Promise.reject(new Error('อุปกรณ์ไม่รองรับ Geolocation API'));
    return new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
            position => resolve({ lat: position.coords.latitude, lng: position.coords.longitude }),
            error => {
                console.error('GPS Error:', error);
                reject(new Error(error.code === error.PERMISSION_DENIED
                    ? 'ผู้ใช้ปฏิเสธการเข้าถึงตำแหน่ง'
                    : 'เกิดข้อผิดพลาดในการดึงตำแหน่ง'));
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
        );
    });
}

const badge = (text, color, bold = false) => ({ text, color, bold });

// The GPS badge text for this position: inside the QR session's area, or the default area without a session.
export async function checkGeofence(latitude, longitude, sessionId) {
    const checkMode = sessionId ? 'QR session' : 'default geofence';
    try {
        const response = await fetch('/api/geofence/check', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(sessionId ? { latitude, longitude, session_id: sessionId } : { latitude, longitude })
        });
        const isJson = (response.headers.get('content-type') || '').includes('application/json');
        const result = isJson ? await response.json() : null;
        if (!result) {
            console.error(`[Geofence] API unavailable (${checkMode}): HTTP ${response.status}, non-JSON response.`);
            return badge('ไม่พบเซิร์ฟเวอร์ตรวจสอบพื้นที่', 'red');
        }
        if (response.status === 404) return badge('ไม่พบรอบเช็คชื่อนี้', 'red');
        if (response.status === 410) return badge('รอบเช็คชื่อนี้ยังไม่เริ่มหรือหมดเวลาแล้ว', 'red');
        if (response.status === 503 && result.error === 'DEFAULT_GEOFENCE_NOT_CONFIGURED') {
            return badge('ยังไม่ได้ตั้งค่า Geofence ใน PostGIS', 'red');
        }
        if (!response.ok || typeof result.inside !== 'boolean') {
            throw new Error(`Geofence API returned HTTP ${response.status}`);
        }
        const distanceText = !result.inside && Number.isFinite(result.distance_meters)
            ? ` ${result.distance_meters.toFixed(1)} m`
            : '';
        return result.inside
            ? badge('อยู่ในเขตพื้นที่ (PostGIS)', 'green', true)
            : badge(`อยู่นอกเขตพื้นที่${distanceText} (PostGIS)`, 'red');
    } catch (error) {
        console.error(`[Geofence] API request failed (${checkMode}):`, error);
        return badge(navigator.onLine ? 'ตรวจสอบพื้นที่ไม่ได้ กรุณาลองใหม่' : 'ออฟไลน์ จะตรวจพื้นที่เมื่อส่งข้อมูล', 'red');
    }
}
