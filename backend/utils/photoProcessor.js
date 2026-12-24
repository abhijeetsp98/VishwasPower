/**
 * photoProcessor.js — generates print thumbnails at UPLOAD time.
 *
 * WHY AT UPLOAD, NOT AT DOWNLOAD
 * A site engineer uploads a handful of photos per form save, so resizing a
 * few images costs ~0.3s and is unnoticeable. Doing the same work during a
 * PDF download would mean resizing 40-80 images while the user waits, on a
 * VPS whose Chrome already runs with --single-process. Shifting the cost to
 * upload keeps downloads to pure disk reads.
 *
 * SAFETY CONTRACT — read this before changing anything here.
 * This module runs inside the upload request path. A site engineer saving a
 * form must NEVER lose data because thumbnailing failed. Therefore:
 *   - The original file is already written by multer before we run.
 *   - Every failure is caught and logged, never thrown.
 *   - processUploadedPhotos() always resolves, never rejects.
 * If a thumbnail is missing, photoEmbedder.js regenerates it lazily at
 * download time, so a failure here degrades speed and nothing else.
 */

import fs from "fs/promises";
import path from "path";
import sharp from "sharp";
import { THUMB_WIDTH, THUMB_QUALITY, thumbPathFor, IMAGE_EXT } from "./photoConfig.js";
import { rasterizePdf } from "./pdfRasterizer.js";

/**
 * Create a downscaled JPEG thumbnail next to the original.
 *
 * @param {string} absOriginalPath absolute path to the uploaded image
 * @returns {Promise<boolean>} true if a thumbnail now exists
 */
export async function createThumbnail(absOriginalPath) {
  try {
    if (!IMAGE_EXT.test(absOriginalPath)) return false;

    const thumbPath = thumbPathFor(absOriginalPath);
    if (thumbPath === absOriginalPath) return false; // already a thumbnail

    // Skip if already generated (idempotent across repeated form saves).
    try {
      await fs.access(thumbPath);
      return true;
    } catch {
      // doesn't exist yet — fall through and create it
    }

    await sharp(absOriginalPath)
      // withoutEnlargement: never upscale a photo that is already small.
      .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
      .jpeg({ quality: THUMB_QUALITY, mozjpeg: true })
      .toFile(thumbPath);

    return true;
  } catch (err) {
    // Non-fatal by design — see SAFETY CONTRACT above.
    console.warn(`[photoProcessor] thumbnail failed for ${absOriginalPath}: ${err.message}`);
    return false;
  }
}

/**
 * Generate thumbnails for all files from a multer upload.
 *
 * Call AFTER multer has written the originals. Always resolves.
 *
 * @param {Array<{path:string}>} files req.files from multer
 * @returns {Promise<{total:number, created:number}>}
 */
export async function processUploadedPhotos(files) {
  if (!Array.isArray(files) || files.length === 0) {
    return { total: 0, created: 0 };
  }

  // Parallel is fine here: a form save carries only a few photos, so this
  // won't spike memory the way resizing a whole project at once would.
  const results = await Promise.all(
    files.map((f) => (f?.path ? createThumbnail(f.path) : Promise.resolve(false)))
  );

  const created = results.filter(Boolean).length;
  if (created > 0) {
    console.log(`[photoProcessor] ${created}/${files.length} thumbnails ready`);
  }
  return { total: files.length, created };
}

/**
 * Rasterise uploaded PDFs to page images so the report can show their contents.
 *
 * Same upload-time reasoning as thumbnails: a dispatch PDF is attached once but
 * the report is downloaded repeatedly, and downloads run Chrome with
 * --single-process on the VPS. Doing it here keeps generation to disk reads.
 *
 * Non-PDF, non-image files are ignored. Always resolves — see the SAFETY
 * CONTRACT at the top of this file. If this fails or Ghostscript is absent,
 * photoRender.js rasterises lazily at download time instead.
 *
 * @param {Array<{path:string}>} files req.files from multer
 * @returns {Promise<{total:number, rendered:number}>}
 */
export async function processUploadedDocuments(files) {
  if (!Array.isArray(files) || files.length === 0) {
    return { total: 0, rendered: 0 };
  }

  const pdfs = files.filter(
    (f) => f?.path && path.extname(f.path).toLowerCase() === ".pdf"
  );
  if (pdfs.length === 0) return { total: 0, rendered: 0 };

  // Sequential, unlike thumbnails: Ghostscript is CPU-heavy and a form save
  // carries at most one or two documents, so there is nothing to gain from
  // running them in parallel and real risk in spiking a small VPS.
  let rendered = 0;
  for (const f of pdfs) {
    const { pages } = await rasterizePdf(f.path);
    if (pages.length > 0) rendered++;
  }

  return { total: pdfs.length, rendered };
}