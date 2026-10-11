/**
 * photoThumbnailMiddleware.js — generates print thumbnails after upload.
 *
 * Mounted AFTER multer so req.files contains the written originals:
 *     router.post("/setTable", upload.any(), generateThumbnails, setTableData);
 *
 * WHY HERE
 * Resizing at upload (a few photos per form save, ~0.3s) instead of at
 * download (40-80 photos while the user waits) keeps PDF generation to pure
 * disk reads. See utils/photoProcessor.js.
 *
 * SAFETY CONTRACT
 * This sits in the path a site engineer uses to SAVE FIELD DATA. It must
 * never be the reason a save fails. Therefore it:
 *   - always calls next(), on every path
 *   - never calls next(err)
 *   - swallows and logs any error
 * If a thumbnail is missing, photoEmbedder.js regenerates it lazily at
 * download time, so the worst case is a slower first download.
 */

import { processUploadedPhotos } from "../utils/photoProcessor.js";

export async function generateThumbnails(req, res, next) {
  try {
    if (req.files && req.files.length > 0) {
      await processUploadedPhotos(req.files);
    }
  } catch (err) {
    // Deliberately swallowed — see SAFETY CONTRACT above.
    console.warn(`[photoThumbnailMiddleware] skipped: ${err.message}`);
  }
  next();
}