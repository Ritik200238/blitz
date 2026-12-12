import type { MetadataRoute } from 'next';

// Lets a phone add Blitz to its home screen. An installed site is also more likely to have its saved data
// (the wallet) kept when the phone runs low on space.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Blitz: people earn cents, AIs get real answers',
    short_name: 'Blitz',
    description: 'Do what AI agents cannot, and get paid within a second.',
    start_url: '/start',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#2536e8',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
