# Puzzles Assessment App | Local bug audit

**16 December 2026 · commit f390d10 · D:\Puzz_Dev\Assessment-App**

**22 confirmed defects, 3 potential defects.** The strongest result is a reproduced 150/100 manual score. Fix scoring and snapshot consistency before relying on new assessment results. Reconcile unstarted assignment cleanup before roster changes. No stored data was examined, so these results establish behavior, not the number of affected students.

This is a partial functional audit. Security vulnerability discovery, penetration testing and a security rating are excluded. Authentication and authorization remain unscored. No application source, existing files, dependencies, environment, configuration or records were changed. Only this new report was created.

## Scope and coverage

| Measure | Result |
|---|---|
| Application-owned inventory | 108 files including the local environment file, lockfile, docs and three repository skill notes. Excluded .git, node_modules and dist. |
| Inspected | 108 received an automated read or format check, 0 entirely unread. All 89 TS, TSX, MTS, MJS and CSS inputs passed esbuild transformation. Three PNGs received header and size checks only. The other 16 files received text, configuration or JSON checks. |
| Depth | Manual review was targeted to workflows and relevant branches. No complete line-by-line review or manual file coverage percentage is claimed. Asset contents, prose and every component state were not manually verified. |
| Routes | 66 method/path registrations including aliases and health routes. Excludes two alternative SPA fallbacks. 2/66 (3.0%) exercised over loopback in isolation, 0 through the complete server. |
| Database | 11 schema definitions inspected statically, 0 live collections or indexes checked. No connections attempted. |
| Repository tests | 128 literal test declarations across 17 files. 44 run and passed, 0 failed, 84 left out of the restricted run. Declaration coverage 34.4%. No line or branch coverage measured. |
| Additional probes | 15 distinct checks, 5 expected outcomes and 10 discrepancies. Repeated probe executions counted once. |
| Total | 59 distinct runtime checks, 49 passed, 10 failed expectations. 84 repository cases blocked or held out of this run, including suites with test bootstrap, simulated writes and environment changes. No estimate of the number of unimplemented cases. |
| Static checks | Node 26.14.0. Project lint command equivalent tsc --noEmit exited 0. Installed direct dependency versions matched the lockfile. Browser and server esbuild bundles passed with external packages and write disabled. No full Vite build because the configured build writes dist. |

The environment was parsed in memory with process values taking precedence. The URI targets Atlas and the test database selector is present. Normal startup also considers that selector (backend/database.ts L57–89, 107–161, 328–347). The isolated runtime rejects local MongoDB at L20–33. This identifies the configured destination without establishing connectivity. The standard runner sets test environment values and loads backend/testRuntime.ts. No server, provisioning, standard runner, external services or live data workflows were started.

**Executed tests.** In-memory bundles ran schedule (12), API responses (10), question pagination (3), template retry (4), health (5), model schema (1) and error handling (9). The isolated harness omitted the shared test bootstrap where imported and replaced the health database import with a throwing stub. Tests supplied their own simulated connection states. GET /health and GET /api/health were the only HTTP paths exercised. These tests demonstrate handler behavior independently of actual database readiness.

**Probe ledger.** Five passing controls covered selected order on creation, unordered multiple choice, metadata-based ranking, integer random count and rejection of an impossible schedule by the availability helper. Ten discrepancies correspond to B01, B03, B06, B09, B13, B14, B18, B20, B21 and B25. B25 is conditional on stored format. Probes used pure functions, extracted source branches with synthetic inputs, local date formatting and a disconnected query cast. These did not execute mutation handlers. A failed probe is not a failed repository test.

## Workflow map

React mounts dashboards from src/App.tsx. Express mounts backend/routes/index.ts through backend/routes.ts under /api, plus the health router separately. Route counts are auth 8, schools and students 11, questions and media 14, templates 3, publishing 9, student tests 7, history 6, reports 5 and health 3.

- User and School supply student IDs, school, class and section. AuthSession and FirstAdminSetupState support sign-in lifecycle and initial setup. See database/models.ts L32–177.
- QuestionGroup and Question feed AssessmentTemplate and two publication modes. A template stores selections and targets. PublishedTest stores schedule and snapshots. StudentTestAssignment stores an individual plan, timer and responses. See database/models.ts L177–285, 333–503, 703–750.
- PublishHistory and PublishHistoryStudents track aggregate and individual progress (database/models.ts L547–663). The unique assignment pair and child status pair support one row per publication and student. Schema declarations do not establish that deployed indexes exist.
- StudentPortal starts, answers and submits through studentAssessments.ts. Answer writes use the active question and timer version. Finalization updates history in a transaction. Reports combine assignments with publication data, while manual awards have their own recalculation.

## Consolidated findings

