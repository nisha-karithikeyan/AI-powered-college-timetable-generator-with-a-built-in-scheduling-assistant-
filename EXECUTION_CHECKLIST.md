# SCEDULAR – execution checklist (from prompt.md, 7 Oct 2026)

Each step is done on its own, verified, and only then ticked. Order matters: data fixes and models first, then the screens
that use them, then the downloads that read everything.

Global rules for every step
- Backend `npx tsc --noEmit` and frontend `npx tsc --noEmit` clean; backend `npm test` green (tests never touch `data/scedular_local_db.json`).
- Never print secrets from `.env`; keep HOD password `SCEDULAR_AIDS`; do not relax solver constraints; never `pkill -f`.
- Live data (`SCEDULAR-BACKEND/data/scedular_local_db.json`) is changed only where a step says so, with the app servers stopped.
  Backup taken before starting: `data/scedular_local_db.json.backup-before-checklist`.
- Screens checked in headless Chrome on a COPY of the live data; PDFs rendered to PNG and looked at; Excel opened and rendered.

---

## Step 1 – Bug: wrong load (Geriyaasakthi shows 25/24 with no subject when picked for Library)  · prompt item 2  ✅
- [x] Reproduce on a copy of live data: where the 25/24 comes from (assign board load, picker preview, planner "virtual load", Library periods).
- [x] Fix the calculation at its source so every screen shows the same load (board, picker, planner, Teachers page, workload report).
- [x] Regression test.
  Cause: the Auto-fill planner added other subjects' unsaved plans (24 OOP) to her real load (0 at that time). Real load is 18.

> Steps 2–4 done (✅): TSP = 2-period lab with PDF rooms; fixed periods per subject/section; seats and class strength with the
> room-must-fit rule. Open decision from Step 2: with the printed rooms, CC17/CC18 cannot fit III+V+VII together.

## Step 2 – Labs: block length, TSP as a lab, lab rooms for TSP  · prompt item 4 (first half)  ✅
- [x] Rule: a lab is ONE continuous block per week. Normal labs = 3 periods; TSP labs = 2 continuous periods. Block length = the
      subject's lab periods when they form one weekly block (2 or 3), not a split into 1-period pieces.
- [x] TSP subjects (Technical Skill Practices I–IV: 23ES1212, 23ES1311, 23ES1411, 23ES1511) become LAB subjects with their lab
      periods as one block (2L for TSP I/II/IV as printed; TSP III keeps its printed value), on live data.
- [x] Lab rooms for TSP from `pdf24_converted/lab tt.pdf` (per section where the PDF says so); every running TSP offering has a room.
- [x] Syllabus/Lab rooms screens show it as a lab; solver places it as one 2-period block that never crosses tea/lunch.
- [x] Tests for a 2-period lab block.

## Step 3 – Fixed periods for inter-departmental subjects  · prompt item 4 (second half)  ✅
- [x] Per subject (e.g. Skills for Career Building and Development) the HOD can open "Fixed periods" and tick the day/period slots
      the teacher is free (outside their other department). Stored with the subject (optionally per section).
- [x] Solver places that subject ONLY in those slots and in no other slot; clear message when the ticked slots are too few or clash.
- [x] UI in Settings → Syllabus (subject row) and reachable from Assign Teachers for that subject.
- [x] Tests: placed only inside the allowed slots; impossible case explained, never GREEN.

## Step 4 – Capacities: lab rooms and class rooms  · prompt item 3  ✅
- [x] Lab room capacity: add AND edit for existing rooms (Settings → Lab rooms).
- [x] Class room capacity = section strength (students), add and edit (Settings → Sections).
- [x] When a room is set for a section's lab (Lab rooms tab, "for all sections" and "a different room for a section"), the room's
      capacity must cover the section's strength: rooms that are too small are flagged and cannot be chosen for that section
      (rooms or sections without a capacity are allowed but marked "capacity not set").
- [x] Tests.

## Step 5 – Past results: input for the last two semesters  · prompt item 1 (last part)  ✅
- [x] Per teacher, two blocks: past ODD semester (two semesters back) and past EVEN semester (last semester), each with rows of
      subject + sections taken (A, D, G …) + pass % [__]. Academic year is the one before the current cycle's year.
- [x] HOD can enter/edit for any teacher (Assign Teachers and Teachers page); teacher can enter own (My Profile). Stored as
      faculty results with sections.
- [x] Tests.

