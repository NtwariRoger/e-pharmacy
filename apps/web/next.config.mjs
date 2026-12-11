/**
 * The browser talks to the API through this app's own origin (/api/v1/* is proxied), so the
 * refresh-token cookie is first-party and no CORS is involved. API_INTERNAL_URL is where the
 * Next.js server reaches the API (e.g. http://api:4000 inside docker compose).
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Rewrites are compiled into the build: set API_INTERNAL_URL at build time (Docker: build arg).
const apiUrl = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
const isDev = process.env.NODE_ENV !== 'production';

// Stripe.js (card payments) is the only third-party script. Inline scripts are needed by
// Next.js hydration; 'unsafe-eval' only in development (React Refresh).
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://js.stripe.com${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://api.stripe.com",
  'frame-src https://js.stripe.com https://hooks.stripe.com',
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@ropharma/shared'],
  // Self-contained server bundle for the Docker image (traced from the monorepo root).
  output: 'standalone',
  experimental: { outputFileTracingRoot: resolve(dirname(fileURLToPath(import.meta.url)), '../..') },
  async rewrites() {
    return [
      { source: '/api/v1/:path*', destination: `${apiUrl}/api/v1/:path*` },
    ];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), geolocation=(self), microphone=()' },
          ...(isDev ? [] : [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]),
        ],
      },
    ];
  },
};

export default nextConfig;
