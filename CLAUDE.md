# CLAUDE.md

Operating guide for AI assistants working on this repo. Kept short on purpose — it loads into
every session. For the deep reference, read these instead when you need them:

| Document | What's in it |
|---|---|
| `PROJECT_CONTEXT.md` | Full architecture, all API routes, the approval workflow, VoltTrack, Stage 0 |
| `docs/SYSTEM_REVIEW.md` | Oct 2026 review — duplication, perf, UI gaps, improvement roadmap |

---

## 1. What this is

**VishwasPower** — transformer servicing management for M/S Vishvas Power Engineering Services (P)
Ltd, Nagpur. Site engineers fill staged inspection forms with photos; ETC admins approve or reject
each stage; a PDF report is generated at the end.

- Live: `https://vishwaspower.in` · Repo: `github.com/abhijeetsp98/VishwasPower`
- VPS: `root@147.93.98.68`, code at `/var/www/vishwaspower/`
- Three departments: **auto**, **traction**, **vconnect** (63 MVA)

---

## 2. ⚠️ This repo deploys to a live system with real customer data

**Read this before any command that writes anything.**

Projects hold months of irreplaceable field data — forms, signatures, site photos. There is no
staging environment; `main` is production.

1. **Never run a destructive or write operation against the production database without an explicit
   go-ahead from the user.** Reads to diagnose are fine. Writes are not, until asked.
2. **`mongodump` before any corrective write.** Example from the Dec 2026 incident:
   `mongodump --db VishwasPower --out /root/backup-$(date +%F-%H%M)`
3. **Scope every corrective write.** Pin `_id` *and* the current value so the update is a no-op if
   anything changed since you inspected it. Never a bare `updateMany` on production.
4. **Verify through the real API, not just the database.** A document that looks right in mongosh can
   still be unreachable — that was the entire Dec 2026 incident.
5. **Test scripts must target a separate database** and self-guard. See
   `backend/scripts/testRenameLink.js` for the pattern: it refuses to run if the connection string
   points at `VishwasPower`.
6. `backend/.env` on the VPS is environment-specific — **always use a fast-forward `git pull`** so it
   isn't clobbered. It legitimately shows as modified there.

---

## 3. Commands

```bash
# Backend — port 8000
cd backend && npm install && npm run dev

# Frontend — port 3000
cd frontend && npm install && npm start

# Rename regression test (isolated DB, safe)
cd backend && node scripts/testRenameLink.js
```

There is **no test runner configured** — `npm test` in `backend/` is a stub that exits 1. Tests are
standalone scripts in `backend/scripts/`, run with `node`. If you add a test, follow that shape and
the live-DB guard.

---

## 4. The basic flows

### Who sees what

Login (`POST /api/auth/login`, JWT) → `App.js` routes by role:

| Role | Lands on |
|---|---|
| `admin` | `MainAdminDashboard` — full access, all departments |
| `etcadmin` | `ETCAdminPanel` — manages companies, projects, approvals |
| `site-engineer` | `ETCAdminPanel` (same panel) |

### The project lifecycle

```
Select department → select company → select project
      ↓
Stage 0 (Unloading Checklist) ── all departments now start here
      ↓
Fill each form in the stage          POST /api/{dept}Data/setTable   (multipart: fields + photos)
      ↓
Submit the stage (last form)         POST /api/{dept}company/updateFormsCompleted
      ↓                              → status "pending-approval", submittedStages[N] = true
ETC admin reviews                    POST /api/{dept}Data/getStageTable
      ↓
  ├── Approve   POST /api/{dept}company/approveCompanyStage
  │             → stageApprovals[N] = true, stage advances to N+1
  │               (or status "completed" if it was the final stage)
  │
  └── Reject    POST /api/{dept}company/rejectStage
                → submittedStages[N] = false, status "rejected" + rejectionReason
                  engineer must fix and resubmit
      ↓
All stages approved → PDF            POST /api/{dept}Data/download-all-forms
```

`{dept}` is `auto` | `traction` | `vconnect`; company routes are `autocompany` | `tractioncompany` |
`vconnectcompany`. Full route table in `PROJECT_CONTEXT.md` §13.4.

