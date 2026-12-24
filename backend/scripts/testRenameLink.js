/**
 * testRenameLink.js — proves a rename keeps the project list and the project
 * data pointing at each other.
 *
 * This reproduces the WCR jabalpur / V/M1087 Churhat incident of 2026-12-21,
 * where renaming a project updated the list but not the data, making 20 saved
 * forms unreachable. See utils/projectNameLink.js for the full analysis.
 *
 * SAFETY: this connects to a SEPARATE database (default
 * VishwasPowerRenameTest) and drops it when finished. It must never be pointed
 * at the live VishwasPower database. The guard below refuses to run if it is.
 *
 *   node scripts/testRenameLink.js
 */

import mongoose from "mongoose";
import AutoTransformerCompany from "../model/AutoTransformerCompany.js";
import AutoTransformer from "../model/AutoTransformer.js";
import { editProjectName, editCompanyName } from "../controller/autoCompanyController.js";

const DB = process.env.TEST_DB_URL || "mongodb://127.0.0.1:27017/VishwasPowerRenameTest";

if (/\/VishwasPower(\?|$)/.test(DB)) {
  console.error("REFUSING TO RUN: this script must not target the live database.");
  process.exit(1);
}

let passed = 0;
let failed = 0;

function check(label, actual, expected) {
  const ok = actual === expected;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}  (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
  ok ? passed++ : failed++;
}

/** Minimal Express res stand-in that records what the controller replied. */
function mockRes() {
  return {
    statusCode: 0,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

/**
 * Seed the exact shape that caused the incident: the company document's name
 * carries a TRAILING SPACE, while the data document's name was silently trimmed
 * by the data schema's `trim: true`. The old code built an anchored regex from
 * the untrimmed name, so /^Acme Power $/ could never match "Acme Power".
 */
async function seed(companyName, projectName) {
  await AutoTransformerCompany.deleteMany({});
  await AutoTransformer.deleteMany({});

  await AutoTransformerCompany.create({
    companyName,                       // untrimmed, as the UI stores it
    companyDescription: "incident regression fixture",
    companyProjects: [{
      id: 1, name: projectName, companyName,
      stage: 4, formsCompleted: 20, totalForms: 20, status: "in-progress",
    }],
  });

  // Written through Mongoose so `trim: true` applies, exactly as production did.
  await AutoTransformer.create({
    companyName,
    projectName,
    autoTransformerData: { stage1: { form1: { status: "SENTINEL-DATA" } } },
  });
}

/** Can the app still find the forms using the name the list shows? */
async function readableAs(companyName, projectName) {
  const doc = await AutoTransformer.findOne({ projectName, companyName }).lean();
  return doc?.autoTransformerData?.stage1?.form1?.status ?? null;
}

async function main() {
  await mongoose.connect(DB);
  console.log(`Connected to isolated test DB: ${DB}\n`);

  // ── 1. Project rename, with the trailing-space company name that broke it ──
  console.log("1. Rename project (company name has a trailing space)");
  await seed("Acme Power ", "Churhat V/M1087");
  check("readable before rename", await readableAs("Acme Power ", "Churhat V/M1087"), "SENTINEL-DATA");

  let res = mockRes();
  await editProjectName({
    body: {
      companyName: "Acme Power ",
      oldProjectName: "Churhat V/M1087",
      newProjectName: "V/M1087 Churhat",
      userName: "regression-test",
    },
  }, res);

  check("responded 200", res.statusCode, 200);
  check("data document renamed", (await AutoTransformer.findOne({}).lean())?.projectName, "V/M1087 Churhat");
  check("READABLE UNDER NEW NAME", await readableAs("Acme Power ", "V/M1087 Churhat"), "SENTINEL-DATA");
  const co = await AutoTransformerCompany.findOne({}).lean();
  check("list shows new name", co.companyProjects[0].name, "V/M1087 Churhat");

  // ── 2. Company rename — orphans every project under it if it misses ──
  console.log("\n2. Rename company (trailing space again)");
  await seed("Acme Power ", "Churhat V/M1087");
  res = mockRes();
  await editCompanyName({
    body: { oldCompanyName: "Acme Power ", newCompanyName: "Acme Power Ltd" },
  }, res);

  check("responded 200", res.statusCode, 200);
  check("data document renamed", (await AutoTransformer.findOne({}).lean())?.companyName, "Acme Power Ltd");
  check("READABLE UNDER NEW NAME", await readableAs("Acme Power Ltd", "Churhat V/M1087"), "SENTINEL-DATA");

  // ── 3. A project with no saved forms must still rename cleanly ──
  console.log("\n3. Rename a project that has no data document");
  await AutoTransformerCompany.deleteMany({});
  await AutoTransformer.deleteMany({});
  await AutoTransformerCompany.create({
    companyName: "Empty Co",
    companyDescription: "no forms ever saved",
    companyProjects: [{
      id: 1, name: "Test", companyName: "Empty Co",
      stage: 1, formsCompleted: 0, totalForms: 20, status: "in-progress",
    }],
  });
  res = mockRes();
  await editProjectName({
    body: { companyName: "Empty Co", oldProjectName: "Test", newProjectName: "Test Renamed" },
  }, res);
  check("responded 200 (not an error)", res.statusCode, 200);
  check("list renamed", (await AutoTransformerCompany.findOne({}).lean()).companyProjects[0].name, "Test Renamed");

  // ── 4. A rename that cannot find the project must not half-apply ──
  console.log("\n4. Rename a project that does not exist");
  res = mockRes();
  await editProjectName({
    body: { companyName: "Empty Co", oldProjectName: "Nope", newProjectName: "Whatever" },
  }, res);
  check("responded 404", res.statusCode, 404);

  console.log(`\n${passed} passed, ${failed} failed`);

  await mongoose.connection.dropDatabase();
  console.log("Test database dropped.");
  await mongoose.disconnect();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (err) => {
  console.error("Test run error:", err);
  try {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  } catch { /* ignore */ }
  process.exit(1);
});
