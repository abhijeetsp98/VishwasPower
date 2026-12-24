/**
 * projectNameLink.js — keeping the project LIST and the project DATA in sync.
 *
 * WHY THIS EXISTS
 * A project's name is stored in two places:
 *   1. the company document's `companyProjects[].name` (what the UI lists), and
 *   2. the data document's `projectName` (where the forms actually live).
 * They are joined by nothing but the {companyName, projectName} string pair, so
 * if a rename updates one and not the other the forms become unreachable:
 * getCompleteTable does an exact findOne and returns 404, and the UI then shows
 * blank forms — which reads to a customer as "our data was deleted".
 *
 * That is exactly what happened to WCR jabalpur / V/M1087 Churhat on
 * 2026-12-21: the list was renamed, the data document was not, and 20 forms
 * across 7 stages appeared to vanish. Nothing had been deleted.
 *
 * THE BUG THAT CAUSED IT
 * The old code matched the data document with an anchored regex built from the
 * RAW company name:
 *
 *   companyName: { $regex: new RegExp(`^${companyName.replace(...)}$`, 'i') }
 *
 * Company names are stored untrimmed (the company schema has no `trim: true`,
 * unlike the data schema which does), so the real stored value was
 * "WCR jabalpur " with a trailing space. Mongoose applies the `trim` setter to
 * STRING query filters, which is why ordinary lookups quietly worked — but a
 * RegExp is an object, not a string, so the setter never runs. The pattern
 * became /^WCR jabalpur $/i and could not match the trimmed stored value
 * "WCR jabalpur". updateMany matched 0 documents, the result was never checked,
 * and the endpoint still reported success.
 *
 * Hence the two rules below:
 *   - build the matcher from the TRIMMED name, so stray whitespace on either
 *     side of the join can never cause a miss;
 *   - return what was matched and changed so callers can refuse to report
 *     success for a rename that only half-applied.
 *
 * NOTE: we deliberately do NOT add `trim: true` to the company schemas. Doing
 * that without also rewriting every stored name would make Mongoose trim the
 * QUERY while the stored value stayed untrimmed, breaking every lookup for the
 * 15 companies whose names currently carry trailing whitespace. Normalising the
 * stored names is a separate, deliberate migration.
 */

/** Escape a string so it can sit inside a regular expression literally. */
function escapeForRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A filter that matches a stored name equal to `value` ignoring case and
 * surrounding whitespace.
 *
 * Trimming here is the whole point — see the header. Case-insensitivity is
 * preserved from the original code because stored names genuinely differ in
 * case (e.g. "SABOUR" vs "sabour" in the traction data).
 */
export function nameFilter(value) {
  return { $regex: new RegExp(`^${escapeForRegex(String(value).trim())}$`, "i") };
}

/**
 * Rename a project inside a department's DATA collection.
 *
 * @returns {Promise<{existed: number, renamed: number}>} `existed` is how many
 *   data documents carried the old name; `renamed` how many now carry the new
 *   one. A project whose forms were never saved has no data document at all, so
 *   `existed: 0` is a legitimate outcome — not a failure.
 */
export async function renameProjectInData(DataModel, companyName, oldProjectName, newProjectName) {
  const filter = {
    companyName: nameFilter(companyName),
    projectName: nameFilter(oldProjectName),
  };

  const existed = await DataModel.countDocuments(filter);
  if (existed === 0) return { existed: 0, renamed: 0 };

  const result = await DataModel.updateMany(filter, {
    $set: { projectName: newProjectName },
  });

  return { existed, renamed: result.modifiedCount ?? 0 };
}

/**
 * Rename a company across a department's DATA collection.
 *
 * Same contract as renameProjectInData. This one matters more, not less: a
 * company rename that misses orphans EVERY project under it at once.
 */
export async function renameCompanyInData(DataModel, oldCompanyName, newCompanyName) {
  const filter = { companyName: nameFilter(oldCompanyName) };

  const existed = await DataModel.countDocuments(filter);
  if (existed === 0) return { existed: 0, renamed: 0 };

  const result = await DataModel.updateMany(filter, {
    $set: { companyName: newCompanyName },
  });

  return { existed, renamed: result.modifiedCount ?? 0 };
}
