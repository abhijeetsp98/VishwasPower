/**
 * photoEmbedder.js — turns stored photo paths into inline base64 data URIs
 * for PDF generation.
 *
 * WHY BASE64 AND NOT <img src="http://...">
 * The PDF HTML is loaded via Puppeteer's page.setContent(), so the page
 * origin is about:blank. A relative URL like "/uploads/x.jpg" has no base to
 * resolve against and 404s. The previous code built src from
 * process.env.BACKEND_API_BASE_URL, which is never set anywhere in this
 * repo, so it fell back to "" and produced exactly those broken relative
 * URLs — photos could never have rendered.
 *
 * Fetching over HTTPS instead would mean Chrome opening a connection back to
 * our own server for every photo, which is what made generation slow and
 * what networkidle0 was stalling on. Reading from disk removes the network
 * entirely. (This is the same approach already proven for Header.jpg /
 * FirstPage.jpg via getImageAsBase64 in the generators.)
 *
 * PATH RESOLUTION
 * Mongo stores multer's file.path, e.g.
 *   uploads/AutoTransformer/HG_infra/V-M-3287/1760012345.jpg
 * The upload routes build that destination as a RELATIVE string, so it
 * resolves against process.cwd() rather than the backend directory. That
 * works today only because pm2 happens to start with cwd=backend. We try
 * both roots so the embedder stays correct either way.
 */

import fs from "fs/promises";
import path from "path";
import sharp from "sharp";
import {
  UPLOADS_ROOT,
  THUMB_WIDTH,
  THUMB_QUALITY,
  MAX_PHOTOS_PER_PDF,
  MAX_PDF_PAGES_EMBEDDED,
  thumbPathFor,
} from "./photoConfig.js";
import { rasterizePdf } from "./pdfRasterizer.js";

const BACKEND_ROOT = path.join(UPLOADS_ROOT, "..");

const MIME_BY_EXT = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
};

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a DB-stored photo path to an absolute path on disk.
 * Returns null if the file cannot be found under either root.
 */