## Step 6 – Assign Teachers: clean two-tab process  · prompt item 1  ✅
- [x] Exactly two tabs: **Accept preferences** (views: by teacher / by subject, as today) and **Assign workload**.
- [x] Bottom of Accept preferences: subjects whose need is not met (teachers wanted vs chosen/approved), clearly listed.
- [x] Assign workload: subjects in a sensible order; Library (and similar floating subjects nobody chooses) always LAST and never
      auto-opened after another assignment; after assigning, the next unfinished non-Library subject opens; when everything is
      assigned a clear "All assigned – continue" state.
- [x] Under each subject, each teacher row has a small dropdown: past results on THIS subject as acronyms – last even semester
      and two semesters back – with sections (A, D, G) and pass %.
- [x] Assign by count (e.g. 3 sections) OR pick specific sections; sections already given to another teacher for the same subject
      are disabled/hidden for everyone else.
- [x] Auto-fill/plan features that were in the third tab stay available inside Assign workload (no feature lost).
- [x] Load numbers come from the fixed calculation (Step 1).
  Done: teacher table (designation, experience, preference + rank, load bar, holds-here, past results dropdown, section
  toggles + "first N open", load preview, × to unassign, move/remove all) in Assign workload; screenshots in scratchpad step6/.

## Step 7 – Sorting: names ascending everywhere; HOD and AHOD on top of the Teachers list only  · prompt item 5 (last part)  ✅
- [x] Every teacher list / search result / picker sorted by name ascending (ignoring Dr./Mr./Mrs. titles).
- [x] Teachers page (the teachers database) only: HOD first, then AHOD (Dr.A.JOSHI), then everyone A→Z. AHOD is a flag the HOD
      can set on the Teachers page.

## Step 8 – Workload PDF  · prompt item 5
- [x] Download appears once a semester's workload is fully assigned; covers every fully assigned semester of the cycle (updates
      automatically when another semester becomes ready).
- [x] Table per teacher, names A→Z: col 1 teacher name with experience + designation under it; then one line per subject:
      subject (code + name) | xT + yL | sections (A, B, …) | total periods as T + L; teacher total.
- [x] Professional print quality like the timetable PDFs (same fonts/headers), page breaks never split a teacher.
- [x] Rendered to PNG and checked twice (9 pages, 8 Oct; coordinator also looked at page 1).

## Step 9 – Allocation Excel after approval  · prompt item 6  ✅
- [x] Download after preferences are approved (Accept preferences tab).
- [x] One block per teacher, two rows, teacher cell merged over both rows (no line inside):
      Faculty (name, designation, experience) | past-semester subjects with details (row 1 past odd, row 2 past even) | pass % |
      Option 1 | Options 2, 3.
- [x] Real borders, header row, widths, wrap, freeze header (proper .xlsx, not CSV). Opened and rendered to check, twice.

