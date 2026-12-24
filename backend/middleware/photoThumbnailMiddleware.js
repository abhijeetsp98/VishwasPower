/**
 * photoThumbnailMiddleware.js — prepares uploaded files for printing.
 *
 * Despite the name (kept because it is referenced from every department's
 * route file) this handles both kinds of upload:
 *   - images -> downscaled print thumbnails
 *   - PDFs   -> page images, so an attached document's contents can appear in
 *               the report instead of just its filename
 *
 * Mounted AFTER multer so req.files contains the written originals:
 *     router.post("/setTable", upload.any(), generateThumbnails, setTableData);
 *
 * WHY HERE
 * Converting at upload (a few files per form save) instead of at download
 * (40-80 photos plus a multi-page document while the user waits) keeps PDF
 * generation to pure disk reads. See utils/photoProcessor.js and
 * utils/pdfRasterizer.js.
 *
 * SAFETY CONTRACT
 * This sits in the path a site engineer uses to SAVE FIELD DATA. It must
 * never be the reason a save fails. Therefore it:
 *   - always calls next(), on every path
 *   - never calls next(err)
 *   - swallows and logs any error
 * If a thumbnail or page image is missing, it is regenerated lazily at
 * download time (photoEmbedder.js / photoRender.js), so the worst case is a
 * slower first download.
 */

import { processUploadedPhotos, processUploadedDocuments } from "../utils/photoProcessor.js";

export async function generateThumbnails(req, res, next) {
  try {
    if (req.files && req.files.length > 0) {
      // Images -> print thumbnails. PDFs -> page images, so the report can show
      // the document's contents rather than just naming the file. Both are
      // no-ops when the upload contains none of that kind.
      await processUploadedPhotos(req.files);
      await processUploadedDocuments(req.files);
    }
  } catch (err) {
    // Deliberately swallowed — see SAFETY CONTRACT above.
    console.warn(`[photoThumbnailMiddleware] skipped: ${err.message}`);
  }
  next();
}