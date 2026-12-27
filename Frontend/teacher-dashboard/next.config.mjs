// Static export served by the NestJS backend at /teacher (Backend/src/app.ts), on the same origin as /api.
/** @type {import('next').NextConfig} */
const nextConfig = {
    output: 'export',
    basePath: '/teacher',
    images: { unoptimized: true }
};

export default nextConfig;