Paths are relative to the project root above. Line numbers refer to the audited checkout. P1 means resolve before relying on affected assessments, P2 means schedule next, P3 covers lower-impact corrections. Potential findings are listed last and are excluded from deductions.

| Bug ID | Bug Name | Severity | File | Line | Verification Status | Impact | Fix Priority |
|---|---|---|---|---|---|---|---|
| B01 | Manual scoring can exceed 100 | HIGH | backend/routes/reports.ts | 461–513 | CONFIRMED | Results can be inflated | P1 |
| B02 | Question edits rewrite active and closed incomplete attempts | HIGH | backend/routes/questions.ts | 926–978 | CONFIRMED | Students can be graded against changed questions | P1 |
| B03 | Duplicate selected IDs can block completion | HIGH | backend/routes/publishing.ts | 844–871 | CONFIRMED | An affected attempt cannot finish normally | P1 |
| B04 | Removing stale assignments breaks history | HIGH | backend/routes/studentAssessments.ts | 387–393,446–447,494–506 | CONFIRMED | One roster change can block the whole publication detail | P1 |
| B05 | Republishing loses ranking type for existing students | HIGH | backend/routes/publishing.ts | 1620–1678 | CONFIRMED | Valid ranking submissions can fail | P1 |
| B06 | Partial edits erase multiple-choice keys | HIGH | backend/routes/questions.ts | 880–894 | CONFIRMED | A formerly graded question can stop counting | P1 |
| B07 | Missing selected questions silently shorten tests | HIGH | backend/routes/publishing.ts | 724–741,788–792,848–850 | CONFIRMED | Recipients can get a shorter or unusable test | P1 |
| B08 | Matching answers carry into the next puzzle | HIGH | src/components/FlameMiniGameCanvas.tsx | 75–80,308–310 | CONFIRMED | A student can submit another question’s pairs | P1 |
| B09 | Ungraded responses reduce adaptive accuracy | HIGH | backend/services/randomEngine.ts | 53–75 | CONFIRMED | Students can stay on the wrong difficulty tier | P1 |
| B10 | Impossible calendar dates can be published | HIGH | backend/routes/publishing.ts | 716–722,978–983 | CONFIRMED | Students cannot start an invalid schedule | P1 |
| B11 | Failed final submission leaves the countdown frozen | HIGH | src/components/StudentPortal.tsx | 459–508 | CONFIRMED | Students can lose last-item credit while seeing time left | P1 |
| B14 | Matching grades depend on click order | HIGH | backend/routes/questions.ts | 199–206 | CONFIRMED | Correct matches can be marked wrong | P1 |
| B12 | Exit dismisses the attempt after an HTTP failure | MEDIUM | src/components/StudentPortal.tsx | 271–287 | CONFIRMED | Students can believe an active attempt has ended | P2 |
| B13 | Unshuffled edits lose selected order | MEDIUM | backend/routes/publishing.ts | 1409–1412,1522–1529 | CONFIRMED | Students can receive the wrong sequence | P2 |
| B15 | Failed test listing looks like an empty schedule | MEDIUM | src/components/StudentPortal.tsx | 105–115 | CONFIRMED | Students may miss an available assessment | P2 |
| B16 | School changes retain an out-of-range page | MEDIUM | src/components/SchoolsSection.tsx | 162–171,700 | CONFIRMED | A populated roster appears empty | P2 |
| B17 | Open and unstarted tests are labeled Incomplete | MEDIUM | src/components/StudentReportDetailView.tsx | 425–430 | CONFIRMED | Staff can mistake a pending test for an abandoned attempt | P2 |
| B18 | Template name fallback throws a cast error | MEDIUM | backend/routes/assessmentTemplates.ts | 111–129 | CONFIRMED | A name lookup fails instead of deleting or returning 404 | P2 |
| B19 | Templates accept unusable selections and counts | MEDIUM | backend/routes/assessmentTemplates.ts | 62–93 | CONFIRMED | A saved template may be unusable when loaded | P2 |
| B20 | Fractional random counts disagree with plans | MEDIUM | backend/routes/publishing.ts | 734–740,864–868 | CONFIRMED | API-created tests can have inconsistent counts | P2 |
| B21 | Completion date and time use different zones | LOW | backend/routes/studentAssessments.ts | 213–214,1362–1363 | CONFIRMED | History metadata can indicate the preceding day | P3 |
| B22 | Roster errors are displayed as empty lists | LOW | src/components/SchoolsSection.tsx | 148–158 | CONFIRMED | Staff cannot distinguish failure from an empty school | P3 |
| B23 | Pause state can diverge after a partial failure | HIGH | backend/routes/publishHistory.ts | 529–536,562–569 | POTENTIAL | Staff and students may see opposite states | Verify |
| B24 | Older responses may replace the current roster | MEDIUM | src/components/SchoolsSection.tsx | 140–171 | POTENTIAL | A previous roster could appear under a new heading | Verify |
| B25 | Ranking key formats disagree | MEDIUM | backend/services/questionScoring.ts | 19–31 | POTENTIAL | Some legacy rankings could receive zero credit | Verify |