## Step 10 – Final verification and docs
- [x] Full test run, both type-checks. (10 Oct: both clean; 268/271 in the full run – rebuild_e2e fixed for name order (now passes), solver_stress passes alone (VII GREEN in 10.6 s; times out only under full-suite load).
- [x] Every screen above checked on a copy of live data by the step agents (screenshots in the scratchpad), downloads checked twice.
- [x] SCEDULAR_REPORT.md / README updated (10 Oct 2026: report header "October 2026 changes", §8, §10.3, §10.5, §10.6, §10.9,
      §10.14, §11.5, §13.4–13.5, §14, §17, §23, §26, Appendix A/E; README feature table, tests 271).

---

# Part 2 – 10 Oct 2026: pairing, leave automation, name order

## Step 11 – Name order by the real name, not the initial
Decision: sort key = the name without titles (Dr, Mr, Mrs, Ms, Miss, Prof) and without initials (single letters, with or without a
dot, anywhere in the name); ties broken by the initials, then the full text. "Dr.R.JEGAN" → "jegan r"; "MRS.BABISHA A" → "babisha a";
"Dr. C. BHARANI DHARAN" → "bharani dharan c"; "Mrs.Anitha Florence" → "anitha florence". Same rule in backend and frontend
(src/utils/names.ts on both sides, one shared test table). Pinning rules from Step 7 stay (Teachers page: HOD, AHOD, then A→Z).
- [x] Comparator changed on both sides + tests with real names from live data.
- [x] Workload PDF and allocation Excel use it (they import the backend comparator).

## Step 12 – Manual subject pairing ("Subject A + B")
Why: some non-integrated subjects are always taken by the same teacher (like an integrated T + L), and it changes every semester.
Decisions (what can go wrong → rule):
- A pair = 2 subjects of the SAME semester, chosen by the HOD in Settings → Syllabus ("Pair subjects"). Not allowed: Library,
  a subject already in a pair, subjects of different semesters. Integrated subjects may be paired (still shown as their own T + L).
- Sections: the pair applies to the sections that take BOTH subjects. Sections taking only one keep that subject on its own (shown as a warning).
- The pair is ONE unit for teachers' choice, approval, assignment, staffing, workload and exports. The timetable still places the two
  subjects separately (no solver change). Labels: "A + B" (codes/short names), workload per section "A 3T + B 2T" – never "T + L".
- Creating a pair when sections already have DIFFERENT teachers for A and B: the dialog lists those sections and the HOD picks who keeps
  both (default: A's teacher); applied in one atomic change. Same teacher already → nothing to do.
- Preferences: a choice of A or B becomes a choice of the pair (one choice, counted once against the teacher's limit; the higher status
  and better rank win; duplicates merged). Teachers see the pair as one option "A + B – one subject for preferences" with both subjects listed.
- Unpairing: assignments stay exactly as they are; a pair choice becomes a choice of A (the first subject) – the dialog says so.
- Deleting a member subject removes the pair. Changing a member's semester is refused while paired.
- [x] Data model + endpoints (create with conflict resolution, list, delete), atomic, tests for each rule above.
- [x] Settings → Syllabus: "Pairs" section with Pair/Unpair, conflicts dialog, warnings.
- [x] Teacher preference screen shows the pair as one option; HOD Accept preferences shows it as one subject.
- [x] Assign workload: pair is one subject row "A + B"; assigning sections gives both subjects; teacher table/holds/past results work.
- [x] Staffing card, Auto-fill, workload PDF ("A + B", per section "A 3T + B 2T"), allocation Excel options show the pair.
- [x] Screens checked on a copy; tests; full suite. (10 Oct: copy of live data with ICS + TSP II (4 sections resolved in the dialog)
      and MFAI + QAP; screenshots in scratchpad step12/; workload PDF and Excel rendered; tests/subject_pairs.test.ts 13 tests;
      both type-checks clean; full suite 304 passed, 1 skipped.)
  Done as: `subjectPairs: [{ id: "PAIR-<A>", subjectIds: [A, B], createdAt }]` in the document; rules in src/utils/subjectPairs.ts;
  routes /api/setup/subject-pairs (list, preview, create with `keep`, delete). The pair's unit id on Assign workload / staffing /
  auto-fill is the pair id; preferences are stored on A. One subject of a pair named alone in a section that takes both is refused
  (409 PAIRED_SUBJECT) on assign, unassign, change teacher, apply-plan and POST /teaching-assignments; its sections that take only
  that subject stay a row of their own. A section with only one half taught gets the same teacher for the other half when paired.

## Step 13 – Leave: expiry, 24-hour and morning alerts, automatic substitution at 10 AM
Decisions (what can go wrong → rule):
- Time is always India time (IST). Dates are calendar days.
- Expiry: once the last leave day is over, the leave and its substitutions disappear from both dashboards (teacher and HOD).
  History stays on the Leave page and in reports.
- Alerts on the HOD dashboard: (1) from 24 hours before the leave day starts (or at once if the request arrives later than that):
  "Tomorrow/Today: <teacher> on leave · N classes · M without a substitute" with a button to open it; (2) on the leave day morning
  until the last class ends: the same card highlighted. The substitute and the teacher on leave see their own card in the same windows.
- Automatic substitution runs at 10:00 IST on each leave day, for APPROVED leaves only (pending ones show "approve to cover"), and only
  for classes that have no substitute AND have not started yet (earlier periods are listed as "missed"). It never replaces a substitute
  the HOD chose. It is idempotent (runs once per leave per day; re-running fills only what is still empty).
- No cron on Vercel: the run is triggered lazily by any dashboard/leave request after 10:00 IST, plus a timer on a long-running server.
  A guard stops two requests from running it at the same time.
- Choice of substitute for each class (same rules as manual: free in that exact period, not on leave, not unavailable, not already
  substituting then, within their daily limit, and never two classes at once):
  1) a teacher who teaches the SAME subject to that section (co-teacher), 2) a teacher who teaches that section, 3) any free teacher;
  inside each group: the teacher who has taken MORE leave goes first (fairness by the leave score), then fewer substitutions this week,
  then lower weekly load, then name.
- The HOD always has a button "Auto-assign substitutes" on a leave (any time, same rules, fills only the empty classes) – before 10 AM
  this is the manual way.
