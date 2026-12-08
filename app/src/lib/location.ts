// The phone's position, asked for only when the person taps for it or answers a near-a-place task.
import { api } from './api';

export class LocationError extends Error {}

function current(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new LocationError('This browser cannot tell where you are.'));
      return;
    }
    // Browsers only give a position to secure (https) pages, localhost aside.
    if (!window.isSecureContext) {
      reject(new LocationError('Location only works on a secure (https) address.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      resolve,
      (e) =>
        reject(
          new LocationError(
            e.code === e.PERMISSION_DENIED
              ? 'Location is switched off for this site. Allow it in your browser settings, then try again.'
              : 'Your phone could not find where you are. Try again near a window or outside.',
          ),
        ),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 },
    );
  });
}

/** Reads the position and tells the server, which keeps it in memory for a few minutes only. */
export async function shareLocation(): Promise<void> {
  const { coords } = await current();
  await api.setPosition({ lat: coords.latitude, lng: coords.longitude, accuracyM: coords.accuracy });
}