### Stage counts differ by department — verify before assuming

| Department | Stages | Final stage |
|---|---|---|
| Auto Transformer | 0–6 | **6** |
| Traction Transformer | 0–7 | **7** |
| V Connect 63 MVA | 0–7 | **7** |

All three start at **Stage 0** (Unloading Checklist) — `ETCAdminPanel.js:1807`. The backend
completion check is `stageNumber !== 6` for auto and `!== 7` for the other two. Getting this wrong
means a project either never completes or completes a stage early.

**Source of truth for progress** is the `stageApprovals` / `submittedStages` maps on the project, not
any status string. The UI derives the displayed stage number from the highest `true` key in each map.

---

## 5. Architecture essentials

### The two-collection join — the thing most likely to bite you

Every department stores a project's name in **two** places:

| Collection | Field | Role |
|---|---|---|
| `{Dept}Company` | `companyProjects[].name` | what the UI lists |
| `{Dept}` (data) | `projectName` | where the forms actually live |

They are joined **only** by the `{companyName, projectName}` string pair — there is no foreign key.
So **any operation that changes a name must change it in both places or the forms become
unreachable**, and the UI will render blank forms, which reads to a customer as "our data was
deleted".

Use `backend/utils/projectNameLink.js` for this — never hand-roll the match. Its header carries the
full incident analysis.

### Code is triplicated across the three departments

`autoCompanyController.js` / `TractionCompanyController.js` / `VConnectCompanyController.js` are
near-identical, as are the three `pdf*TemplateGenerator.js` and the three form components. **A fix in
one almost always needs the same fix in the other two.** Grep all three before declaring done.

### Photos / PDFs

- Uploads land in `uploads/{Dept}/{Company}/{Project}/`, filename `Stage{N}_Form{N}_{PhotoKey}.{ext}`
- Folder names are sanitised (`/`→`-`, spaces→`_`); **renaming a project does not move the folder**,
  and doesn't need to — stored paths are absolute
- PDFs are built by Puppeteer from HTML. Template generators are **synchronous string builders**, so
  anything async (reading a file to base64) happens up-front in `prepare()` — see the two-phase
  design documented in `backend/utils/photoRender.js`

---

## 6. Gotchas that have actually caused outages

**`stage === 0` is falsy.** Stage 0 (Unloading Checklist) is a real stage. Use `stage == null`, never
`!stage`:

```js
if (!stage) { ... }                      // ❌ breaks Stage 0
if (stage == null || stage === '') { ... } // ✅
```

**Mongoose applies schema setters to string filters but NOT to a `RegExp`.** The data schemas have
`trim: true` on `projectName`/`companyName`; the *company* schemas do not. So a plain string lookup
gets trimmed and quietly works, while an anchored regex built from the same untrimmed name
(`/^WCR jabalpur $/i`) can never match the trimmed stored value. This orphaned a customer's 20 forms
in Dec 2026. Always build name matchers from the **trimmed** value.

**Do not add `trim: true` to the company schemas** without first backfilling the stored names. 15
companies currently have trailing whitespace; trimming the query while the stored values stay
untrimmed would break lookups for all of them. That migration is deliberate and separate.

**`getTable` is POST, not GET.** All three departments read form data via `POST` with a JSON body.
There is no GET route — `axios.get` with query params will 404.