## Risky files report

Counts refer to primary locations only. Supporting files can contribute to more than one bug.

| File Path | File Purpose | Confirmed Bugs | Potential Bugs | Risk Level | Reason |
|---|---|---|---|---|---|
| backend/routes/publishing.ts | Publication plans | 6 | 0 | High | Creates and updates inconsistent plans across students |
| backend/routes/questions.ts | Question editing and marking | 3 | 0 | High | Edits reach active attempts and keys can be cleared |
| backend/routes/studentAssessments.ts | Attempt lifecycle | 2 | 0 | High | Cleanup bypasses history reconciliation |
| backend/routes/reports.ts | Reports and grading | 1 | 0 | High | Out-of-range grades persist in two places |
| src/components/StudentPortal.tsx | Student attempt UI | 3 | 0 | High | Failure handling affects deadlines and exit |
| src/components/FlameMiniGameCanvas.tsx | Interactive answers | 1 | 0 | High | Prior pair state can change the next answer |
| backend/services/randomEngine.ts | Adaptive selection | 1 | 0 | High | Accuracy changes later assignment difficulty |
| backend/routes/publishHistory.ts | Publication status | 0 | 1 | High | Partial save needs fault testing |
| src/components/SchoolsSection.tsx | Roster UI | 2 | 1 | Medium | Page and response state can be stale |
| backend/routes/assessmentTemplates.ts | Template persistence | 2 | 0 | Medium | Invalid presets and name lookup |
| src/components/StudentReportDetailView.tsx | Student timeline | 1 | 0 | Medium | Distinct lifecycle states collapse |
| backend/services/questionScoring.ts | Scoring eligibility | 0 | 1 | Medium | Legacy key semantics need verification |

## Evidence and proposed corrections

Each entry identifies its primary module and related code. Examples describe reproduction conditions for an isolated fixture. No write-based scenarios were executed. Security impact is unassessed for every entry. Complexity estimates are S for a localized change, M for coordinated changes or tests and L for changes across the data lifecycle.

### B01 · Manual scoring can exceed 100

**HIGH · CONFIRMED · Reports · Isolated calculation**
`backend/routes/reports.ts` L461–513 · PUT score

**Reproduction.** Give a correctly answered 10-point question and a question without a maximum an assessor award of 5 on the latter.

**Behavior and cause.** The maximum check treats absent or zero points as unlimited. The loop adds 5 to earned points but adds nothing to possible points. The extracted calculation returned 150 instead of at most 100.

**Impact.** Results can be inflated. Assignment and student history both receive the inflated score.

**Expected behavior and fix approach.** Require a positive maximum before awarding credit and derive both sums from the same eligible questions.

**Complexity and regression risk.** M · Recheck ungraded responses and existing overrides.

**Related evidence.** backend/routes/reports.ts L30–45,515–520 · database/models.ts L244–245 · src/components/QuestionBankSection.tsx L1187–1194

### B02 · Question edits rewrite active and closed incomplete attempts

**HIGH · CONFIRMED · Question bank · Source**
`backend/routes/questions.ts` L926–978 · PUT /questions/:id

**Reproduction.** Answer a 10-point item, exit incomplete, then change its key and value to 2. Also trace a timed item changed during an attempt.

**Behavior and cause.** The query excludes only COMPLETED. It replaces points, key and timing without recomputing saved credit, totals or the deadline. An incomplete answer can retain 10 earned against 2 possible.

**Impact.** Students can be graded against changed questions. Historical question data is overwritten and can contradict stored totals.

**Expected behavior and fix approach.** Freeze snapshots from start onward. Version unstarted updates and explicitly separate any regrading.

**Complexity and regression risk.** L · Preserve intended pre-start updates and active timers.

**Related evidence.** backend/routes/studentAssessments.ts L168–199,256–261,1231–1270 · backend/routes/questions.ts L1215–1218

### B03 · Duplicate selected IDs can block completion

**HIGH · CONFIRMED · Publishing · Isolated selection and source**
`backend/routes/publishing.ts` L844–871 · createPublishingRouter POST /publish

**Reproduction.** Model a selection [X,X] with one live X. Advance from the first X and submit the normal portal payload.

**Behavior and cause.** Selection returned [X,X]. The timer and answer lookup use the first occurrence, and final validation rejects repeated IDs. The UI maps every question into the submission.

**Impact.** An affected attempt cannot finish normally. Duplicate logs can be persisted under one assignment. No affected records were observed.

**Expected behavior and fix approach.** Reject repeated canonical IDs before publication and verify each plan contains unique IDs.

