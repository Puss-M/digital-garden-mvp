import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // `standalone` emits a self-contained server bundle under .next/standalone,
  // which is what the production Docker image copies. Without it the runtime
  // image would need the full node_modules tree.
  output: 'standalone',
  reactCompiler: true,
  poweredByHeader: false,
  // Route bodies are small; 1 MB is generous for a note plus tags and keeps a
  // single request from consuming the server's memory budget.
  experimental: {
    serverActions: { bodySizeLimit: '1mb' },
  },
  // The dev server treats 127.0.0.1 and localhost as different origins, which
  // makes HMR and /_next/* requests warn on every page. E2E and curl both use
  // 127.0.0.1, so it is listed explicitly rather than left to a wildcard.
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
