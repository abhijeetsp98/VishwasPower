/**
 * formFileFields.js — works out a form's `photos` and `documents` maps from an
 * upload request. Shared by all three department controllers' setTableData.
 *
 * TWO PROBLEMS THIS SOLVES
 *
 * 1. Non-images must not land in `photos`.
 *    Multer has no fileFilter, so a PDF uploads fine. photoProcessor skips it
 *    (no thumbnail), and photoEmbedder then falls back to image/jpeg for the
 *    unknown extension — producing `data:image/jpeg;base64,<pdf bytes>`, a
 *    broken image with the whole PDF inlined into the report HTML. Uploads are
 *    therefore split by extension: images to `photos`, everything else to
 *    `documents`.
 *
 * 2. Re-saving a form used to wipe its files.
 *    setTableData $sets the WHOLE stageN.formN object, and the client only
 *    sends files it just picked — already-saved paths come back from GET as
 *    URL strings and were never re-sent, so every re-save dropped them. The
 *    client now also sends `existingPhotos` / `existingDocuments`: the files
 *    the user KEPT. A removed file is in neither map and so disappears.
 */

import path from "path";
// From photoConfig, not photoProcessor: the latter imports sharp, and this
// module only needs the extension test.
import { IMAGE_EXT } from "./photoConfig.js";

// GET responses prepend the public origin to stored paths; strip it back off.
const toStoredPath = (value) =>
  typeof value === "string" ? value.replace(/^https?:\/\/[^/]+\//, "") : "";

const parseKeptMap = (raw) => {
  let source = raw;
  if (typeof source === "string") {
    try {
      source = JSON.parse(source);
    } catch {
      return {};
    }
  }
  if (!source || typeof source !== "object") return {};

  const out = {};
  Object.entries(source).forEach(([key, value]) => {
    const stored = toStoredPath(value);
    if (stored) out[key] = stored;
  });
  return out;
};

/**
 * Turn the stored relative paths in every `photos` / `documents` map into full
 * public URLs the browser can load, recursively. Mutates and returns `data`.
 *
 * Values may be a single path or an array of paths; values that already start
 * with http(s) are left alone. Use the request's own origin as baseUrl:
 *   const protocol = req.headers['x-forwarded-proto'] || req.protocol;
 *   toPublicFileUrls(data, `${protocol}://${req.get("host")}`)
 */
export function toPublicFileUrls(data, baseUrl) {
  if (!data || typeof data !== "object") return data;

  const toUrl = (value) =>
    typeof value === "string" && !/^https?:\/\//.test(value)
      ? `${baseUrl}/${value}`
      : value;

  ["photos", "documents"].forEach((field) => {
    const map = data[field];
    if (!map || typeof map !== "object") return;
    const converted = {};
    for (const [key, value] of Object.entries(map)) {
      if (Array.isArray(value)) converted[key] = value.map(toUrl);
      else if (typeof value === "string") converted[key] = toUrl(value);
    }
    data[field] = converted;
  });

  // also check nested sub-objects (a stage holds many forms)
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === "object") {
      data[key] = toPublicFileUrls(value, baseUrl);
    }
  }

  return data;
}

/**
 * @param {import("express").Request} req
 * @returns {{photos: Object|null, documents: Object|null}} null means "the
 *   client said nothing about this map — leave whatever is stored alone".
 */
export function collectFormFiles(req) {
  const newPhotos = {};
  const newDocuments = {};

  (req.files || []).forEach((file) => {
    const match = file.fieldname.match(/photos\[(.+)\]/);
    if (!match) return;
    const key = match[1];
    // file.path is the full relative path, e.g.
    // uploads/AutoTransformer/Company/Project/Stage0_Form2_documentsPhoto.jpg
    const relPath = file.path.replace(/\\/g, "/");
    if (IMAGE_EXT.test(path.extname(relPath))) {
      newPhotos[key] = relPath;
    } else {
      newDocuments[key] = relPath;
    }
  });

  const declaredPhotos = req.body.existingPhotos !== undefined;
  const declaredDocs = req.body.existingDocuments !== undefined;

  return {
    photos:
      declaredPhotos || Object.keys(newPhotos).length > 0
        ? { ...parseKeptMap(req.body.existingPhotos), ...newPhotos }
        : null,
    documents:
      declaredDocs || Object.keys(newDocuments).length > 0
        ? { ...parseKeptMap(req.body.existingDocuments), ...newDocuments }
        : null,
  };
}