async function resolveOnDisk(storedPath) {
  if (!storedPath || typeof storedPath !== "string") return null;

  // Normalise: strip a leading slash and any accidental full URL prefix so
  // "/uploads/x.jpg" and "https://host/uploads/x.jpg" both reduce to
  // "uploads/x.jpg".
  let rel = storedPath.replace(/\\/g, "/").trim();
  rel = rel.replace(/^https?:\/\/[^/]+\//i, "");
  rel = rel.replace(/^\/+/, "");

  const candidates = [
    path.join(BACKEND_ROOT, rel), // backend/uploads/...  (intended layout)
    path.resolve(rel),            // cwd-relative         (legacy fallback)
  ];

  for (const c of candidates) {
    // Containment check: never read outside backend/uploads, even if a
    // malformed DB value contains "../".
    const normalized = path.normalize(c);
    if (!normalized.startsWith(UPLOADS_ROOT)) continue;
    if (await exists(normalized)) return normalized;
  }
  return null;
}

/**
 * Get the bytes to embed for one photo, preferring the pre-made thumbnail.
 *
 * Order:
 *   1. <name>.thumb.jpg — created at upload time, the fast path
 *   2. generate it now from the original, then cache it to disk
 *      (covers photos uploaded before thumbnailing existed; slow once only)
 */
async function readForEmbed(absOriginal) {
  const absThumb = thumbPathFor(absOriginal);

  if (await exists(absThumb)) {
    return { buf: await fs.readFile(absThumb), mime: "image/jpeg" };
  }

  // Lazy fallback for pre-existing photos.
  try {
    const buf = await sharp(absOriginal)
      .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
      .jpeg({ quality: THUMB_QUALITY, mozjpeg: true })
      .toBuffer();

    // Cache so the next download is fast. Failure to write is harmless.
    fs.writeFile(absThumb, buf).catch(() => {});
    return { buf, mime: "image/jpeg" };
  } catch {
    // sharp couldn't process it (corrupt file, odd format). Fall back to the
    // raw bytes rather than dropping the photo — size is less important than
    // the engineer's evidence being present.
    const ext = path.extname(absOriginal).toLowerCase();
    return { buf: await fs.readFile(absOriginal), mime: MIME_BY_EXT[ext] || "image/jpeg" };
  }
}

/**
 * Embed an attached PDF's pages as inline images.
 *
 * Rasterising is idempotent and cached on disk by pdfRasterizer, so calling
 * this during a download is cheap for any document already processed at upload
 * time. For documents uploaded BEFORE this feature existed it rasterises now —
 * the same lazy-regeneration fallback readForEmbed() uses for thumbnails.
 *
 * Always resolves. `{pageUris: [], total: 0}` means "cannot show pages" (file
 * gone, unreadable, or no Ghostscript) and the caller must fall back to naming
 * the file.
 *
 * @param {string} storedPath value from Mongo, e.g. "uploads/.../x.pdf"
 * @returns {Promise<{pageUris: string[], total: number}>} `total` is the real
 *   page count, which may exceed pageUris.length when the cap applied.
 */
export async function embedPdfPages(storedPath, { maxPages = MAX_PDF_PAGES_EMBEDDED } = {}) {
  try {
    const abs = await resolveOnDisk(storedPath);
    if (!abs) return { pageUris: [], total: 0 };

    const { pages, total } = await rasterizePdf(abs, { maxPages });
    if (pages.length === 0) return { pageUris: [], total: 0 };

    const bufs = await Promise.all(pages.map((p) => fs.readFile(p)));
    return {
      pageUris: bufs.map((b) => `data:image/jpeg;base64,${b.toString("base64")}`),
      total,
    };
  } catch (err) {
    console.warn(`[photoEmbedder] could not embed pages of ${storedPath}: ${err.message}`);
    return { pageUris: [], total: 0 };
  }
}

/**
 * Creates a per-PDF embedder.
 *
 * Returns a stateful object because two things must be scoped to a single
 * PDF render:
 *   - the photo cap (counted across the whole report, not per form)
 *   - the memo cache (the same photo can appear in more than one form; read
 *     and encode it only once)
 */
export function createPhotoEmbedder({ max = MAX_PHOTOS_PER_PDF } = {}) {
  const memo = new Map();   // storedPath -> dataUri ("" means known-bad)
  let embedded = 0;
  let skippedMissing = 0;
  let skippedOverCap = 0;

  /**
   * @param {string} storedPath value from Mongo
   * @returns {Promise<string>} a data: URI, or "" if unavailable/over cap
   */
  async function embed(storedPath) {
    if (memo.has(storedPath)) return memo.get(storedPath);

    if (embedded >= max) {
      skippedOverCap++;
      return "";
    }

    const abs = await resolveOnDisk(storedPath);
    if (!abs) {
      skippedMissing++;
      memo.set(storedPath, "");
      return "";
    }

    try {
      const { buf, mime } = await readForEmbed(abs);
      const uri = `data:${mime};base64,${buf.toString("base64")}`;
      memo.set(storedPath, uri);
      embedded++;
      return uri;
    } catch (err) {
      console.warn(`[photoEmbedder] could not embed ${storedPath}: ${err.message}`);
      skippedMissing++;
      memo.set(storedPath, "");
      return "";
    }
  }

  /**
   * Embed a photos map, e.g. { transformerPhoto: "uploads/...", ... }
   *
   * Reads run in parallel — with resizing moved to upload time this is
   * I/O-bound, so parallelism is a straight win and won't spike CPU.
   *
   * @returns {Promise<Array<{key:string, uri:string}>>} only entries that
   *          embedded successfully. An empty array means the caller must
   *          render NOTHING — no heading, no empty bordered box.
   */
  async function embedMap(photos) {
    if (!photos || typeof photos !== "object") return [];

    // Flatten: a value may be a single path or an array of paths.
    const entries = [];
    for (const [key, value] of Object.entries(photos)) {
      if (typeof value === "string" && value.trim()) {
        entries.push({ key, p: value });
      } else if (Array.isArray(value)) {
        value.forEach((v, i) => {
          if (typeof v === "string" && v.trim()) {
            entries.push({ key: value.length > 1 ? `${key} ${i + 1}` : key, p: v });
          }
        });
      }
    }
    if (entries.length === 0) return [];

    const uris = await Promise.all(entries.map((e) => embed(e.p)));

    return entries
      .map((e, i) => ({ key: e.key, uri: uris[i] }))
      .filter((r) => r.uri !== "");
  }

  function stats() {
    return { embedded, skippedMissing, skippedOverCap, capped: skippedOverCap > 0, max };
  }

  return { embed, embedMap, stats };
}