**`frontend/src/components/constant.js` is tracked in git** despite appearing in `.gitignore`
(ignore rules don't untrack existing files). If you switch `BACKEND_API_BASE_URL` to localhost for
dev, **you will commit it**. Revert before pushing.

**Check `updateMany` results.** The Dec 2026 bug survived because `modifiedCount` was never
inspected, so a rename that matched zero documents still reported success.

---

## 7. Git

- Remote `origin` → `github.com/abhijeetsp98/VishwasPower`, **single long-lived branch: `main`**.
  There is no develop/staging branch and no PR flow — commits land on `main` and `main` is what
  production runs. Treat every commit as production-bound.
- Commit messages are short imperative one-liners (`Fix rename orphaning a project's saved form
  data`). No prefix convention, no issue refs.
- `frontend/src/components/constant.js` and `backend/.env` are both **tracked** — see §6. Check
  `git status` before committing so a local dev URL or env tweak doesn't ride along.
- `backend/package-lock.json` churns on local `npm install`; don't commit it unless dependencies
  genuinely changed.

## 8. VPS

```bash
ssh root@147.93.98.68          # CloudPanel host, Node v20.20.2, npm 10.8.2
```

| What | Where |
|---|---|
| App code | `/var/www/vishwaspower/` (`backend/`, `frontend/`) |
| Served frontend | `/var/www/vishwaspower/frontend/build/` (Nginx serves directly) |
| Uploads | `/var/www/vishwaspower/backend/uploads/` |
| Backend logs | `/root/.pm2/logs/vishwaspower-backend-{out,error}.log` |
| Nginx configs | `/etc/nginx/sites-enabled/vishwaspower.in` (:80) and `vishwaspower.in.conf` (:443) |
| VoltTrack backend | `/var/www/volttrack-api/testing/` (separate app, port 4000) |

Two PM2 processes: `vishwaspower-backend` (id 0, port 8000) and `volttrack-api` (id 1, port 4000).
MongoDB on `localhost:27017` with two databases — `VishwasPower` (this app) and `volttrack`.

**The backend is on port 8000, not 5000.** Curling 5000 returns nothing and looks like an outage.

```bash
pm2 list                                   # status + uptime
pm2 restart vishwaspower-backend
pm2 logs vishwaspower-backend --lines 50
tail -50 /root/.pm2/logs/vishwaspower-backend-error.log
```

When reading logs to diagnose, **check the file's mtime before concluding anything** — stale errors
from before a fix look identical to new ones.

## 9. Deploying

```bash
# local
git add . && git commit -m "..." && git push origin main

# VPS
ssh root@147.93.98.68
cd /var/www/vishwaspower && git pull origin main   # fast-forward only — protects .env

# backend changed:
pm2 restart vishwaspower-backend

# frontend changed:
cd frontend && npm run build
```

Three things worth knowing:

- **`git pull` alone does not deploy backend changes.** Node holds the old code in memory until
  restart. This is useful — it gives you a window to run tests against the new files before going
  live. Confirm the restart took by checking the process start time is *after* the file mtimes.
- **Backend-only changes need no frontend rebuild.** Check with
  `git diff --stat <range> -- frontend/` before spending 3 minutes on a build.
- **A frontend rebuild is the risky one** — it replaces what users are served. Backend restarts are
  a ~2 second blip.

Verify after deploying: `pm2 list`, then `curl -s -o /dev/null -w "%{http_code}" https://vishwaspower.in`.

---

## 10. Known open items

Flagged and understood, not yet fixed — don't rediscover these as new:

| Item | Where | Note |
|---|---|---|
| Test-department renames orphan data | `test*CompanyController.js` | No data update attempted at all |
| `deleteProjectByName` has the same regex flaw | all 3 company controllers | Fails safe — leaves orphans rather than wrong deletes |
| Blank forms shown on fetch error | `ETCAdminPanel.js` → `getDefaultEmptyFormData()` | Makes a recoverable 404 look identical to deleted data |
| 15 company names carry trailing whitespace | DB | Needs a deliberate backfill, see §6 |
| `backend/.env` is tracked in git | repo root | Contains `MONGO_URL` + `JWT_SECRET`. Rotate the secret, then `git rm --cached` |
| No `{companyName, projectName}` compound index | all data collections | Every form read is a collection scan |
| ~3,100 lines of dead code | see `docs/SYSTEM_REVIEW.md` | Awaiting go-ahead |
| `BSL \| Test` (traction) has no data document | DB | Likely a scratch project — confirm with its creator before touching |

---

## 11. Working style the user expects

- **Analysis before changes.** When asked to review something, deliver the findings and wait — don't
  start editing.
- **Evidence, not assertion.** Show the command output that proves a claim. Falsify your own first
  hypothesis before reporting it: the Dec 2026 audit initially flagged 36 broken projects; the real
  number was 2, and shipping the first answer would have sent the team chasing 34 non-bugs.
- **Say plainly what was and wasn't done**, including anything skipped and why.