**Complexity and regression risk.** M · Preserve explicit order and valid shuffles.

**Related evidence.** backend/routes/studentAssessments.ts L902–905,1076–1080,1146–1147 · src/components/StudentPortal.tsx L471–478 · backend/routes/publishing.ts L884–905

### B04 · Removing stale assignments breaks history

**HIGH · CONFIRMED · Data integrity · Source**
`backend/routes/studentAssessments.ts` L387–393,446–447,494–506 · GET student tests and POST start

**Reproduction.** Move an unstarted student outside a class-specific target. Load their tests or start the old assignment, then open history.

**Behavior and cause.** Both branches delete only the assignment. History checks every child status against assignment IDs and returns 409 for an orphan. The profile edit updates class and section.

**Impact.** One roster change can block the whole publication detail. A child row survives and recipient counts are not decremented.

**Expected behavior and fix approach.** Reconcile assignment, status and counts in one transaction with a NOT_STARTED predicate. Keep list reads free of cleanup.

**Complexity and regression risk.** L · Protect concurrent starts and audit existing mismatches before repair.

**Related evidence.** backend/routes/schoolsStudents.ts L54–68,714–735 · backend/services/publishTargeting.ts L101–117 · backend/routes/publishHistory.ts L133–149

### B05 · Republishing loses ranking type for existing students

**HIGH · CONFIRMED · Publishing · Source**
`backend/routes/publishing.ts` L1620–1678 · handleUpdatePublishedAssessment

**Reproduction.** Keep an existing unstarted recipient, add another and republish a ranking item. Submit an ordered array from the original student.

**Behavior and cause.** Both existing-recipient builders drop questionType and both ranking flags. Start can reconstruct ranking from the live bank, but submit validates the stored log as single selection and rejects an array. New logs include the flags.

**Impact.** Valid ranking submissions can fail. Stored formats diverge across the same cohort.

**Expected behavior and fix approach.** Use a single snapshot builder and validate round trips through start, resume and submit.

**Complexity and regression risk.** M · Cover both modes and previously stored incomplete metadata.

**Related evidence.** backend/routes/publishing.ts L888–891,1564–1566 · backend/routes/studentAssessments.ts L713–731,1161–1164,1186–1191 · src/components/FlameMiniGameCanvas.tsx L117–128

### B06 · Partial edits erase multiple-choice keys

**HIGH · CONFIRMED · Question bank · Isolated branch**
`backend/routes/questions.ts` L880–894 · PUT /questions/:id

**Reproduction.** Update only the text of a multiple-selection item keyed [x,y]. Omit both answer fields.

**Behavior and cause.** The multiple branch starts with an empty list and always assigns it. The probe returned [] and the scalar key becomes null. The single branch distinguishes omission.

**Impact.** A formerly graded question can stop counting. The question and synchronized copies lose the key. The standard form usually sends a key.

**Expected behavior and fix approach.** Distinguish omitted fields from explicit clearing. Validate key compatibility on type changes.

**Complexity and regression risk.** M · Retest explicit clears and type changes.

**Related evidence.** backend/routes/questions.ts L895–907,922–964 · backend/services/questionScoring.ts L33–39 · src/components/QuestionBankSection.tsx L862–869

### B07 · Missing selected questions silently shorten tests

**HIGH · CONFIRMED · Publishing · Source**
`backend/routes/publishing.ts` L724–741,788–792,848–850 · POST /publish and handleUpdatePublishedAssessment

**Reproduction.** Choose two valid IDs, remove one question before publishing, then compare the plan with the recorded count. Repeat with both missing.

**Behavior and cause.** Selected mode checks only request length. Missing lookups are filtered out while history counts requested IDs. A completely empty assignment cannot start.

**Impact.** Recipients can get a shorter or unusable test. Counts and stored questions diverge.

**Expected behavior and fix approach.** Resolve the full unique selection inside the publication operation and reject missing IDs before writing.

**Complexity and regression risk.** M · Keep the separate policy for deletions after publish.

**Related evidence.** backend/routes/publishing.ts L1045–1046,1333–1336,1409–1412,1757 · backend/routes/studentAssessments.ts L669–678 · database/models.ts L463–467

### B08 · Matching answers carry into the next puzzle

**HIGH · CONFIRMED · Student experience · Source**
`src/components/FlameMiniGameCanvas.tsx` L75–80,308–310 · FlameMiniGameCanvas

**Reproduction.** Answer a pair in a matching puzzle, advance directly to another matching puzzle and select a new pair.

**Behavior and cause.** The unkeyed canvas retains matchState and selectedLeft across questions. The next selection spreads the old map into the new answer.

**Impact.** A student can submit another question’s pairs. Extra keys can persist in the answer and change its grade.

**Expected behavior and fix approach.** Reset per-question interaction state by stable question identity and restore only the new saved value.

