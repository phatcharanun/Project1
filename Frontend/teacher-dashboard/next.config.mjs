// Static export served by Express at /teacher (Backend/Node.js), on the same origin as /api.
/** @type {import('next').NextConfig} */
const nextConfig = {
    output: 'export',
    basePath: '/teacher',
    images: { unoptimized: true }
};

export default nextConfig;
