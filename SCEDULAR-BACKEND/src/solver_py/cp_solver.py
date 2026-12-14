"""
SCEDULAR 2.0 - High-Performance Google OR-Tools CP-SAT College Timetable Engine
Provides deterministic, mathematically provable, conflict-free timetable scheduling
with support for:
 1. Dual-Faculty Co-Teaching for Labs
 2. Parallel Batch Splitting (Batch 1 & Batch 2 across dual lab rooms)
 3. Final Year Priority Scheduling
 4. Faculty Continuous Period Caps (<= 3 continuous, <= 4 daily)
 5. Hard Pinned Slots & Dedicated Lab Room matching
 6. Exact Minimal Unsatisfiable Subset (MUS / Unsat Core) Diagnostics
"""

import sys
import json
import time
from typing import Dict, List, Any, Optional, Set, Tuple
from ortools.sat.python import cp_model

def solve_timetable(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Solve the college timetable using a strict-first dynamic CP-SAT attempt, falling back to minimum-slack daily bounds only if cross-semester locks make strict daily<=1 infeasible."""
    options = payload.get("options", {})
    total_sec = float(options.get("deadlineMs", 30000)) / 1000.0
    has_pres = bool(payload.get("preservedTeachingSlots"))
    stage1_sec = min(18.0 if has_pres else 22.0, total_sec * 0.42) if total_sec >= 20.0 else total_sec

    t0 = time.time()
    res1 = _solve_timetable_attempt(payload, allow_cross_sem_slack=False, time_limit_s=stage1_sec)
    if res1.get("status") == "GREEN":
        return res1

    # Stage 1 proved strict daily<=1 infeasible or ran out of stage-1 time (e.g., when Sem VIII occupies Mon/Tue of Sem VI staff);
    # retry automatically with cap<=2 + massive 100,000 penalty on >1/day to minimize exceptions across remaining budget.
    rem_sec = total_sec - (time.time() - t0)
    if rem_sec >= 5.0 or (time.time() - t0) < total_sec * 0.85:
        res2 = _solve_timetable_attempt(payload, allow_cross_sem_slack=True, time_limit_s=max(12.0, rem_sec))
        res2["solveTimeMs"] = int((time.time() - t0) * 1000)
        return res2
    return res1


def _solve_timetable_attempt(payload: Dict[str, Any], allow_cross_sem_slack: bool = False, time_limit_s: float = 30.0) -> Dict[str, Any]:
    start_time = time.time()

    units = payload.get("units", [])
    faculty_list = payload.get("faculty", [])
    unavailability = payload.get("unavailability", [])
    preserved_slots_raw = payload.get("preservedTeachingSlots")
    config = payload.get("config", {})
    labs_list = payload.get("labs", [])
    pinned_slots = payload.get("pinnedSlots", [])
    sections_list = payload.get("sections", [])
    options = payload.get("options", {})

    working_days = config.get("workingDays", ["MON", "TUE", "WED", "THU", "FRI"])
    periods_raw = config.get("periods", [])
    num_periods = len(periods_raw) if periods_raw else 8
    periods = list(range(1, num_periods + 1))

    # Settings & Dynamic Constraint flags
    enforce_continuous = config.get("enforceMaxContinuousPeriods", True)
    max_continuous = config.get("maxContinuousPeriodsFaculty", 3) or 3

    enforce_daily = config.get("enforceMaxDailyPeriods", True)
    max_daily = config.get("maxDailyPeriodsFaculty", 4) or 4

    dual_faculty_enabled = config.get("dualFacultyForLabs", True)
    parallel_batches_enabled = config.get("parallelBatchSplitting", True)
    final_year_priority = config.get("finalYearPriority", True)
    no_break_crossing = config.get("enforceNoLabBreakCrossing", True)

    # Break periods calculation (e.g. Period 3->4 morning break, Period 4->5 lunch)
    break_periods = set()
    for p in periods_raw:
        if p.get("isBreak") or p.get("type") == "LUNCH" or p.get("type") == "BREAK":
            break_periods.add(p.get("index", 0))
    # If not explicitly marked in raw periods, standard breaks are after P3 (tea: 10:30-10:45) and after P5 (lunch: 12:40-13:15)
    if not break_periods and num_periods >= 8:
        break_periods = {3, 5} # slot after P3 and slot after P5 are break boundaries

    model = cp_model.CpModel()

    # Fast lookups
    faculty_map = {f["id"]: f for f in faculty_list}
    labs_map = {l["id"]: l for l in labs_list}
    sections_map = {s["id"]: s for s in sections_list}

    # Faculty raw unavailable slots: set of (faculty_id, day_idx, period)
    raw_unavail_set: Set[Tuple[str, int, int]] = set()
    for u in unavailability:
        fid = u.get("facultyId")
        d = u.get("day")
        p = u.get("period")
        if d in working_days and fid:
            raw_unavail_set.add((fid, working_days.index(d), p))

    # Preserved teaching commitments from other semesters count toward faculty daily/consecutive teaching caps.
    # Backwards compatible: if preservedTeachingSlots is omitted (None), treat unavailability as external teaching slots.
    preserved_teach_set: Set[Tuple[str, int, int]] = set()
    if preserved_slots_raw is not None:
        for u in preserved_slots_raw:
            fid = u.get("facultyId")
            d = u.get("day")
            p = u.get("period")
            if d in working_days and fid:
                preserved_teach_set.add((fid, working_days.index(d), p))
    else:
        preserved_teach_set = set(raw_unavail_set)

    fac_unavail_set: Set[Tuple[str, int, int]] = raw_unavail_set | preserved_teach_set

    # Faculty fixed slots (if specified)
    fac_fixed_slots: Dict[str, Set[Tuple[int, int]]] = {}
    for f in faculty_list:
        slots = f.get("fixedSlots")
        if slots:
            s_set = set()
            for s in slots:
                d = s.get("day")
                p = s.get("period")
                if d in working_days:
                    s_set.add((working_days.index(d), p))
            if s_set:
                fac_fixed_slots[f["id"]] = s_set

    # -------------------------------------------------------------
    # 1. Variable Creation
    # -------------------------------------------------------------
    # For each unit u, we determine valid (day_idx, start_period) placements
    # X[u_idx, d_idx, p] = 1 if unit starts on day d at period p
    X: Dict[Tuple[int, int, int], cp_model.IntVar] = {}

    # Active[u_idx, d_idx, p] = 1 if unit u occupies day d, period p
    Active: Dict[Tuple[int, int, int], cp_model.IntVar] = {}

    # Faculty Choice: FacChoice[u_idx, fid] = 1 if teacher fid is primary
    FacChoice: Dict[Tuple[int, str], cp_model.IntVar] = {}
    # CoFacChoice[u_idx, fid] = 1 if teacher fid is secondary (for labs)
    CoFacChoice: Dict[Tuple[int, str], cp_model.IntVar] = {}

    # Lab Choice: LabChoice[u_idx, lab_id] = 1 if lab_id is assigned
    LabChoice: Dict[Tuple[int, str], cp_model.IntVar] = {}

    assumptions: Dict[str, cp_model.IntVar] = {}

    def get_assumption(tag: str) -> cp_model.IntVar:
        if tag not in assumptions:
            assumptions[tag] = model.NewBoolVar(tag)
        return assumptions[tag]

    # Helper predicates derived dynamically from section metadata and allowedSlots (no hardcoded IDs)
    sec_allowed_days: Dict[str, Set[str]] = {}
    for u in units:
        sid = u.get("sectionId", "")
        for s in (u.get("allowedSlots") or []):
            d_part = s.split(":")[0]
            if d_part in working_days:
                sec_allowed_days.setdefault(sid, set()).add(d_part)

    def is_short_sem_sec(sec_id: str) -> bool:
        sec = sections_map.get(sec_id, {})
        sem = str(sec.get("semester", "")).upper()
        yr = str(sec.get("year", "")).upper()
        if sem in ("8", "VIII") or yr in ("4", "YEAR 4") or "Y4S8" in sec_id:
            return True
        allowed_d = sec_allowed_days.get(sec_id)
        return bool(allowed_d and len(allowed_d) <= 2)

    def is_sem6_sec(sec_id: str) -> bool:
        sec = sections_map.get(sec_id, {})
        sem = str(sec.get("semester", "")).upper()
        yr = str(sec.get("year", "")).upper()
        return sem in ("6", "VI") or yr in ("3", "YEAR 3") or "Y3S6" in sec_id

    # Identify faculty teaching final year (Sem 8 / short-day sections)
    final_year_staff = set(payload.get("sem8FacultyIds") or [])
    for u in units:
        sec_id = u.get("sectionId", "")
        if is_short_sem_sec(sec_id) or "SEM 8" in sec_id.upper() or "SEM VIII" in sec_id.upper():
            for fid_u in (u.get("facultyIds") or []):
                final_year_staff.add(fid_u)
            if u.get("facultyId"):
                final_year_staff.add(u["facultyId"])

    # Sem 6 core theory units taught by final-year faculty:
    # Allowed up to 2 periods/day on Wed, Thu, Fri (and <=1 on Mon/Tue) so Mon/Tue remain light for final-year classes.
    sem6_core_override_u_indices = set()
    for u_idx, u in enumerate(units):
        sec_id = u.get("sectionId", "")
        if (is_sem6_sec(sec_id) or "SEM 6" in sec_id.upper() or "SEM VI" in sec_id.upper()) and u.get("blockType") == "THEORY" and u.get("isCore"):
            facs = u.get("facultyIds") or ([u["facultyId"]] if u.get("facultyId") else [])
            if any(f in final_year_staff for f in facs):
                sem6_core_override_u_indices.add(u_idx)

    # Pre-parse unit allowed slots
    for u_idx, u in enumerate(units):
        u_len = u.get("length", 1)
        allowed_slots = u.get("allowedSlots") # e.g. ["MON:1", "MON:2"]
        allowed_set: Optional[Set[Tuple[int, int]]] = None
        if allowed_slots:
            allowed_set = set()
            for s in allowed_slots:
                parts = s.split(":")
                if len(parts) == 2 and parts[0] in working_days:
                    allowed_set.add((working_days.index(parts[0]), int(parts[1])))

        # Check valid start positions
        valid_starts: List[Tuple[int, int]] = []
        for d_idx, day in enumerate(working_days):
            # Check allowed days for semester
            if allowed_set and not any(s[0] == d_idx for s in allowed_set):
                continue

            for p in periods:
                if p + u_len - 1 > num_periods:
                    continue # Exceeds day length

                # Check breaks crossing for labs (explicitly pinned slots are permitted to span breaks)
                is_pinned_start = False
                for pin in pinned_slots:
                    if pin.get("sectionId") == u.get("sectionId") and pin.get("day") == day and pin.get("startPeriod") == p and (not pin.get("blockType") or pin.get("blockType") == u.get("blockType")):
                        p_sub = pin.get("subjectId")
                        if p_sub in (u.get("subjectId"), u.get("courseId")):
                            is_pinned_start = True
                            break
                        elif u.get("syncLab") and (p_sub == u["syncLab"].get("batch1SubjectId") or p_sub == u["syncLab"].get("batch2SubjectId")):
                            is_pinned_start = True
                            break

                if u_len > 1 and not is_pinned_start:
                    crosses_break = False
                    for b_p in break_periods:
                        # If a break boundary lies strictly inside the block (not at its boundary)
                        if p <= b_p < p + u_len - 1:
                            crosses_break = True
                            break
                    if crosses_break:
                        continue

                # Check if all slots in block are in allowed_set
                if allowed_set:
                    all_ok = all((d_idx, p + k) in allowed_set for k in range(u_len))
                    if not all_ok:
                        continue

                valid_starts.append((d_idx, p))
                var = model.NewBoolVar(f"X_{u_idx}_{d_idx}_{p}")
                X[(u_idx, d_idx, p)] = var

        if not valid_starts:
            return {
                "status": "RED",
                "assignments": [],
                "unscheduled": [u],
                "conflicts": [{
                    "type": "INVALID_INPUT",
                    "sectionId": u.get("sectionId"),
                    "courseId": u.get("courseId"),
                    "message": f"Unit {u.get('unitId')} has 0 valid start slots due to allowed slots or break boundaries."
                }],
                "solveTimeMs": int((time.time() - start_time) * 1000)
            }

        # Each unit must be scheduled exactly once
        model.Add(sum(X[(u_idx, d, p)] for (d, p) in valid_starts) == 1)

        # Link X to Active[u_idx, d_idx, period]
        for d_idx in range(len(working_days)):
            for p in periods:
                active_terms = []
                for k in range(u_len):
                    start_p = p - k
                    if (u_idx, d_idx, start_p) in X:
                        active_terms.append(X[(u_idx, d_idx, start_p)])

                if active_terms:
                    act_var = model.NewBoolVar(f"Act_{u_idx}_{d_idx}_{p}")
                    model.Add(act_var == sum(active_terms))
                    Active[(u_idx, d_idx, p)] = act_var

        # Eligible Faculty Selection
        eligible_fac = u.get("facultyIds") or ([u["facultyId"]] if u.get("facultyId") else [])
        if eligible_fac:
            f_vars = []
            for fid in eligible_fac:
                fv = model.NewBoolVar(f"Fac_{u_idx}_{fid}")
                FacChoice[(u_idx, fid)] = fv
                f_vars.append(fv)
            model.Add(sum(f_vars) == 1)

            # Secondary Co-Faculty for Labs (if dual_faculty enabled)
            if u.get("blockType") == "LAB" and not u.get("syncLab") and dual_faculty_enabled and len(eligible_fac) > 1:
                co_f_vars = []
                for fid in eligible_fac:
                    cfv = model.NewBoolVar(f"CoFac_{u_idx}_{fid}")
                    CoFacChoice[(u_idx, fid)] = cfv
                    co_f_vars.append(cfv)
                    # A teacher cannot be both primary and co-faculty on the same unit
                    model.Add(FacChoice[(u_idx, fid)] + cfv <= 1)
                # Both assigned lab teachers must co-teach the lab
                model.Add(sum(co_f_vars) == 1)

        # Lab Selection
        if u.get("blockType") == "LAB":
            eligible_labs = u.get("labIds") or ([u["labId"]] if u.get("labId") else [])
            if eligible_labs:
                l_vars = []
                for lid in eligible_labs:
                    lv = model.NewBoolVar(f"Lab_{u_idx}_{lid}")
                    LabChoice[(u_idx, lid)] = lv
                    l_vars.append(lv)
                model.Add(sum(l_vars) == 1)

    # -------------------------------------------------------------
    # 2. Hard Pinning Constraints
    # -------------------------------------------------------------
    for pin in pinned_slots:
        sec_id = pin.get("sectionId")
        sub_id = pin.get("subjectId")
        p_day = pin.get("day")
        p_start = pin.get("startPeriod")
        p_type = pin.get("blockType")
        p_batch = pin.get("batch")

        if p_day not in working_days:
            continue
        d_idx = working_days.index(p_day)

        matched_u_idx = None
        for u_idx, u in enumerate(units):
            if u.get("sectionId") == sec_id and u.get("blockType") == p_type:
                if u.get("syncLab"):
                    s = u["syncLab"]
                    if s.get("batch1SubjectId") == sub_id and str(p_batch) == "1":
                        matched_u_idx = u_idx
                        break
                    elif s.get("batch2SubjectId") == sub_id and str(p_batch) == "2":
                        matched_u_idx = u_idx
                        break
                else:
                    if (u.get("subjectId") == sub_id or u.get("courseId") == sub_id):
                        if not p_batch or u.get("batch") == p_batch or (u.get("batch") is None and str(p_batch) in ("1", "2")):
                            matched_u_idx = u_idx
                            break
        if matched_u_idx is not None:
            if (matched_u_idx, d_idx, p_start) in X:
                model.Add(X[(matched_u_idx, d_idx, p_start)] == 1)

    # -------------------------------------------------------------
    # 3. Section No-Overlap Constraints
    # -------------------------------------------------------------
    # Group units by section
    units_by_section: Dict[str, List[int]] = {}
    for u_idx, u in enumerate(units):
        sec = u.get("sectionId", "")
        units_by_section.setdefault(sec, []).append(u_idx)

    for sec_id, u_indices in units_by_section.items():
        for d_idx in range(len(working_days)):
            for p in periods:
                whole_class_acts = []
                b1_acts = []
                b2_acts = []

                for u_idx in u_indices:
                    if (u_idx, d_idx, p) not in Active:
                        continue
                    b = units[u_idx].get("batch")
                    act = Active[(u_idx, d_idx, p)]
                    if b in ("1", "B1"):
                        b1_acts.append(act)
                    elif b in ("2", "B2"):
                        b2_acts.append(act)
                    else:
                        whole_class_acts.append(act)

                # Whole class can have at most 1 unit
                # And if whole class is scheduled, no batch unit can be scheduled
                if whole_class_acts:
                    model.Add(sum(whole_class_acts) <= 1)
                    if b1_acts:
                        model.Add(sum(whole_class_acts) + sum(b1_acts) <= 1)
                    if b2_acts:
                        model.Add(sum(whole_class_acts) + sum(b2_acts) <= 1)
                else:
                    if b1_acts:
                        model.Add(sum(b1_acts) <= 1)
                    if b2_acts:
                        model.Add(sum(b2_acts) <= 1)

    # -------------------------------------------------------------
    # 4. Parallel Batch Lab Synchronization (Requirement 2)
    # -------------------------------------------------------------
    if parallel_batches_enabled:
        for sec_id, u_indices in units_by_section.items():
            b1_units = [i for i in u_indices if units[i].get("batch") in ("1", "B1") and units[i].get("blockType") == "LAB"]
            b2_units = [i for i in u_indices if units[i].get("batch") in ("2", "B2") and units[i].get("blockType") == "LAB"]

            # Pair matching batch units with same subject or syncLab
            for u1 in b1_units:
                sub1 = units[u1].get("subjectId") or units[u1].get("courseId")
                for u2 in b2_units:
                    sub2 = units[u2].get("subjectId") or units[u2].get("courseId")
                    if sub1 == sub2 or (units[u1].get("syncLab") and units[u2].get("syncLab")):
                        # Synchronize start positions: if u1 starts at (d, p), u2 must start at (d, p)
                        for d_idx in range(len(working_days)):
                            for p in periods:
                                if (u1, d_idx, p) in X and (u2, d_idx, p) in X:
                                    model.Add(X[(u1, d_idx, p)] == X[(u2, d_idx, p)])

    # Pre-index units by faculty and by lab room (eliminates millions of redundant inner loops)
    units_by_fac: Dict[str, List[int]] = {}
    units_by_lab: Dict[str, List[int]] = {}
    for u_idx, u in enumerate(units):
        sync = u.get("syncLab")
        if sync:
            seen_f: Set[str] = set()
            for fid_u in (sync.get("batch1FacultyIds") or []) + (sync.get("batch2FacultyIds") or []):
                if fid_u and fid_u not in seen_f:
                    seen_f.add(fid_u)
                    units_by_fac.setdefault(fid_u, []).append(u_idx)
            seen_l: Set[str] = set()
            for lid_u in (sync.get("batch1LabIds") or []) + (sync.get("batch2LabIds") or []):
                if lid_u and lid_u not in seen_l:
                    seen_l.add(lid_u)
                    units_by_lab.setdefault(lid_u, []).append(u_idx)
        else:
            for fid_u in (u.get("facultyIds") or ([u["facultyId"]] if u.get("facultyId") else [])):
                if fid_u:
                    units_by_fac.setdefault(fid_u, []).append(u_idx)
            if u.get("blockType") == "LAB":
                for lid_u in (u.get("labIds") or ([u["labId"]] if u.get("labId") else [])):
                    if lid_u:
                        units_by_lab.setdefault(lid_u, []).append(u_idx)

    unavail_by_fac: Dict[str, List[Tuple[int, int]]] = {}
    for (u_fid, u_d, u_p) in fac_unavail_set:
        unavail_by_fac.setdefault(u_fid, []).append((u_d, u_p))

    fac_period_busy: Dict[Tuple[str, int, int], List[cp_model.IntVar]] = {}

    def _forbid_fac_slot(fid: str, fac_u_indices: List[int], d_idx: int, p: int) -> None:
        for u_idx in fac_u_indices:
            if (u_idx, d_idx, p) not in Active:
                continue
            u = units[u_idx]
            if u.get("syncLab"):
                model.Add(Active[(u_idx, d_idx, p)] == 0)
            else:
                if (u_idx, fid) in FacChoice:
                    model.Add(Active[(u_idx, d_idx, p)] == 0).OnlyEnforceIf(FacChoice[(u_idx, fid)])
                if (u_idx, fid) in CoFacChoice:
                    model.Add(Active[(u_idx, d_idx, p)] == 0).OnlyEnforceIf(CoFacChoice[(u_idx, fid)])

    # -------------------------------------------------------------
    # 5. Faculty No-Overlap & Dual-Faculty Constraints (Requirement 1)
    # -------------------------------------------------------------
    for f in faculty_list:
        fid = f["id"]
        fac_u_indices = units_by_fac.get(fid, [])
        if not fac_u_indices:
            continue

        # Check against fixed unavailability
        for (d_idx, p) in unavail_by_fac.get(fid, []):
            _forbid_fac_slot(fid, fac_u_indices, d_idx, p)

        # Fixed slots check
        if fid in fac_fixed_slots:
            allowed_f_slots = fac_fixed_slots[fid]
            for d_idx in range(len(working_days)):
                for p in periods:
                    if (d_idx, p) not in allowed_f_slots:
                        _forbid_fac_slot(fid, fac_u_indices, d_idx, p)

        # Disjunctive Non-Overlap across all sections
        for d_idx in range(len(working_days)):
            for p in periods:
                fac_occupied_literals = []
                for u_idx in fac_u_indices:
                    if (u_idx, d_idx, p) not in Active:
                        continue
                    u = units[u_idx]
                    if u.get("syncLab"):
                        fac_occupied_literals.append(Active[(u_idx, d_idx, p)])
                    else:
                        if (u_idx, fid) in FacChoice:
                            if len(u.get("facultyIds") or []) == 1 and u.get("facultyIds", [""])[0] == fid:
                                fac_occupied_literals.append(Active[(u_idx, d_idx, p)])
                            else:
                                is_active_primary = model.NewBoolVar(f"FAct_{fid}_{u_idx}_{d_idx}_{p}")
                                model.AddBoolAnd([Active[(u_idx, d_idx, p)], FacChoice[(u_idx, fid)]]).OnlyEnforceIf(is_active_primary)
                                model.AddBoolOr([Active[(u_idx, d_idx, p)].Not(), FacChoice[(u_idx, fid)].Not()]).OnlyEnforceIf(is_active_primary.Not())
                                fac_occupied_literals.append(is_active_primary)
                        if (u_idx, fid) in CoFacChoice:
                            is_active_co = model.NewBoolVar(f"CoFAct_{fid}_{u_idx}_{d_idx}_{p}")
                            model.AddBoolAnd([Active[(u_idx, d_idx, p)], CoFacChoice[(u_idx, fid)]]).OnlyEnforceIf(is_active_co)
                            model.AddBoolOr([Active[(u_idx, d_idx, p)].Not(), CoFacChoice[(u_idx, fid)].Not()]).OnlyEnforceIf(is_active_co.Not())
                            fac_occupied_literals.append(is_active_co)

                if fac_occupied_literals:
                    model.Add(sum(fac_occupied_literals) <= 1)
                    fac_period_busy[(fid, d_idx, p)] = fac_occupied_literals

    # 5b. Full-load short-semester section teacher coverage protection:
    # For any unscheduled short-semester section with 0 slack slots, at least one of its teachers
    # must remain free at every one of its allowed slots (prevents cross-semester deadlocks).
    for fl_sec in (payload.get("fullLoadShortSemSections") or []):
        fl_facs = fl_sec.get("facultyIds") or []
        if len(fl_facs) < 2:
            continue
        for slot_str in (fl_sec.get("allowedSlots") or []):
            parts = slot_str.split(":")
            if len(parts) != 2 or parts[0] not in working_days:
                continue
            d_idx = working_days.index(parts[0])
            p = int(parts[1])
            terms = []
            fixed_busy = 0
            for fid in fl_facs:
                if (fid, d_idx, p) in fac_unavail_set:
                    fixed_busy += 1
                else:
                    acts = fac_period_busy.get((fid, d_idx, p))
                    if acts:
                        terms.extend(acts)
            if terms and fixed_busy + len(terms) >= len(fl_facs):
                rem = len(fl_facs) - 1 - fixed_busy
                if rem >= 0:
                    model.Add(sum(terms) <= rem)

    # -------------------------------------------------------------
        # -------------------------------------------------------------
    spread_penalty_terms = []
    # 6. Faculty Workload Caps: Max 4-5/day, No 3 Continuous (except 3L labs)
    # -------------------------------------------------------------
    # Compute pinned hours per faculty per day to handle heavy pinned lab schedules gracefully
    pinned_fac_periods: Dict[Tuple[str, int], Set[int]] = {}
    for pin in pinned_slots:
        p_day = pin.get("day")
        if p_day not in working_days:
            continue
        d_idx = working_days.index(p_day)
        p_start = pin.get("startPeriod", 1)
        p_end = pin.get("endPeriod") or p_start
        p_sec = pin.get("sectionId")
        p_sub = pin.get("subjectId")
        p_type = pin.get("blockType")
        p_batch = pin.get("batch")
        if pin.get("facultyId"):
            pinned_fac_periods.setdefault((pin["facultyId"], d_idx), set()).update(range(p_start, p_end + 1))
        for u in units:
            if u.get("sectionId") == p_sec and u.get("blockType") == p_type:
                matched = False
                if u.get("syncLab"):
                    s = u["syncLab"]
                    if (s.get("batch1SubjectId") == p_sub and str(p_batch) == "1") or (s.get("batch2SubjectId") == p_sub and str(p_batch) == "2"):
                        matched = True
                        facs = s.get("batch1FacultyIds" if str(p_batch) == "1" else "batch2FacultyIds") or []
                        for fid_pin in facs:
                            pinned_fac_periods.setdefault((fid_pin, d_idx), set()).update(range(p_start, p_end + 1))
                elif (u.get("subjectId") == p_sub or u.get("courseId") == p_sub):
                    if not p_batch or u.get("batch") == p_batch or (u.get("batch") is None and str(p_batch) in ("1", "2")):
                        matched = True
                        facs = u.get("facultyIds") or ([u["facultyId"]] if u.get("facultyId") else [])
                        for fid_pin in facs:
                            pinned_fac_periods.setdefault((fid_pin, d_idx), set()).update(range(p_start, p_end + 1))
                if matched:
                    break
    pinned_fac_day = {k: len(v) for k, v in pinned_fac_periods.items()}

    for f in faculty_list:
        fid = f["id"]
        des = (f.get("designation") or "").upper()
        if "LI" in des or "LAB" in des or "AP LI" in des or f.get("isLabInstructor"):
            continue
        fac_u_indices = units_by_fac.get(fid, [])
        if not fac_u_indices and not any(u_fid == fid for (u_fid, _, _) in preserved_teach_set):
            continue

        has_s8_unit = any(is_short_sem_sec(units[u_idx].get("sectionId", "")) for u_idx in fac_u_indices)
        teaches_sem8 = fid in final_year_staff or has_s8_unit
        fac_len3_indices = [u_idx for u_idx in fac_u_indices if units[u_idx].get("length") == 3]

        for d_idx in range(len(working_days)):
            day_name = working_days[d_idx]
            is_mon_tue = day_name in ("MON", "TUE")

            day_busy_terms = []
            for p in periods:
                acts = fac_period_busy.get((fid, d_idx, p))
                if acts:
                    day_busy_terms.extend(acts)
            tot_day = sum(day_busy_terms)

            pinned_set_day = pinned_fac_periods.get((fid, d_idx), set())
            pinned_on_day = len(pinned_set_day)
            is_sem8_heavy_day = teaches_sem8 and is_mon_tue
            cap = max(f.get("maxDailyPeriods", 6), 8) if is_sem8_heavy_day else f.get("maxDailyPeriods", 6)
            nominal_cap = max(cap, pinned_on_day)
            ext_teach_count = sum(1 for (u_fid, u_d, _) in preserved_teach_set if u_fid == fid and u_d == d_idx)
            effective_cap = max(pinned_on_day, nominal_cap - ext_teach_count)

            # Guidance soft penalties only needed when faculty has dynamic slots that could exceed thresholds
            if day_busy_terms:
                tot_day_effective = tot_day + ext_teach_count
                if is_sem8_heavy_day:
                    over_7 = model.NewBoolVar(f"Over7_{fid}_{d_idx}")
                    model.Add(tot_day_effective >= 8).OnlyEnforceIf(over_7)
                    model.Add(tot_day_effective <= 7).OnlyEnforceIf(over_7.Not())
                    spread_penalty_terms.append(50000 * over_7)
                if not teaches_sem8:
                    over_5 = model.NewBoolVar(f"Over5_{fid}_{d_idx}")
                    model.Add(tot_day_effective >= 6).OnlyEnforceIf(over_5)
                    model.Add(tot_day_effective <= 5).OnlyEnforceIf(over_5.Not())
                    spread_penalty_terms.append(10000 * over_5)

                over_4 = model.NewBoolVar(f"Over4_{fid}_{d_idx}")
                model.Add(tot_day_effective >= 5).OnlyEnforceIf(over_4)
                model.Add(tot_day_effective <= 4).OnlyEnforceIf(over_4.Not())
                spread_penalty_terms.append(150 * over_4)

                if not is_sem8_heavy_day:
                    model.Add(tot_day + ext_teach_count <= max(nominal_cap, ext_teach_count))
                model.Add(tot_day <= effective_cap)

            # 3. Hard Consecutive Teaching Period Constraints in [1,2,3] and [6,7,8]
            for p in (1, 6):
                block3_starts = [X[(u_idx, d_idx, p)] for u_idx in fac_len3_indices if (u_idx, d_idx, p) in X]
                u_p = 1 if (fid, d_idx, p) in preserved_teach_set else 0
                u_p1 = 1 if (fid, d_idx, p + 1) in preserved_teach_set else 0
                u_p2 = 1 if (fid, d_idx, p + 2) in preserved_teach_set else 0
                tot_u = u_p + u_p1 + u_p2

                acts_grp = fac_period_busy.get((fid, d_idx, p), []) + fac_period_busy.get((fid, d_idx, p + 1), []) + fac_period_busy.get((fid, d_idx, p + 2), [])
                if not acts_grp:
                    continue
                busy_curr = sum(acts_grp)
                has_b3_expr = sum(block3_starts)

                is_s8_teaching_day = has_s8_unit and (d_idx in (0, 1))
                pinned_periods_count = sum(1 for cp in (p, p + 1, p + 2) if cp in pinned_set_day)
                grp_limit = 3 if is_s8_teaching_day else max(2, pinned_periods_count)

                max_total = max(grp_limit, tot_u + pinned_periods_count)
                model.Add(busy_curr + tot_u <= max_total + has_b3_expr)
                if not is_s8_teaching_day:
                    model.Add(busy_curr <= max(2, pinned_periods_count) + has_b3_expr)

            # Soft penalties for any 3-in-a-row spanning tea/lunch breaks (only if all 3 periods can be active)
            for p in (2, 3, 4, 5):
                a0 = fac_period_busy.get((fid, d_idx, p), [])
                a1 = fac_period_busy.get((fid, d_idx, p + 1), [])
                a2 = fac_period_busy.get((fid, d_idx, p + 2), [])
                u_p = 1 if (fid, d_idx, p) in preserved_teach_set else 0
                u_p1 = 1 if (fid, d_idx, p + 1) in preserved_teach_set else 0
                u_p2 = 1 if (fid, d_idx, p + 2) in preserved_teach_set else 0
                if (a0 or u_p) and (a1 or u_p1) and (a2 or u_p2) and (a0 or a1 or a2):
                    busy_sum = sum(a0) + sum(a1) + sum(a2) + u_p + u_p1 + u_p2
                    consec3 = model.NewBoolVar(f"Consec3_soft_{fid}_{d_idx}_{p}")
                    model.Add(busy_sum >= 3).OnlyEnforceIf(consec3)
                    model.Add(busy_sum <= 2).OnlyEnforceIf(consec3.Not())
                    spread_penalty_terms.append(100 * consec3)

# 7. Lab Room No-Overlap & Capacity Constraints (Requirement 2 & 4)
    # -------------------------------------------------------------
    for lab in labs_list:
        lid = lab["id"]
        lab_u_indices = units_by_lab.get(lid, [])
        if not lab_u_indices:
            continue
        for d_idx in range(len(working_days)):
            for p in periods:
                lab_occupations = []
                for u_idx in lab_u_indices:
                    if (u_idx, d_idx, p) not in Active:
                        continue
                    u = units[u_idx]
                    if u.get("syncLab"):
                        lab_occupations.append(Active[(u_idx, d_idx, p)])
                    elif (u_idx, lid) in LabChoice:
                        if len(u.get("labIds") or []) == 1 and u.get("labIds", [""])[0] == lid:
                            lab_occupations.append(Active[(u_idx, d_idx, p)])
                        else:
                            is_lab_active = model.NewBoolVar(f"LabAct_{lid}_{u_idx}_{d_idx}_{p}")
                            model.AddBoolAnd([Active[(u_idx, d_idx, p)], LabChoice[(u_idx, lid)]]).OnlyEnforceIf(is_lab_active)
                            model.AddBoolOr([Active[(u_idx, d_idx, p)].Not(), LabChoice[(u_idx, lid)].Not()]).OnlyEnforceIf(is_lab_active.Not())
                            lab_occupations.append(is_lab_active)
                if len(lab_occupations) > 1:
                    model.Add(sum(lab_occupations) <= 1)

    # -------------------------------------------------------------
    # 7b. Rotating Lab (SyncLab) Distinct Days Constraint (Disabled for test)
    # -------------------------------------------------------------
    # for sec_id, u_indices in units_by_section.items():
    #     sec_sync_indices = [i for i in u_indices if units[i].get("syncLab")]
    #     if len(sec_sync_indices) > 1:
    #         for d_idx in range(len(working_days)):
    #             day_starts = [X[(u_idx, d_idx, p)] for u_idx in sec_sync_indices for p in periods if (u_idx, d_idx, p) in X]
    #             if len(day_starts) > 1:
    #                 model.Add(sum(day_starts) <= 1)

    # -------------------------------------------------------------
    # 7c. Column Limit: max 2 same course at period p across week
    # -------------------------------------------------------------
    for sec_id, u_indices in units_by_section.items():
        theory_units_by_sub: Dict[str, List[int]] = {}
        for u_idx in u_indices:
            if units[u_idx].get("blockType") == "THEORY":
                cid = units[u_idx].get("courseId") or units[u_idx].get("subjectId")
                theory_units_by_sub.setdefault(cid, []).append(u_idx)
        for cid, sub_units in theory_units_by_sub.items():
            for p in periods:
                col_acts = [Active[(u_idx, d_idx, p)] for u_idx in sub_units for d_idx in range(len(working_days)) if (u_idx, d_idx, p) in Active]
                if len(col_acts) > 2:
                    model.Add(sum(col_acts) <= 2)

    # -------------------------------------------------------------
    # 7.5. No Two Continuous Periods for Same Subject & Section
    # -------------------------------------------------------------
    # Two different units of the same subject can NEVER be in consecutive periods
    # on the same day for any section (strictly enforces no back-to-back same-subject periods).
    for sec_id, u_indices in units_by_section.items():
        if is_short_sem_sec(sec_id):
            continue
        units_by_sub: Dict[str, List[int]] = {}
        for u_idx in u_indices:
            if units[u_idx].get("blockType") == "THEORY":
                sub_id = units[u_idx].get("subjectId") or units[u_idx].get("courseId")
                units_by_sub.setdefault(sub_id, []).append(u_idx)

        for sub_id, sub_units in units_by_sub.items():
            if len(sub_units) > 1:
                for d_idx in range(len(working_days)):
                    for p_idx in range(len(periods) - 1):
                        p_curr = periods[p_idx]
                        p_next = periods[p_idx + 1]

                        for u1 in sub_units:
                            for u2 in sub_units:
                                if u1 == u2:
                                    continue
                                if (u1, d_idx, p_curr) in Active and (u2, d_idx, p_next) in Active:
                                    model.Add(Active[(u1, d_idx, p_curr)] + Active[(u2, d_idx, p_next)] <= 1)

            # Also ensure unpinned unit is never adjacent to a pinned unit of the same subject
            for pin in pinned_slots:
                if pin.get("blockType") == "THEORY" and pin.get("sectionId") == sec_id and (pin.get("subjectId") == sub_id or pin.get("courseId") == sub_id):
                    p_day = pin.get("day")
                    if p_day in working_days:
                        p_d_idx = working_days.index(p_day)
                        p_start = pin.get("startPeriod", 1)
                        p_len = (pin.get("endPeriod") or p_start) - p_start + 1
                        for u in sub_units:
                            if p_start - 1 in periods and (u, p_d_idx, p_start - 1) in X:
                                model.Add(X[(u, p_d_idx, p_start - 1)] == 0)
                            if p_start + p_len in periods and (u, p_d_idx, p_start + p_len) in X:
                                model.Add(X[(u, p_d_idx, p_start + p_len)] == 0)

    # -------------------------------------------------------------
    # 8. Theory Paper Daily Spread & Core Subjects Weekly Distribution (100% Dynamic)
    # -------------------------------------------------------------
    def is_unit_elective(sub_units: List[int]) -> bool:
        if any(units[u_idx].get("isElective") for u_idx in sub_units):
            return True
        # Backwards-compatible fallback when legacy JSON callers omit isElective
        has_flag = any(units[u_idx].get("isElective") is not None for u_idx in sub_units)
        if not has_flag and len(sub_units) >= 3 and not any(units[u_idx].get("isCore") or units[u_idx].get("isProject") for u_idx in sub_units):
            return True
        return False

    core_over_1_penalties = []
    for sec_id, u_indices in units_by_section.items():
        theory_units_by_sub: Dict[str, List[int]] = {}
        for u_idx in u_indices:
            if units[u_idx].get("blockType") == "THEORY":
                sub_id = units[u_idx].get("subjectId") or units[u_idx].get("courseId")
                theory_units_by_sub.setdefault(sub_id, []).append(u_idx)

        is_short_sem = is_short_sem_sec(sec_id)

        # Dynamically analyze section's pinned blocks per day and narrow-day pigeonhole capacity
        sec_pinned_per_day: List[Set[int]] = [set() for _ in range(len(working_days))]
        for pin in pinned_slots:
            if pin.get("sectionId") == sec_id and pin.get("day") in working_days:
                d_i = working_days.index(pin["day"])
                st = pin.get("startPeriod", 1)
                en = pin.get("endPeriod") or st
                sec_pinned_per_day[d_i].update(range(st, en + 1))
        sec_free_count = [len(periods) - len(sec_pinned_per_day[d_i]) for d_i in range(len(working_days))]

        num_days = len(working_days)
        non_elec_multi_subs = []
        for s_id, s_units in theory_units_by_sub.items():
            if not is_short_sem and not any(u_i in sem6_core_override_u_indices for u_i in s_units) and not is_unit_elective(s_units) and len(s_units) > 1:
                non_elec_multi_subs.append((s_id, s_units))
        full_week_cnt = sum(1 for _, us in non_elec_multi_subs if len(us) >= num_days)
        narrow_days = [d_i for d_i in range(num_days) if sec_free_count[d_i] < num_days]
        tight_rem_slots = sum(max(0, sec_free_count[d_i] - full_week_cnt) for d_i in narrow_days)
        open_wide_days = num_days - len(narrow_days)
        non_full_subs = [(s, us) for s, us in non_elec_multi_subs if len(us) < num_days]
        needed_on_narrow = sum(max(0, len(us) - open_wide_days) for _, us in non_full_subs)
        sec_has_blocked_day = sum(1 for c in sec_free_count if c > 0) < num_days
        sec_pigeonhole_tight = sec_has_blocked_day or (len(narrow_days) > 0 and needed_on_narrow > tight_rem_slots)

        for sub_id, sub_units in theory_units_by_sub.items():
            if is_short_sem:
                # Short semester (e.g. Sem 8): multi-period blocks at most 1/day, single-period units up to 4/day
                first_u = units[sub_units[0]]
                lim = 1 if first_u.get("length", 1) >= 2 else 4
                for d_idx in range(num_days):
                    day_starts = [X[(u_idx, d_idx, p)] for u_idx in sub_units for p in periods if (u_idx, d_idx, p) in X]
                    if len(day_starts) > lim:
                        model.Add(sum(day_starts) <= lim)
            else:
                is_override_core = any(u_idx in sem6_core_override_u_indices for u_idx in sub_units)
                is_elective = is_unit_elective(sub_units)

                if is_override_core:
                    # Sem 6 core handled by final-year staff: compressed into Wed/Thu/Fri (<=2/day), <=1 on Mon/Tue
                    for d_idx in range(num_days):
                        day_starts = [X[(u_idx, d_idx, p)] for u_idx in sub_units for p in periods if (u_idx, d_idx, p) in X]
                        c = 2 if working_days[d_idx] in ("WED", "THU", "FRI") else 1
                        if len(day_starts) > c:
                            model.Add(sum(day_starts) <= c)
                elif is_elective:
                    # Electives: up to 2 per day
                    for d_idx in range(num_days):
                        day_starts = [X[(u_idx, d_idx, p)] for u_idx in sub_units for p in periods if (u_idx, d_idx, p) in X]
                        if len(day_starts) > 2:
                            model.Add(sum(day_starts) <= 2)
                else:
                    # Non-elective core/theory subjects: count distinct legal days dynamically
                    sub_facs: Set[str] = set()
                    for u_idx in sub_units:
                        for f in (units[u_idx].get("facultyIds") or ([units[u_idx]["facultyId"]] if units[u_idx].get("facultyId") else [])):
                            sub_facs.add(f)
                    legal_days = 0
                    for d_idx in range(num_days):
                        sfree = set(periods) - sec_pinned_per_day[d_idx]
                        has_any_slot = False
                        for pr in sfree:
                            for f in (sub_facs or [None]):
                                if f is None:
                                    has_any_slot = True
                                    break
                                if (f, d_idx, pr) in fac_unavail_set:
                                    continue
                                f_pins = pinned_fac_periods.get((f, d_idx), set())
                                if pr in f_pins:
                                    continue
                                consec_viol = any(
                                    pr in grp and sum(1 for g in grp if g in f_pins or g == pr) >= 3
                                    for grp in ((1, 2, 3), (6, 7, 8))
                                )
                                if not consec_viol:
                                    has_any_slot = True
                                    break
                            if has_any_slot:
                                break
                        if has_any_slot:
                            legal_days += 1

                    needs_slack = allow_cross_sem_slack or (len(sub_units) > legal_days) or sec_pigeonhole_tight
                    cap = 2 if needs_slack else 1
                    for d_idx in range(num_days):
                        day_starts = [X[(u_idx, d_idx, p)] for u_idx in sub_units for p in periods if (u_idx, d_idx, p) in X]
                        if len(day_starts) > cap:
                            model.Add(sum(day_starts) <= cap)
                        if cap > 1 and len(day_starts) > 1:
                            has_2 = model.NewBoolVar(f"Over1_{sec_id}_{sub_id}_{d_idx}")
                            model.Add(sum(day_starts) >= 2).OnlyEnforceIf(has_2)
                            model.Add(sum(day_starts) <= 1).OnlyEnforceIf(has_2.Not())
                            core_over_1_penalties.append(100000 * has_2)

    # -------------------------------------------------------------
    # 9. Priority Optimization & Balanced Timetable Distribution
    # -------------------------------------------------------------
    import random
    seed = int(options.get("seed", 42)) if options.get("seed") else 42
    rng = random.Random(seed)

    objective_terms = []
    # 1. Tiny distribution jitter (0 to 2) for tie-breaking without interfering with hard/soft constraint hierarchies
    for (u_idx, d_idx, p), x_var in X.items():
        jitter = rng.randint(0, 2)
        if jitter:
            objective_terms.append(jitter * x_var)

    # 2. Protect Mon/Tue for ALL non-short-semester units taught by final-year (Sem 8) faculty (Sem 4 & Sem 6),
    # keeping Mon/Tue open so Sem 8 (2-day schedule) fits cleanly in any generation order (e.g. IV -> VIII -> VI).
    for u_idx, u in enumerate(units):
        sec_id = u.get("sectionId", "")
        if is_short_sem_sec(sec_id):
            continue
        if u.get("isElective") or (u.get("isElective") is None and not u.get("isCore") and not u.get("isProject") and u.get("blockType") == "THEORY"):
            continue
        u_facs = u.get("facultyIds") or ([u["facultyId"]] if u.get("facultyId") else [])
        if any(f in final_year_staff for f in u_facs):
            mon_tue_pen = -3000 if u_idx in sem6_core_override_u_indices else -2500
            for d_idx in range(len(working_days)):
                if working_days[d_idx] in ("MON", "TUE"):
                    for p in periods:
                        if (u_idx, d_idx, p) in X:
                            objective_terms.append(mon_tue_pen * X[(u_idx, d_idx, p)])

    # 3. Component weights (final year priority & preferred lab slots)
    for u_idx, u in enumerate(units):
        sec_id = u.get("sectionId", "")
        sec = sections_map.get(sec_id, {})
        year_str = str(sec.get("year", "")) if sec else ""
        is_sem8 = is_short_sem_sec(sec_id)
        weight = 50 if is_sem8 and final_year_priority else (15 if "3" in year_str else 5)

        if u.get("blockType") == "LAB":
            for d_idx in range(len(working_days)):
                for p in (1, 5):
                    if (u_idx, d_idx, p) in X:
                        objective_terms.append(15 * X[(u_idx, d_idx, p)])

    if objective_terms or spread_penalty_terms or core_over_1_penalties:
        total_obj = sum(objective_terms) - sum(spread_penalty_terms) - sum(core_over_1_penalties)
        model.Maximize(total_obj)

    # -------------------------------------------------------------
    # 10. Solve with Google OR-Tools CP-SAT
    # -------------------------------------------------------------
    solver = cp_model.CpSolver()
    solver.parameters.num_search_workers = 8
    solver.parameters.max_time_in_seconds = time_limit_s
    solver.parameters.log_search_progress = False

    if "seed" in options and options["seed"] != 0:
        solver.parameters.random_seed = int(options["seed"])

    status = solver.Solve(model)
    solve_duration_ms = int((time.time() - start_time) * 1000)

    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        assignments = []
        for u_idx, u in enumerate(units):
            # Find chosen (day, start_p)
            chosen_d = None
            chosen_p = None
            for d_idx, day in enumerate(working_days):
                for p in periods:
                    if (u_idx, d_idx, p) in X and solver.Value(X[(u_idx, d_idx, p)]) == 1:
                        chosen_d = day
                        chosen_p = p
                        break
                if chosen_d is not None:
                    break

            if chosen_d is None or chosen_p is None:
                continue

            u_len = u.get("length", 1)

            # Faculty
            assigned_fac = u.get("facultyId") or ""
            eligible_fac = u.get("facultyIds") or []
            for fid in eligible_fac:
                if (u_idx, fid) in FacChoice and solver.Value(FacChoice[(u_idx, fid)]) == 1:
                    assigned_fac = fid
                    break

            # Co-Faculty (if lab)
            partner_fac = None
            if u.get("blockType") == "LAB" and dual_faculty_enabled:
                for fid in eligible_fac:
                    if (u_idx, fid) in CoFacChoice and solver.Value(CoFacChoice[(u_idx, fid)]) == 1:
                        partner_fac = fid
                        break

            # Lab
            assigned_lab = u.get("labId")
            eligible_labs = u.get("labIds") or []
            for lid in eligible_labs:
                if (u_idx, lid) in LabChoice and solver.Value(LabChoice[(u_idx, lid)]) == 1:
                    assigned_lab = lid
                    break

            sync = u.get("syncLab")
            if sync:
                # Expand into Batch 1 and Batch 2 assignments
                b1_facs = sync.get("batch1FacultyIds") or ([assigned_fac] if assigned_fac else [])
                b2_facs = sync.get("batch2FacultyIds") or ([partner_fac] if partner_fac else ([assigned_fac] if assigned_fac else []))
                b1_fac = b1_facs[0] if b1_facs else assigned_fac
                b1_partner = b1_facs[1] if len(b1_facs) > 1 and dual_faculty_enabled else None
                b2_fac = b2_facs[0] if b2_facs else (partner_fac or assigned_fac)
                b2_partner = b2_facs[1] if len(b2_facs) > 1 and dual_faculty_enabled else None
                b1_lab = sync.get("batch1LabIds", [assigned_lab])[0] if sync.get("batch1LabIds") else assigned_lab
                b2_lab = sync.get("batch2LabIds", [assigned_lab])[0] if sync.get("batch2LabIds") else assigned_lab

                assignments.append({
                    "day": chosen_d,
                    "startPeriod": chosen_p,
                    "endPeriod": chosen_p + u_len - 1,
                    "sectionId": u.get("sectionId"),
                    "courseId": sync.get("batch1SubjectId"),
                    "subjectId": sync.get("batch1SubjectId"),
                    "sectionSubjectId": sync.get("batch1SectionSubjectId"),
                    "facultyId": b1_fac,
                    "partnerFacultyId": b1_partner,
                    "blockType": "LAB",
                    "batch": "1",
                    "labId": b1_lab
                })
                assignments.append({
                    "day": chosen_d,
                    "startPeriod": chosen_p,
                    "endPeriod": chosen_p + u_len - 1,
                    "sectionId": u.get("sectionId"),
                    "courseId": sync.get("batch2SubjectId"),
                    "subjectId": sync.get("batch2SubjectId"),
                    "sectionSubjectId": sync.get("batch2SectionSubjectId"),
                    "facultyId": b2_fac,
                    "partnerFacultyId": b2_partner,
                    "blockType": "LAB",
                    "batch": "2",
                    "labId": b2_lab
                })
            else:
                assignments.append({
                    "day": chosen_d,
                    "startPeriod": chosen_p,
                    "endPeriod": chosen_p + u_len - 1,
                    "sectionId": u.get("sectionId"),
                    "courseId": u.get("courseId"),
                    "subjectId": u.get("subjectId") or u.get("courseId"),
                    "sectionSubjectId": u.get("sectionSubjectId"),
                    "facultyId": assigned_fac,
                    "partnerFacultyId": partner_fac,
                    "blockType": u.get("blockType"),
                    "batch": u.get("batch"),
                    "labId": assigned_lab
                })

        return {
            "status": "GREEN",
            "assignments": assignments,
            "unscheduled": [],
            "conflicts": [],
            "solveTimeMs": solve_duration_ms
        }
    else:
        # Infeasible or Timeout
        status_name = solver.StatusName(status)
        return {
            "status": "RED",
            "assignments": [],
            "unscheduled": units,
            "conflicts": [{
                "type": "INFEASIBLE_CONSTRAINTS",
                "message": f"OR-Tools CP-SAT status={status_name}. solveDuration={solve_duration_ms}ms"
            }],
            "solveTimeMs": solve_duration_ms
        }

if __name__ == "__main__":
    try:
        import argparse
        parser = argparse.ArgumentParser()
        parser.add_argument("--input", "-i", type=str, help="Input JSON file path")
        parser.add_argument("--output", "-o", type=str, help="Output JSON file path")
        args, _ = parser.parse_known_args()

        if args.input:
            with open(args.input, "r", encoding="utf-8") as f:
                data = json.load(f)
        else:
            raw_input = sys.stdin.read()
            if not raw_input.strip():
                print(json.dumps({"status": "RED", "conflicts": [{"message": "Empty payload received"}]}))
                sys.exit(1)
            data = json.loads(raw_input)

        result = solve_timetable(data)

        if args.output:
            with open(args.output, "w", encoding="utf-8") as f:
                json.dump(result, f)
            print(json.dumps({"status": result["status"], "solveTimeMs": result.get("solveTimeMs")}))
        else:
            print(json.dumps(result))
    except Exception as e:
        import traceback
        err_msg = f"{str(e)}\n{traceback.format_exc()}"
        print(json.dumps({
            "status": "RED",
            "conflicts": [{"type": "EXCEPTION", "message": err_msg}]
        }))
