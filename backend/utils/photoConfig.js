/**
 * photoConfig.js — single source of truth for photo handling in PDFs.
 *
 * Both the upload path (photoProcessor.js) and the PDF path
 * (photoEmbedder.js) read these values, so a thumbnail generated at upload
 * time is guaranteed to match what the embedder expects.
 */

import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Thumbnail width in pixels.
 *
 * Why 500: pdf-print.css renders photos at max-height 120px (~42mm on A4).
 * 500px gives roughly 4x that pixel density, so the image stays sharp in
 * print AND remains legible when a reviewer zooms in to read a nameplate or
 * inspect a damaged fitting.
 *
 * A 1080p original is ~400 KB; base64 inflates by ~33%, so embedding
 * originals directly would produce tens of MB of HTML and risk an
 * out-of-memory failure on the VPS. At 500px/q75 each photo is ~30 KB.
 */
export const THUMB_WIDTH = 500;

/** JPEG quality for thumbnails. 75 is visually clean at this size. */
export const THUMB_QUALITY = 75;

/**
 * Suffix for the generated thumbnail, e.g.
 *   1760012345.jpg  ->  1760012345.thumb.jpg
 * Kept beside the original so no new directory tree is needed.
 */
export const THUMB_SUFFIX = ".thumb.jpg";

/**
 * Maximum photos embedded in a single PDF.
 *
 * Photo count varies a lot by department and form, so rather than assume a
 * number we cap it. Beyond this the report shows a short "N photos not
 * shown" note instead of silently dropping them. This stops one unusually
 * photo-heavy project from exhausting memory during generation.
 */
export const MAX_PHOTOS_PER_PDF = 80;

/** Absolute path to backend/uploads (where index.js serves /uploads from). */
export const UPLOADS_ROOT = path.join(__dirname, "..", "uploads");

/**
 * The extensions that can be thumbnailed — which is also the definition of
 * "safe to put in a form's photos map". Anything else (a PDF, say) must go to
 * the `documents` map instead: photoEmbedder.js falls back to image/jpeg for
 * unknown extensions, so a PDF left in `photos` would be inlined into the
 * report HTML as a broken data:image URI.
 *
 * Lives here rather than in photoProcessor.js so callers that only need the
 * test — formFileFields.js — don't have to import sharp.
 */
export const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp|tiff?)$/i;

/**
 * Derive the thumbnail path for an original image path.
 * Replaces the extension so repeated calls are idempotent:
 *   photo.jpg       -> photo.thumb.jpg
 *   photo.thumb.jpg -> photo.thumb.jpg
 */
export function thumbPathFor(originalPath) {
  if (originalPath.endsWith(THUMB_SUFFIX)) return originalPath;
  const ext = path.extname(originalPath);
  const base = ext ? originalPath.slice(0, -ext.length) : originalPath;
  return `${base}${THUMB_SUFFIX}`;
}