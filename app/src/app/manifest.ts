import type { MetadataRoute } from 'next';

// Lets a phone add Blitz to its home screen. An installed site is also more likely to have its saved data
// (the wallet) kept when the phone runs low on space.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Blitz: help AI, get paid in 1 second',
    short_name: 'Blitz',
    description: 'Answer small questions for AI and get paid in about a second.',
    start_url: '/start',
    scope: '/',
    display: 'standalone',
    background_color: '#f5f2ea',
    theme_color: '#0b6b36',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