- Substitutes are told exactly as with a manual assignment (message + mail). Classes with no free teacher stay "needs a substitute".
- Cancelled/rejected leave frees its substitutes (existing). A regenerated timetable: classes that no longer exist are dropped.
- [x] Expiry on both dashboards. - [x] 24-hour and morning alerts. - [x] Auto-assign service + 10 AM trigger + button.
- [x] Tests with a fake clock: before/after 10, started periods, ranking, idempotence, no double booking, pending excluded, expiry.
- [x] Screens checked on a copy.

## Step 14 – Fixed periods belong to the TEACHER, not the subject (10 Oct 2026)  ✅
Why: Sem III has 12 sections of SCD and the old subject list ("any time" / N slots) had to hold every section's 2 periods. What is
really fixed is the teacher: e.g. Mrs. Debbi Sharon also teaches other departments and is free here only in the periods left by the
inter-department timetable. Only 3–4 teachers are like that, so the setting lives at the bottom of the Teachers page.
Decisions (what can go wrong → rule):
- Model: `Faculty.fixedSlots?: {day, period}[]` (empty/missing = any time) = the periods the teacher is free for this department,
  plus `Faculty.fixedMaxWeekly?` = "Max periods a week (here)" (optional; empty = their normal weekly limit). Every class of that
  teacher (theory period or whole lab block), every semester, is placed only inside the slots. Subject-level and section-level fixed
  periods are removed (Syllabus column, Assign-workload links, endpoints /setup/subjects/:id/fixed-periods, board slot counts); old
  data that still has `Subject.fixedSlots` is ignored.
- Solver: unit `allowedSlots` are derived from the unit's teacher(s); several teachers (co-taught lab / alternatives) → the
  intersection of the lists of those who have one. Library placement also respects them. Validator: a class outside its teacher's
  slots (for a lab: any of its teachers) is a FIXED_PERIODS violation naming the teacher.
- Pre-validation (FIXED_PERIODS, naming the TEACHER, what is needed, what was ticked, pointing to "Teachers → Fixed periods"): the
  teacher's weekly periods by the shared load rule (ALL semesters of the cycle, passed in by the pipeline even for a one-semester
  run) ≤ ticked periods (less unavailability) and ≤ the weekly maximum; their lab blocks fit runs of back-to-back ticked periods
  inside P1–3 / P4–5 / P6–8; per section the 2-a-day and same-period (2 days) rules fit inside the slots; a co-taught lab needs a
  common period; several fixed teachers in one section must fit together. Never GREEN when any fails.
- Weekly maximum = the teacher's cap in the shared load rule checks: cap = min(department weekly limit, fixedMaxWeekly) on Assign
  workload (board max/remaining, assign, Change teacher), Auto-fill (dry run and apply-plan), Teacher workload report, staffing card.
- Endpoints (HOD): `GET /setup/fixed-periods` → `{ teachers: [{facultyId, name, designation, slots, maxWeekly, weeklyLimit,
  periodsNeeded}], candidates: [same, for the picker], config }`; `PUT /setup/faculty/:id/fixed-periods {slots, maxWeekly?}`
  (empty slots = remove; slots checked against working days and teaching periods; max 1–40).
- UI: Teachers page bottom card "Fixed periods – teachers shared with other departments" (help line, list "N periods free · max M a
  week · needs K a week" amber when short, Edit, Remove, Add teacher → searchable A→Z picker → day × period grid with times, tea/lunch
  not selectable, max field). Modals via createPortal.
- [x] Backend model, solver/validator/pre-validation, endpoints, caps.
- [x] Frontend: Syllabus column and Assign links removed; Teachers card, picker, grid modal; per-teacher caps in Auto-fill.
- [x] Tests (tests/fixed_periods.test.ts rewritten for teachers); both type-checks; full backend suite.
- [x] Screens on a copy of live data; Sem III generated on the copy with Debbi Sharon's periods, all her placements inside.
  (10 Oct: tests/fixed_periods.test.ts 9 tests; both type-checks clean; full suite 306 passed, 1 skipped, solver_stress timed out
  under load and passed alone. Copy of live data: Debbi Sharon FAC-067 ticked MON–FRI P1, P7, P8 with max 10 → Sem III GREEN in
  ~5 s, her 8 SCD periods (Y2-I..L) all inside; with 3 periods and max 6 → RED with two FIXED_PERIODS messages naming her.
  Screenshots in scratchpad step14/. README and SCEDULAR_REPORT §10.3, §10.5, §10.6, §14, test table updated.)
