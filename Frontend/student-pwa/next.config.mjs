// Static export: `npm run build` writes plain files to out/, which Express serves on the same origin as /api.
/** @type {import('next').NextConfig} */
const nextConfig = {
    output: 'export',
    images: { unoptimized: true }
};

export default nextConfig;