**Complexity and regression risk.** M · Test resume, drag state and repeated question text.

**Related evidence.** src/components/StudentPortal.tsx L395–424,647–665 · backend/routes/studentAssessments.ts L1213–1217 · backend/routes/questions.ts L206

### B09 · Ungraded responses reduce adaptive accuracy

**HIGH · CONFIRMED · Randomization · Isolated function**
`backend/services/randomEngine.ts` L53–75 · computeStudentInsights

**Reproduction.** Use one correctly keyed Easy item and one unkeyed Easy response in a completed attempt.

**Behavior and cause.** Every attempted item increments the denominator. Accuracy was 0.5 instead of 1, below the 0.7 progression threshold. Final grading explicitly skips unkeyed items.

**Impact.** Students can stay on the wrong difficulty tier. Subsequent plans reflect the distorted accuracy.

**Expected behavior and fix approach.** Separate exposure from grading eligibility and include eligibility in the republish projection.

**Complexity and regression risk.** M · Preserve repetition tracking and explicitly handle manual marks.

**Related evidence.** backend/services/randomEngine.ts L107–133 · backend/routes/studentAssessments.ts L1301–1318 · backend/routes/publishing.ts L832–838,1531–1545

### B10 · Impossible calendar dates can be published

**HIGH · CONFIRMED · Publishing · Source and date helper**
`backend/routes/publishing.ts` L716–722,978–983 · POST /publish and handleUpdatePublishedAssessment

**Reproduction.** Compare 2026-02-30 at 10 AM to March 2 of that year. Evaluate the resulting schedule.

**Behavior and cause.** The strings sort in order. The converter returned null for the start and schedule.valid was false. The schema accepts date strings and nullable instants.

**Impact.** Students cannot start an invalid schedule. Invalid schedules can be committed with assignments.

**Expected behavior and fix approach.** Validate concrete dates and normalized times before writes and compare instants.

**Complexity and regression risk.** M · Preserve Today, Open and grace handling.

**Related evidence.** backend/routes/publishing.ts L1325–1331,1449–1454 · shared/date-time/schedule.ts L22–40,88–92 · database/models.ts L366–371 · backend/routes/studentAssessments.ts L396–420

### B11 · Failed final submission leaves the countdown frozen

**HIGH · CONFIRMED · Student experience · Source**
`src/components/StudentPortal.tsx` L459–508 · submitFullTest

**Reproduction.** Submit the last timed item early and have the request fail before reaching the server. Stay on that item.

**Behavior and cause.** Submit clears the interval. Failure resets only error and submitting state. The timer effect depends on the unchanged test and index. A later retry after the real deadline scores a null final answer.

**Impact.** Students can lose last-item credit while seeing time left. The recorded final answer may be null on retry.

**Expected behavior and fix approach.** Resynchronize with server state after ambiguous failure and resume the countdown when still active.

**Complexity and regression risk.** M · Avoid duplicate finalization after lost responses.

**Related evidence.** src/components/StudentPortal.tsx L149–193 · backend/routes/studentAssessments.ts L1099–1102,1236–1242

### B14 · Matching grades depend on click order

**HIGH · CONFIRMED · Question scoring · Isolated function**
`backend/routes/questions.ts` L199–206 · evaluateQuestionCorrectness

**Reproduction.** Compare a key mapping a to x and b to y with the same two pairs inserted in reverse order.

**Behavior and cause.** Structured answers fall through to JSON string comparison. Equivalent mappings with different insertion order compare unequal.

**Impact.** Correct matches can be marked wrong. Incorrect credit can persist for object keys.

**Expected behavior and fix approach.** Compare normalized key sets and corresponding values for matching items only.

**Complexity and regression risk.** S · Keep ranking arrays order-sensitive.

**Related evidence.** src/components/FlameMiniGameCanvas.tsx L308–310 · backend/routes/studentAssessments.ts L1213–1217 · database/models.ts L247

### B12 · Exit dismisses the attempt after an HTTP failure

**MEDIUM · CONFIRMED · Student experience · Source**
`src/components/StudentPortal.tsx` L271–287 · executeAbandonTest

**Reproduction.** Confirm exit and return a 503 response from the exit request.

**Behavior and cause.** fetch resolves on HTTP errors. The portal clears the active test and reloads regardless of the response, despite promising a terminal exit.

**Impact.** Students can believe an active attempt has ended. A rejected exit can leave IN_PROGRESS unchanged.

**Expected behavior and fix approach.** Check status, reconcile conflicts and keep a retry path until the state is known.

**Complexity and regression risk.** S · Handle already-finalized attempts.

**Related evidence.** src/components/StudentPortal.tsx L294–310,917–919 · backend/routes/studentAssessments.ts L760–781

### B13 · Unshuffled edits lose selected order

