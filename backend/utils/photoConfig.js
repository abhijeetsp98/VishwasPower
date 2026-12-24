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
 * Maximum pages of an attached PDF rendered into a report.
 *
 * The signed/stamped dispatch paperwork is normally 1-3 pages, but nothing
 * stops someone attaching a 30-page scan. Each page is a full-width image
 * (~250-400 KB of base64 at the settings below), so an uncapped document could
 * add tens of MB to the report HTML and push Chrome into a navigation timeout.
 * Past this cap the report prints an "N further page(s) not shown" note rather
 * than silently dropping them.
 */
export const MAX_PDF_PAGES_EMBEDDED = 10;

/**
 * Rasterisation resolution for attached PDF pages.
 *
 * Why 150: A4 at 150 DPI is ~1240x1754 px, which keeps a rubber stamp, a
 * handwritten signature and dispatch table text legible in print and when
 * zoomed on screen. 200 DPI roughly doubles the bytes for little visible gain
 * on paper; 100 DPI starts to smear stamp text.
 *
 * Unlike photos (THUMB_WIDTH 500, shown in a 3-up grid at 120px tall) these
 * pages are documents meant to be READ, so they get far more pixels.
 */
export const PDF_RASTER_DPI = 150;

/** JPEG quality for rasterised PDF pages. */
export const PDF_PAGE_QUALITY = 70;

/**
 * Derive the page-image path for page `n` of a PDF, e.g.
 *   Stage0_Form2_signAndStampPdf.pdf  ->  Stage0_Form2_signAndStampPdf.page-3.jpg
 *
 * Kept beside the original for the same reason thumbnails are: no new
 * directory tree, and deleting a project folder removes the derivatives too.
 */
export function pdfPagePathFor(originalPath, n) {
  const ext = path.extname(originalPath);
  const base = ext ? originalPath.slice(0, -ext.length) : originalPath;
  return `${base}.page-${n}.jpg`;
}

/**
 * Sidecar recording a rasterised PDF's real page count, written beside the
 * page images.
 *
 * Without it, knowing "page 1 of 15" would mean asking Ghostscript for the
 * count on EVERY download even when the page images are already cached — and
 * on a host where Ghostscript is missing or broken, cached pages could not be
 * used at all because the count would come back 0.
 */
export function pdfMetaPathFor(originalPath) {
  const ext = path.extname(originalPath);
  const base = ext ? originalPath.slice(0, -ext.length) : originalPath;
  return `${base}.pages.json`;
}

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