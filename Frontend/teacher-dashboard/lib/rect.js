// A classroom frame as a rotated rectangle, to and from the GeoJSON polygon the API stores.
// width runs east-west and length north-south at angle 0; angle is degrees clockwise, sizes are metres.
const METERS_PER_DEGREE = 111_320;
const lngScale = lat => METERS_PER_DEGREE * Math.cos(lat * Math.PI / 180);
const round = (value, digits) => Number(value.toFixed(digits));

export function rectPolygon({ lat, lng, width, length, angle }) {
    const rad = angle * Math.PI / 180;
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
        const x = sx * width / 2;
        const y = sy * length / 2;
        return [
            round(lng + (x * Math.cos(rad) + y * Math.sin(rad)) / lngScale(lat), 8),
            round(lat + (y * Math.cos(rad) - x * Math.sin(rad)) / METERS_PER_DEGREE, 8)
        ];
    });
    return { type: 'Polygon', coordinates: [[...corners, corners[0]]] };
}

// The frame a saved polygon was made from; null when it is not a rectangle (drawn by hand on geojson.io).
export function rectFrom(polygon) {
    const ring = polygon.coordinates[0];
    if (polygon.coordinates.length !== 1 || ring.length !== 5) return null;
    const corners = ring.slice(0, 4);
    const lng = corners.reduce((sum, point) => sum + point[0], 0) / 4;
    const lat = corners.reduce((sum, point) => sum + point[1], 0) / 4;
    const [a, b, c, d] = corners.map(point => [(point[0] - lng) * lngScale(lat), (point[1] - lat) * METERS_PER_DEGREE]);
    // A rectangle: every corner is equally far from the centre, and opposite corners mirror each other.
    const far = [a, b, c, d].map(point => Math.hypot(...point));
    const mirrored = Math.hypot(a[0] + c[0], a[1] + c[1]) < 0.2 && Math.hypot(b[0] + d[0], b[1] + d[1]) < 0.2;
    if (!mirrored || Math.max(...far) - Math.min(...far) > 0.2) return null;
    let angle = Math.atan2(a[1] - b[1], b[0] - a[0]) * 180 / Math.PI;
    // Half a turn gives the same rectangle: keep the angle inside the slider's -90..90.
    if (angle > 90) angle -= 180;
    if (angle < -90) angle += 180;
    return {
        lat: round(lat, 7), lng: round(lng, 7), angle: round(angle, 1),
        width: round(Math.hypot(b[0] - a[0], b[1] - a[1]), 1), length: round(Math.hypot(c[0] - b[0], c[1] - b[1]), 1)
    };
}