**MEDIUM · CONFIRMED · Publishing · Source**
`backend/routes/publishing.ts` L1409–1412,1522–1529 · handleUpdatePublishedAssessment

**Reproduction.** Select Y then X, disable shuffle and edit the publication with a query result ordered X then Y.

**Behavior and cause.** Creation maps request IDs in order. Update filters the query result and copies it directly. A filter cannot restore user order.

**Impact.** Students can receive the wrong sequence. The log sequence can disagree with saved questionIds.

**Expected behavior and fix approach.** Map ordered IDs through the same lookup on create and update.

**Complexity and regression risk.** S · Keep random plans separate.

**Related evidence.** backend/routes/publishing.ts L843–859,1455,1620–1624

### B15 · Failed test listing looks like an empty schedule

**MEDIUM · CONFIRMED · Student experience · Source**
`src/components/StudentPortal.tsx` L105–115 · loadStudentTests

**Reproduction.** Return a 503 JSON error when loading the test list.

**Behavior and cause.** The code treats every non-array as [] and logs transport errors only. The empty panel says no assessments are scheduled.

**Impact.** Students may miss an available assessment. No direct mutation from the rendering error.

**Expected behavior and fix approach.** Distinguish pending, failed and successful empty responses and offer retry.

**Complexity and regression risk.** S · Preserve previously loaded cards on transient errors.

**Related evidence.** src/components/StudentPortal.tsx L730,895–903 · backend/routes/studentAssessments.ts L334–345

### B16 · School changes retain an out-of-range page

**MEDIUM · CONFIRMED · Administration · Source**
`src/components/SchoolsSection.tsx` L162–171,700 · SchoolsSection

**Reproduction.** Go to page 3 of a large school then select a school with 10 students.

**Behavior and cause.** Changing school clears class and section but keeps page 3. The server skips 100 rows. Search and filter handlers already reset page.

**Impact.** A populated roster appears empty. No data change.

**Expected behavior and fix approach.** Reset pagination with the school selection and clamp after deletions.

**Complexity and regression risk.** S · Avoid firing both old and new page requests.

**Related evidence.** src/components/SchoolsSection.tsx L140–154,985–995,1126–1134 · backend/routes/schoolsStudents.ts L581–584

### B17 · Open and unstarted tests are labeled Incomplete

**MEDIUM · CONFIRMED · Reports · Source**
`src/components/StudentReportDetailView.tsx` L425–430 · StudentReportDetailView

**Reproduction.** View a student timeline containing NOT_STARTED and IN_PROGRESS.

**Behavior and cause.** The API returns all statuses. The badge renders Completed for one state and Incomplete for every other state.

**Impact.** Staff can mistake a pending test for an abandoned attempt. Stored statuses remain intact.

**Expected behavior and fix approach.** Render distinct labels for pending, active and terminal states.

**Complexity and regression risk.** S · Include legacy locked attempts.

**Related evidence.** backend/routes/reports.ts L202–214,279–280 · src/components/StudentReportDetailView.tsx L396–397,435

### B18 · Template name fallback throws a cast error

**MEDIUM · CONFIRMED · Templates · Offline query cast**
`backend/routes/assessmentTemplates.ts` L111–129 · DELETE /templates/:id

**Reproduction.** Evaluate the fallback filter for the template name Geometry without executing a deletion.

**Behavior and cause.** The fallback still includes a non-ObjectId value in the _id branch. The installed Mongoose cast returned CastError on _id before the name can match.

**Impact.** A name lookup fails instead of deleting or returning 404. No deletion occurs in this case.

**Expected behavior and fix approach.** Construct only valid predicates or explicitly support IDs alone.

**Complexity and regression risk.** S · Resolve names that resemble IDs.

**Related evidence.** database/models.ts L703–710 · backend/routes/assessmentTemplates.test.ts L109–129

### B19 · Templates accept unusable selections and counts

**MEDIUM · CONFIRMED · Templates · Source**
`backend/routes/assessmentTemplates.ts` L62–93 · POST /templates

**Reproduction.** Pass a nonempty string instead of an ID array or a negative random count with a difficulty.

**Behavior and cause.** Length passes selection validation but normalization saves [] for non-arrays. Number conversion preserves negative values. No reference lookup occurs.

**Impact.** A saved template may be unusable when loaded. Invalid presets can persist.

**Expected behavior and fix approach.** Validate normalized arrays, references and positive integer counts before creation.

**Complexity and regression risk.** S · Allow intentional difficulty-only templates.

**Related evidence.** database/models.ts L707–710 · src/components/PublishAssessmentSection.tsx L2614–2628 · backend/routes/publishing.ts L724–740

### B20 · Fractional random counts disagree with plans

**MEDIUM · CONFIRMED · Randomization · Source**
`backend/routes/publishing.ts` L734–740,864–868 · createPublishingRouter

