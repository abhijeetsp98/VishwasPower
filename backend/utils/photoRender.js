/**
 * photoRender.js — bridges async photo embedding into the SYNCHRONOUS
 * template generators.
 *
 * THE PROBLEM
 * generatePhotoThumbnails() is called from inside template literals in ~27
 * places per generator:
 *     `... ${generatePhotoThumbnails(formData.photos)} ...`
 * Reading files is async, but you cannot `await` inside a template literal.
 * Converting every form function to async would mean touching all 27 call
 * sites in each of 3 generators — a large, error-prone diff.
 *
 * THE APPROACH: two phases.
 *   1. PREPARE (async, once per PDF) — walk the whole project document,
 *      collect every photo path, and embed them all in parallel into a cache.
 *   2. RENDER (sync) — generatePhotoThumbnails() becomes a pure cache
 *      lookup, so every form function stays synchronous and untouched.
 *
 * Only generateHTMLTemplate / generateStage0HTMLTemplate become async, which
 * means just 6 `await`s at the controller call sites.
 *
 * Phase 1 also lets us read every photo concurrently instead of one per form,
 * which is faster than a sequential walk would be.
 */

import { createPhotoEmbedder } from "./photoEmbedder.js";
import { MAX_PHOTOS_PER_PDF } from "./photoConfig.js";

/**
 * Active render context. Set by prepare(), read by renderPhotoBlock().
 *
 * A module-level singleton is safe here because PDF generation is
 * effectively serialised: each request creates a context, renders its HTML
 * synchronously in one tick, then releases it. renderPhotoBlock() never
 * awaits, so no other request can interleave between prepare() and the end
 * of rendering.
 */
let ctx = null;

/** Recursively collect every photo path in a project document. */
function collectPhotoPaths(node, out, depth = 0) {
  if (!node || typeof node !== "object" || depth > 12) return out;

  if (Array.isArray(node)) {
    for (const v of node) collectPhotoPaths(v, out, depth + 1);
    return out;
  }

  for (const [key, value] of Object.entries(node)) {
    if (key === "photos" && value && typeof value === "object") {
      for (const pv of Object.values(value)) {
        if (typeof pv === "string" && pv.trim()) out.add(pv);
        else if (Array.isArray(pv)) {
          for (const p of pv) if (typeof p === "string" && p.trim()) out.add(p);
        }
      }
    } else if (value && typeof value === "object") {
      collectPhotoPaths(value, out, depth + 1);
    }
  }
  return out;
}

/**
 * PHASE 1 — embed every photo in the document up front.
 * Must be awaited before generating HTML.
 *
 * @param {object} data the full project document from Mongo
 * @param {{max?:number}} opts
 * @returns {Promise<{total:number, embedded:number, skippedMissing:number, skippedOverCap:number}>}
 */
export async function prepare(data, opts = {}) {
  const max = opts.max ?? MAX_PHOTOS_PER_PDF;
  const embedder = createPhotoEmbedder({ max });
  const paths = [...collectPhotoPaths(data, new Set())];

  // Parallel: resizing already happened at upload, so this is pure I/O.
  const uris = await Promise.all(paths.map((p) => embedder.embed(p)));

  const cache = new Map();
  paths.forEach((p, i) => cache.set(p, uris[i]));

  const s = embedder.stats();
  ctx = { cache, stats: { total: paths.length, ...s } };

  if (paths.length > 0) {
    console.log(
      `[photoRender] ${s.embedded}/${paths.length} photos embedded` +
        (s.skippedMissing ? `, ${s.skippedMissing} missing` : "") +
        (s.skippedOverCap ? `, ${s.skippedOverCap} over cap` : "")
    );
  }
  return ctx.stats;
}

/** Release the context. Call in a finally block after rendering. */
export function release() {
  ctx = null;
}

/** Stats from the last prepare(), for logging/assertions. */
export function getStats() {
  return ctx ? ctx.stats : null;
}

function escapeAttr(s) {
  return String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/** Turn a camelCase/snake_case photo key into a readable caption. */
function labelFor(key) {
  return String(key)
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^./, (c) => c.toUpperCase());
}

/**
 * PHASE 2 — synchronous HTML for a form's photos.
 *
 * EMPTY STATE: returns "" when nothing embedded successfully, so a form with
 * no photos (or whose photo files are missing from disk) produces no heading
 * and no empty bordered box — zero wasted space on paper. This is why the
 * check is on the embed RESULT, not on whether `photos` has keys.
 *
 * @param {object} photos the form's photos map
 * @returns {string} HTML, or "" to render nothing
 */
export function renderPhotoBlock(photos) {
  if (!ctx || !photos || typeof photos !== "object") return "";

  // Flatten to {label, path}, preserving array ordering.
  const entries = [];
  for (const [key, value] of Object.entries(photos)) {
    if (typeof value === "string" && value.trim()) {
      entries.push({ label: labelFor(key), p: value });
    } else if (Array.isArray(value)) {
      const multi = value.filter((v) => typeof v === "string" && v.trim());
      multi.forEach((v, i) => {
        entries.push({
          label: multi.length > 1 ? `${labelFor(key)} ${i + 1}` : labelFor(key),
          p: v,
        });
      });
    }
  }

  // Keep only photos that actually embedded.
  const usable = entries
    .map((e) => ({ label: e.label, uri: ctx.cache.get(e.p) }))
    .filter((e) => e.uri);

  if (usable.length === 0) return "";

  const items = usable
    .map(
      (e) => `
        <div class="photo-upload-item">
          <label>${escapeAttr(e.label)}</label>
          <img src="${e.uri}" alt="${escapeAttr(e.label)}" />
        </div>`
    )
    .join("");

  // Only mention omitted photos if some were actually dropped by the cap.
  const capped = ctx.stats.skippedOverCap > 0
    ? `<p class="photo-cap-note">${ctx.stats.skippedOverCap} further photo(s) not shown (report limit ${ctx.stats.max}).</p>`
    : "";

  return `
    <div class="photo-upload-section">
      <h4>Attached Photos</h4>
      <div class="photo-upload-grid">${items}
      </div>
      ${capped}
    </div>
  `;
}