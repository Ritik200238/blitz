import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Screens only. The API lives in ../engine (it needs a machine that stays on, next to the Fiber nodes),
// so every /api call is passed through to it. On Vercel set ENGINE_URL to the engine's public address.
const engine = (process.env.ENGINE_URL || 'http://127.0.0.1:8460').replace(/\/$/, '');
// The hosted MCP server (ai/src/mcp/http.ts): /mcp on this site, so an AI client needs only our address and a key.
const mcp = (process.env.MCP_URL || 'http://127.0.0.1:8451').replace(/\/$/, '');

/** @type {import('next').NextConfig} */
const config = {
  poweredByHeader: false,
  // Lets several dev servers run from this folder at once (each with its own build folder).
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // The browser wallet (Fiber WASM node) uses SharedArrayBuffer. Browsers only allow that on
  // "cross-origin isolated" pages, which needs these headers on every page.
  // Source: fiber-docs build/sdk/wasm-node.mdx, "Browser Security Requirements".
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
        { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
        { key: 'Cross-Origin-Resource-Policy', value: 'cross-origin' },
        // Nobody may put these pages in a frame (a hidden Cash out or admin button under a stranger's page).
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        // A judge link carries its code in the address: other sites get our name only, never the path.
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        // Photo and near-me tasks need the camera and place; recording jobs need the microphone or the screen.
        { key: 'Permissions-Policy', value: 'camera=(self), geolocation=(self), microphone=(self), display-capture=(self)' },
      ],
    }];
  },
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${engine}/api/:path*` },
      { source: '/mcp', destination: `${mcp}/mcp` },
      // For apps that connect with an address only (no header): the key in the path. Use a key made for that app.
      { source: '/mcp/k/:key', destination: `${mcp}/mcp/k/:key` },
    ];
  },
  // This folder sits inside a bigger folder with its own package-lock.json; tell Next which root is ours.
  turbopack: { root: path.dirname(fileURLToPath(import.meta.url)) },
  transpilePackages: ['@fiber-pay/sdk', '@nervosnetwork/fiber-js'],
};
export default config;