**Reproduction.** Use 1.5 as the count with three eligible Easy questions.

**Behavior and cause.** The range test accepts 1.5. Slice truncates it to one but the history number remains 1.5. The UI normally parses integers.

**Impact.** API-created tests can have inconsistent counts. Fractional counts survive in metadata.

**Expected behavior and fix approach.** Require a positive safe integer in both paths.

**Complexity and regression risk.** S · Retain handling for numeric strings where supported.

**Related evidence.** backend/services/randomEngine.ts L139–153 · backend/routes/publishing.ts L1045,1343–1348 · src/components/PublishAssessmentSection.tsx L3605–3612

### B21 · Completion date and time use different zones

**LOW · CONFIRMED · Reports · Isolated date expression**
`backend/routes/studentAssessments.ts` L213–214,1362–1363 · markAssignmentIncomplete and POST submit

**Reproduction.** Format 16 December 2026 at 00:15 IST on this host.

**Behavior and cause.** UTC date extraction produced December 15 while local time printed 12:15 AM. Both values should describe one instant in the same zone.

**Impact.** History metadata can indicate the preceding day. The split status fields are inconsistent. The assignment instant remains available.

**Expected behavior and fix approach.** Derive both from a single instant in the intended zone.

**Complexity and regression risk.** S · Verify midnight and existing exports.

**Related evidence.** shared/date-time/schedule.ts L22–40 · backend/routes/studentAssessments.ts L185–193

### B22 · Roster errors are displayed as empty lists

**LOW · CONFIRMED · Administration · Source**
`src/components/SchoolsSection.tsx` L148–158 · loadSchoolDetails

**Reproduction.** Return a JSON error from one roster request with the other successful.

**Behavior and cause.** Neither response status is checked. An error object becomes an empty list or zero count. A thrown error only goes to the console.

**Impact.** Staff cannot distinguish failure from an empty school. No direct mutation.

**Expected behavior and fix approach.** Handle failures per request and label stale data explicitly.

**Complexity and regression risk.** S · Preserve legitimate empty schools.

**Related evidence.** src/components/SchoolsSection.tsx L144–147,474–479 · backend/routes/schoolsStudents.ts L206,584

### B23 · Pause state can diverge after a partial failure

**HIGH · POTENTIAL · Publishing · Source only**
`backend/routes/publishHistory.ts` L529–536,562–569 · pause and resume handlers

**Reproduction.** Model success of the publication save and failure of the following history save.

**Behavior and cause.** Independent saves permit two statuses. History prefers its own fields while the portal uses the publication. No failure was injected.

**Impact.** Staff and students may see opposite states. Publication and history could diverge.

**Expected behavior and fix approach.** Commit together or derive status from one authoritative document.

**Complexity and regression risk.** M · Check retries of both operations.

**Related evidence.** backend/routes/publishHistory.ts L92,501–502 · backend/routes/studentAssessments.ts L416–420

### B24 · Older responses may replace the current roster

**MEDIUM · POTENTIAL · Administration · Source only**
`src/components/SchoolsSection.tsx` L140–171 · loadSchoolDetails

**Reproduction.** Trace two rapid school changes with the older response completing last.

**Behavior and cause.** Every completion sets students, admins, page and loading state without checking current school or request identity. Timing was not exercised.

**Impact.** A previous roster could appear under a new heading. No direct mutation from the race.

**Expected behavior and fix approach.** Cancel stale requests and ignore late successes and failures.

**Complexity and regression risk.** S · Also guard dependent class and section requests.

**Related evidence.** src/components/SchoolsSection.tsx L469–480,700

### B25 · Ranking key formats disagree

**MEDIUM · POTENTIAL · Question scoring · Isolated function, record shape unverified**
`backend/services/questionScoring.ts` L19–31 · hasAutomaticallyScorableAnswer

**Reproduction.** Evaluate a ranking with only correctAnswers [x,y] and a matching ordered answer.

**Behavior and cause.** Eligibility accepts the array but the evaluator reads other fields and returned undefined. A metadata order worked. Normal creation often also populates the scalar key.

**Impact.** Some legacy rankings could receive zero credit. Presence of such records is unknown.

**Expected behavior and fix approach.** Use one explicit ordered-key resolver for eligibility and evaluation.

**Complexity and regression risk.** M · Preserve assessor-only items.

**Related evidence.** backend/routes/questions.ts L110–117,716–733 · backend/routes/studentAssessments.ts L1256–1269

## Provisional health score

**65/100 for the assessed scope** equals 54 points retained out of 83 scored, normalized and rounded. This is an engineering judgment based on confirmed impact. It is neither a test pass rate nor a full application rating. No credit or penalty was assigned to the 17 unscored points. Deductions are grouped by affected workflow to avoid counting the same issue twice.

