// Makes a camera photo small before it leaves the phone: at most PHOTO_RULES.maxSide pixels on the long side,
// as a JPEG. Redrawing it also drops everything hidden in the file (place, phone model, time).
import { PHOTO_RULES } from './contract';

/** Aimed for, so a photo goes through on a slow connection; PHOTO_RULES.maxBytes is the server's hard limit. */
const TARGET_BYTES = 400_000;
const QUALITIES = [0.82, 0.7, 0.58, 0.46];

export class PhotoError extends Error {}

export async function shrinkPhoto(file: Blob): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    // 'from-image' turns the picture the right way up using the camera's rotation note, before we drop the note.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new PhotoError('This file could not be read as a photo. Please take it with the camera.');
  }
  try {
    const scale = Math.min(1, PHOTO_RULES.maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new PhotoError('This browser could not prepare the photo.');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    let out: Blob | null = null;
    for (const quality of QUALITIES) {
      out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (out && out.size <= TARGET_BYTES) break;
    }
    if (!out || out.size > PHOTO_RULES.maxBytes) throw new PhotoError('This browser could not make the photo small enough.');
    return out;
  } finally {
    bitmap.close();
  }
}