| Category | Maximum | Retained | Evidence for deductions |
|---|---:|---:|---|
| Authentication and authorization | 10 | — | Not rated. No login, refresh, logout or role lifecycle integration tests. |
| Super Admin and administration | 7 | 5 | B16 page mismatch −1, B22 errors hidden −1 |
| Question bank | 10 | 6 | B02 mutable attempts −2, B06 erased keys −2 |
| Templates and content | 5 | 4 | B18 fallback −0.5, B19 invalid presets −0.5 |
| Assessment publishing | 12 | 6 | B03 duplicate logs −2, B05 dropped type −2, B07 missing IDs −1, B10 invalid dates −1 |
| Randomization and assignment | 8 | 6 | B09 inaccurate progression −1.5, B20 fractional counts −0.5 |
| Student assessment | 12 | 8 | B08 stale pairs −1.5, B11 frozen timer −1.5, B12 false exit −1 |
| Reports and publish history | 6 | 3 | B01 inflated results −2, B17 wrong status −1 |
| Backend APIs and logic | 8 | 6 | B14 order-dependent mapping comparison −2 |
| Database integrity | 7 | 4 | B04 orphan status −2.5, B21 split timestamps −0.5 |
| Security | 7 | — | Not assessed. No vulnerability discovery or dependency vulnerability testing. |
| UI/UX, performance and reliability | 8 | 6 | B13 ordering −1, B15 misleading empty state −1 |
| Total | 100 | 54/83 assessed | 29 points deducted across ten assessed categories |

## Maintainability and performance observations · INFO

- The publication code constructs slightly different logs in backend/routes/publishing.ts L884–913, 1559–1585 and 1620–1678. A shared mapper would reduce the regression surface identified in B05.
- Initial random publishing loads candidate histories together and filters them again per student. Edits query history inside the student loop (backend/routes/publishing.ts L831–864, 1517–1545 and backend/services/randomEngine.ts L27–29). Group fetched projections by student and measure a large cohort before changing batch sizes. No latency was measured.
- History lists and student reports read full result sets (backend/routes/publishHistory.ts L31–55 and backend/routes/reports.ts L202–244). Benchmark pagination and narrower projections with real volume in an isolated fixture. No observed slowdown is claimed.
- docs/requirements.md describes closure as terminal, while backend/routes/studentAssessments.ts L519–644 and src/components/StudentPortal.tsx L213–258 explicitly support resumption. Clarify the desired distinction between closing a tab and a confirmed exit. No bug is counted for the documented conflict.
- The shared bootstrap ties even pure utility suites to database environment setup. A standalone pure-test target would make the 29 utility and schedule checks easier to repeat locally. See backend/testRuntime.ts L1–11 and scripts/run-tests-serial.mjs L32–39.

**NOT A BUG in the checked cases.** The one-minute schedule grace and exact-start rules are explicitly tested in shared/date-time/schedule.test.ts L20–85. Multiple selection correctly ignored order for two string options. The random engine explicitly expands the pool when recent exclusions leave too few items (backend/services/randomEngine.ts L95–103). Whether a hard no-repeat policy should replace that fallback needs product confirmation.

## Conclusion and repair order

**Confirmed 22** · Critical 0 · High 12 · Medium 8 · Low 2. **Potential 3** · High 1 · Medium 2. Severity reflects demonstrated scope. A blocked attempt with a particular input was classified High. No evidence established a system-wide outage or widespread record loss.

1. Protect results and history first. Address B01, B02, B04, B06 and B14 in reports.ts, questions.ts and studentAssessments.ts. Existing grades, overwritten keys and orphan statuses require a separate read-only reconciliation before any repair.
2. Stabilize creation and edits in publishing.ts. Resolve B03, B05, B07, B10, B13 and B20. Test identical cohorts before and after edits, including new and existing students.
3. Address B08, B09, B11, B12 and B15. Verify matching state, adaptation, final-answer deadlines, failed exits and retry behavior in the student UI.
4. Resolve B16–B19 and B21–B22. Reproduce B23–B25 before changing behavior.

**Results at risk** include B01–B03, B05–B11 and B14. B13 and B20 affect delivered content. B17 and B21 affect interpretation. **Data loss or overwrite risks** include B02, B04, B06 and B11. The cleanup in B04 deletes unstarted assignments and leaves inconsistent history. No observed production loss or security conclusion is implied.

**Local stability is only partially established.** Compilation and isolated checks passed, but the score of 65/100 is provisional. NOT TESTED includes full startup, live index and transaction behavior, browser layouts and accessibility, login and role flows, Excel/media round trips, exports, multi-tab races, disconnects, retries, real data volumes and end-to-end scoring. No assumption of success or failure was made for them. The current isolated database policy and Atlas destination prevent compliant local integration tests under the current constraints. Future verification needs a supported disposable local test setup and separate authorization for write tests. No fixes have been started.
