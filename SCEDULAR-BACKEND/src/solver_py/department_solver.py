"""Joint department timetable. Pins and published out-of-scope rows occupy fixed resources."""
import argparse
import time
import json
from collections import Counter, defaultdict
from itertools import product
from math import ceil
from ortools.sat.python import cp_model


def span(row):
    return range(row["startPeriod"], row["endPeriod"] + 1)


def teachers(row):
    return {f for f in (row.get("facultyId"), row.get("partnerFacultyId")) if f}


def matches(pin, row):
    return all(pin.get(k) == row.get(k) for k in
               ("sectionId", "subjectId", "day", "startPeriod", "endPeriod", "blockType")) and all(
        not pin.get(k) or pin[k] == row.get(k) for k in ("batch", "labId")) and (
        not pin.get("facultyId") or pin["facultyId"] in teachers(row))


def choices(unit, dual):
    def rooms(ids):
        return ids or [None]

    def staff(ids, lab):
        if lab and dual and len(ids) >= 2:
            return [(ids[0], other) for other in ids[1:]]
        return [(f, None) for f in ids]

    def row(subject, offering, batch, team, room):
        return dict(sectionId=unit["sectionId"], courseId=subject, subjectId=subject,
                    sectionSubjectId=offering, blockType=unit["blockType"], batch=batch,
                    facultyId=team[0], partnerFacultyId=team[1], labId=room)

    sync = unit.get("syncLab")
    if sync:
        def batch_options(batch):
            prefix = "batch" + batch
            return [row(sync[prefix+"SubjectId"], sync[prefix+"SectionSubjectId"], batch, team, room)
                    for team, room in product(staff(sync[prefix+"FacultyIds"], True), rooms(sync[prefix+"LabIds"]))]
        return [(a, b) for a, b in product(batch_options("1"), batch_options("2"))
                if teachers(a).isdisjoint(teachers(b)) and a["labId"] != b["labId"]]
    lab = unit["blockType"] == "LAB"
    return [(row(unit["courseId"], unit.get("sectionSubjectId"), unit.get("batch"), team, room),)
            for team, room in product(staff(unit.get("facultyIds") or [unit.get("facultyId")], lab),
                                      rooms(unit.get("labIds")) if lab else [None]) if team[0]]


def full_class_conflicts(data, section_days, grid):
    """A full section of singleton theory lessons needs a teacher in every open cell.
    Propagate only forced commitments, using all eligible teachers as a relaxation."""
    reserved = defaultdict(set)
    occupied = defaultdict(set)
    for i, row in enumerate(data["fixedAssignments"]):
        options = data.get("pinnedStaffOptions", [])
        teams = options[i] if i < len(options) and options[i] else [row]
        mandatory = set.intersection(*(teachers(team) for team in teams))
        for p in span(row):
            occupied[row["sectionId"],row["day"]].add(p)
            for f in mandatory:
                reserved[f,row["day"],p].add(row["sectionId"])
    issues = []
    for section in data["sections"]:
        sec = section["id"]
        if str(section.get("year","")).lower().replace("year","").strip() == "4":
            continue
        units = [u for u in data["units"] if u["sectionId"] == sec]
        week = section_days(sec)
        if not units or any(u["blockType"] != "THEORY" or u["length"] != 1 for u in units):
            continue
        if len(units) != sum(len(set(grid)-occupied[sec,d]) for d in week):
            continue
        for day in week:
            domains = {}
            for p in set(grid)-occupied[sec,day]:
                domains[p] = {f for u in units for f in u.get("facultyIds",[])
                              if ("allowedSlots" not in u or f"{day}:{p}" in u["allowedSlots"])
                              and not reserved[f,day,p]}
            for p in (4,5):
                if not domains.get(p):
                    continue
                other = 9-p
                reasons = []
                for f in sorted(domains[p]):
                    def forced(slot):
                        return bool(reserved[f,day,slot]) or domains.get(slot) == {f}
                    if not forced(other):
                        break
                    flank = next((n for n in (3,6) if forced(n)), None)
                    if flank is None:
                        break
                    def location(slot):
                        return "/".join(sorted(reserved[f,day,slot])) or sec
                    reasons.append(f"{f} must teach P{other} in {location(other)} and P{flank} in {location(flank)}")
                else:
                    issues.append(dict(type="FACULTY_SHORTAGE", sectionId=sec, day=day, period=p,
                        message=f"{sec} must fill {day} P{p}. " + ". ".join(reasons) +
                                ". Every available choice violates the P4/P5 rest rule. Assign another eligible teacher to an unpinned lesson."))
    return issues


def solve(data):
    model = cp_model.CpModel()
    assumptions = {}
    def require(constraint, label, **context):
        literal = model.new_bool_var(label)
        model.add_assumption(literal)
        constraint.only_enforce_if(literal)
        assumptions[literal.index] = dict(type="NO_FEASIBLE_SOLUTION", message=label, **context)

    cfg = data["config"]
    days = cfg["workingDays"]
    grid = {p["index"]: p for p in cfg["periods"] if p.get("schedulable", True)}
    sections = {s["id"]: s for s in data["sections"]}
    faculty = {f["id"]: f for f in data["faculty"]}
    fixed = data["fixedAssignments"]
    previous = data.get("preservedAssignments", [])
    department_pins = data.get("preservedPins", [])
    def year(sec):
        return str(sections.get(sec, {}).get("year", "")).lower().replace("year", "").strip()
    def section_days(sec):
        allowed = cfg.get("semesterDays", {}).get(sections[sec].get("semester")) or days
        extra = cfg.get("sectionExtraDays",{}).get(sec,{})
        extra_day = extra.get("day") if extra.get("semester") == sections[sec].get("semester") else None
        return [d for d in days if (d in allowed and (year(sec) != "4" or d in ("MON", "TUE"))) or d == extra_day]
    def failure(message, proven=False):
        return dict(status="RED", assignments=[], unscheduled=data["units"], provenInfeasible=proven,
                    conflicts=[dict(type="NO_FEASIBLE_SOLUTION", message=message)])

    blockers = full_class_conflicts(data, section_days, grid)
    if blockers:
        result = failure(blockers[0]["message"], True)
        result["conflicts"] = blockers
        return result

    teacher_fixed, pinned_busy = set(), set()
    unavailable = {(s["facultyId"], s["day"], s["period"]) for s in data["unavailability"]}
    def staff_available(team, day, periods):
        for fid in team:
            fixed_slots = faculty[fid].get("fixedSlots")
            allowed = {(s["day"],s["period"]) for s in fixed_slots} if fixed_slots else None
            for p in periods:
                if (fid,day,p) in unavailable or (allowed is not None and (day,p) not in allowed):
                    return False
        return True
    section_fixed, room_fixed = set(), Counter()
    theory_fixed = Counter()
    pinned_section = defaultdict(set)
    for r in previous + fixed:
        sec, day = r["sectionId"], r["day"]
        is_pin = r in fixed or any(matches(p, r) for p in department_pins)
        for p in span(r):
            for fid in (teachers(r) if r in previous else set()):
                teacher_fixed.add((fid, day, p))
                if is_pin:
                    pinned_busy.add((fid, day, p))
            section_fixed.add((sec, day, p))
            if is_pin:
                pinned_section[sec, day].add(p)
            if r.get("labId"):
                room_fixed[r["labId"], day, p] += 1
            if r["blockType"] == "THEORY":
                theory_fixed[sec, r["courseId"], day, p] += 1

    by_teacher, by_section, by_room, by_course = (defaultdict(list) for _ in range(4))
    course_staff, selected_fourth = defaultdict(lambda: defaultdict(list)), defaultdict(list)
    cores = set()
    demand = Counter()
    theory_internal = defaultdict(list)
    theory_blocks = defaultdict(list)
    course_block = defaultdict(lambda: 1)
    decode = []
    pin_events = defaultdict(lambda: defaultdict(list))
    pin_literals = defaultdict(list)
    pin_decode = []
    atomic = defaultdict(list)
    fourth_cells = defaultdict(list)
    fourth_section_cells = defaultdict(list)
    for i, row in enumerate(fixed):
        options = data.get("pinnedStaffOptions", [])
        teams = options[i] if i < len(options) and options[i] else [row]
        candidates = []
        for team in teams:
            assigned = dict(row,facultyId=team["facultyId"],partnerFacultyId=team.get("partnerFacultyId"))
            ids = teachers(assigned)
            day = row["day"]
            if not staff_available(ids,day,span(row)) or any((f,day,p) in teacher_fixed for f in ids for p in span(row)):
                continue
            x = model.new_bool_var("")
            pin_decode.append((x,assigned))
            for fid in ids:
                for p in span(row):
                    for end in range(p+1,row["endPeriod"]+1):
                        atomic[fid,day,p,end].append(x)
            candidates.append(x)
            # Only split rows of the same lab session can share a supervisor.
            session = (row["sectionId"],row["courseId"],row["startPeriod"],row["endPeriod"]) if row["blockType"]=="LAB" and row.get("batch") else i
            for f in ids:
                for p in span(row):
                    pin_events[f,day,p][session].append(x)
                if year(row["sectionId"]) == "4":
                    selected_fourth[f].append(x)
            if row["blockType"]=="THEORY":
                course_staff[row["sectionId"],row["courseId"]][assigned["facultyId"]].append(x)
        if not candidates:
            return failure(f"No eligible teacher is free for the department pin in {row['sectionId']} on {day} P{row['startPeriod']}.",True)
        model.add_exactly_one(candidates)
    for key,events in pin_events.items():
        for xs in events.values():
            used = model.new_bool_var("")
            model.add_max_equality(used,xs)
            pin_literals[key].append(used)
            by_teacher[key].append(used)
    groups = Counter(json.dumps({k:v for k,v in u.items() if k != "unitId"}, sort_keys=True) for u in data["units"])
    for encoded, count in groups.items():
        u = json.loads(encoded)
        sec, course, length = u["sectionId"], u["courseId"], u["length"]
        if u["blockType"] == "THEORY":
            demand[sec,course] += count * length
            course_block[sec,course] = max(course_block[sec,course],length)
            if u.get("isCore"):
                cores.add((sec, course))
        allowed = set(u["allowedSlots"]) if "allowedSlots" in u else None
        starts = []
        options = choices(u, cfg.get("dualFacultyForLabs", True))
        for day, start in product(section_days(sec), grid):
            ps = range(start, start+length)
            if any(p not in grid or (sec, day, p) in section_fixed or
                   (allowed is not None and f"{day}:{p}" not in allowed) for p in ps):
                continue
            if (u["blockType"] == "THEORY" or cfg.get("enforceNoLabBreakCrossing", True)) and any(grid[p]["end"] != grid[p+1]["start"] for p in range(start,start+length-1)):
                continue
            for rows in options:
                team = set.union(*(teachers(r) for r in rows))
                if not staff_available(team,day,ps) or any((f,day,p) in teacher_fixed for f in team for p in ps):
                    continue
                x = model.new_bool_var("")
                starts.append(x)
                decode.append((x, day, start, length, rows))
                if u["blockType"] == "THEORY" and length > 1:
                    theory_blocks[sec,course,day].append(x)
                    for p in range(start,start+length-1):
                        theory_internal[sec,course,day,p].append(x)
                for fid in team:
                    if length > 1:
                        for p in ps:
                            for end in range(p+1,start+length):
                                atomic[fid,day,p,end].append(x)
                for f in team:
                    if year(sec) == "4":
                        selected_fourth[f].append(x)
                        if u["blockType"] == "THEORY":
                            for period in ps:
                                fourth_cells[f,sec,course,day,period].append(x)
                                fourth_section_cells[f,sec,day,period].append(x)
                    for p in ps:
                        by_teacher[f,day,p].append(x)
                if u["blockType"] == "THEORY":
                    course_staff[sec,course][rows[0]["facultyId"]].append(x)
                for p in ps:
                    for batch in ([u["batch"]] if u.get("batch") else ["1","2"]):
                        by_section[sec,str(batch),day,p].append(x)
                    if u["blockType"] == "THEORY":
                        by_course[sec,course,day,p].append(x)
                    for r in rows:
                        if r.get("labId"):
                            by_room[r["labId"],day,p].append(x)
        if len(starts) < count:
            return failure(f"{sec} / {course} needs {count} placements but only {len(starts)} candidates fit its fixed timetable.", True)
        model.add(sum(starts) == count)

    for xs in by_section.values():
        model.add_at_most_one(xs)
    limits = {r["id"]: r.get("capacity") or 1 for r in data["labs"]}
    for key,xs in by_room.items():
        cap = limits.get(key[0],1)
        model.add(sum(xs) <= (cap if cap < 10 else 1) - room_fixed[key])
    for xs in by_teacher.values():
        model.add_at_most_one(xs)

    # Fourth-year teaching is restricted to two days. Reserve its mandatory
    # demand plus the mandatory department pins before deriving the minimum cap.
    fourth_need = Counter()
    fixed_required = defaultdict(set)
    for unit in data["units"]:
        if year(unit["sectionId"]) == "4" and len(unit.get("facultyIds",[])) == 1:
            fourth_need[unit["facultyIds"][0]] += unit["length"]
    for i,row in enumerate(fixed):
        options = data.get("pinnedStaffOptions",[])
        teams = options[i] if i < len(options) and options[i] else [row]
        for fid in set.intersection(*(teachers(team) for team in teams)):
            if row["day"] in ("MON","TUE"):
                fixed_required[fid,row["day"]].update(span(row))
    ordinary_required = Counter()
    for (sec,course), count in demand.items():
        if (sec,course) not in cores or year(sec) == "4":
            continue
        members = {f for unit in data["units"] if unit["sectionId"] == sec and unit["courseId"] == course for f in unit.get("facultyIds",[])}
        if len(members) != 1:
            continue
        fid = next(iter(members))
        if year(sec) == "3" and fourth_need[fid]:
            continue
        total = count + sum(theory_fixed[sec,course,d,p] for d in days for p in grid)
        per_day = ceil(total / len(section_days(sec)))
        late_capacity = sum(per_day for day in section_days(sec) if day not in ("MON","TUE"))
        early_pins = sum(theory_fixed[sec,course,d,p] for d in ("MON","TUE") for p in grid)
        ordinary_required[fid] += max(0,total-late_capacity-early_pins)
    fourth_caps = {
        fid:max(5,ceil((need + ordinary_required[fid] + sum(len(fixed_required[fid,day]) for day in ("MON","TUE")))/2))
        for fid,need in fourth_need.items()
    }
    balance, exceptions, early = [], [], []
    morning_triples, theory_adjacencies = [], []
    remaining_capacity = defaultdict(list)
    required_limits = []
    daily_caps = {}
    extra_pair_recipients = defaultdict(list)
    for fid, f in faculty.items():
        loads, pairs = [], []
        extra_pairs = []
        fixed_pairs = 0
        for day in days:
            busy = {p:sum(by_teacher[fid,day,p]) + int((fid,day,p) in teacher_fixed) for p in grid}
            pinned = {p:sum(pin_literals[fid,day,p])+int((fid,day,p) in pinned_busy) for p in grid}
            cap = len(grid)
            ceiling = model.new_int_var(0,cap,"")
            configured_limit = cfg.get("teacherDayLimits",{}).get(fid,{}).get(day)
            if configured_limit is not None:
                model.add_max_equality(ceiling,[min(cap,configured_limit),sum(pinned.values())])
            elif fid in fourth_need and day in ("MON","TUE"):
                daily_limit = model.new_int_var(min(5,cap),cap,"")
                required_limits.append(daily_limit)
                daily_caps[fid+"|"+day] = daily_limit
                model.add_max_equality(ceiling,[daily_limit,sum(pinned.values())])
            else:
                model.add_max_equality(ceiling,[min(cap,5),sum(pinned.values())])
            load = model.new_int_var(0,cap,"")
            model.add(load == sum(busy.values()))
            require(model.add(load <= ceiling), f"Daily workload limit for {fid} on {day}", facultyId=fid, day=day)
            remaining_capacity[fid].append(ceiling-sum(pinned.values()))
            loads.append(load)
            def both(a,b):
                indicator = model.new_bool_var("")
                model.add(indicator <= a)
                model.add(indicator <= b)
                model.add(indicator >= a+b-1)
                return indicator
            pair = both(busy.get(4,0),busy.get(5,0))
            forced = both(pinned.get(4,0),pinned.get(5,0))
            pairs.append(pair)
            fixed_pairs += forced
            for rule_index, rule in enumerate(cfg.get("additionalP45Blocks",[])):
                if fid not in rule["facultyIds"] or rule["day"] != day or sections.get(rule["sectionId"],{}).get("semester") != rule["semester"]:
                    continue
                cells = []
                for p in (4,5):
                    xs = [x for x,d,start,length,rows in decode if d == day and start <= p < start+length and any(r["sectionId"] == rule["sectionId"] and fid in teachers(r) for r in rows)]
                    xs += [x for x,r in pin_decode if r["day"] == day and r["sectionId"] == rule["sectionId"] and fid in teachers(r) and p in span(r)]
                    if any(r["sectionId"] == rule["sectionId"] and r["day"] == day and fid in teachers(r) and p in span(r) for r in previous):
                        xs.append(1)
                    occupied = model.new_bool_var("")
                    model.add_max_equality(occupied,xs or [0])
                    cells.append(occupied)
                recipient = both(*cells)
                extra_pair_recipients[rule_index].append(recipient)
                extra_pairs.append(both(recipient,1-forced))
            approved = []
            period_exceptions = []
            for rule in cfg.get("teacherPeriodExceptions",[]):
                if rule["facultyId"] != fid or rule["day"] != day or sections.get(rule["sectionId"],{}).get("semester") != rule["semester"]:
                    continue
                xs = [x for x,d,start,length,rows in decode if d == day and any(r["sectionId"] == rule["sectionId"] and fid in teachers(r) for r in rows)]
                xs += [x for x,r in pin_decode if r["day"] == day and r["sectionId"] == rule["sectionId"] and fid in teachers(r)]
                active = model.new_bool_var("")
                model.add_max_equality(active,xs or [0])
                period_exceptions.append((rule,active))
            for sec in {s for s,c in demand if year(s) == "4"}:
                # A permitted morning teaching block need not repeat one subject.
                triple = model.new_bool_var("")
                model.add_min_equality(triple,[sum(fourth_section_cells[fid,sec,day,period]) for period in (1,2,3)])
                approved.append((1,triple))
            for sec,course in demand:
                if year(sec) != "4":
                    continue
                for start in (4,5):
                    triple = model.new_bool_var("")
                    model.add_min_equality(triple,[sum(fourth_cells[fid,sec,course,day,p]) for p in range(start,start+3)])
                    approved.append((start,triple))
            for p in (3,6):
                exception = sum(x for start,x in approved if p == 6 and start == 4)
                exception += sum(x for rule,x in period_exceptions if rule["rule"] == "P4_P5_REST" and p in rule["periods"])
                require(model.add(pair + busy.get(p,0) <= 1 + both(forced,pinned.get(p,0)) + exception), f"P4/P5 rest requirement for {fid} on {day}, P{p}", facultyId=fid, day=day, period=p)
            limit = cfg.get("maxConsecutiveTheoryPeriods") or 3
            for start in grid:
                window = list(range(start,start+limit+1))
                if any(p not in grid for p in window):
                    continue
                if any(grid[p].get("end") != grid[p+1].get("start") for p in window[:-1]):
                    continue
                exempt = model.new_bool_var("")
                model.add_max_equality(exempt, atomic[fid,day,start,window[-1]] or [0])
                pinned_window = model.new_bool_var("")
                model.add_min_equality(pinned_window,[pinned[p] for p in window])
                approved_window = sum(x for start,x in approved if start == window[0] and len(window)==3)
                approved_window += sum(x for rule,x in period_exceptions if rule["rule"] == "CONTINUOUS" and sorted(rule["periods"]) == window)
                if cfg.get("allowFourthYearP6BeforePinnedLab", False) and window == [6,7,8]:
                    lab_tail = model.new_bool_var("")
                    model.add_max_equality(lab_tail, [x for x,row in pin_decode if fid in teachers(row) and row["day"] == day and row["blockType"] == "LAB" and row["startPeriod"] == 7 and row["endPeriod"] == 8] or [0])
                    fourth_p6 = sum(sum(xs) for (f,sec,course,d,p),xs in fourth_cells.items() if f == fid and d == day and p == 6)
                    approved_window += both(lab_tail,fourth_p6)
                require(model.add(sum(busy[p] for p in window) <= limit+exempt+pinned_window+approved_window), f"Continuous teaching limit for {fid} on {day}, periods {window}", facultyId=fid, day=day)
            # Convex cost makes moving one period from a heavy day to a lighter day valuable.
            square = model.new_int_var(0,cap*cap,"")
            model.add_multiplication_equality(square,[load,load])
            balance.append(square)
        allowed_pairs = model.new_int_var(1,len(days),"")
        model.add_max_equality(allowed_pairs,[1,fixed_pairs])
        require(model.add(sum(pairs) <= allowed_pairs+sum(extra_pairs)), f"At most one unpinned P4/P5 day for {fid}", facultyId=fid)
        exceptions.extend(pairs)

    for recipients in extra_pair_recipients.values():
        model.add(sum(recipients) <= 1)

    changed = []
    teacher_demand = defaultdict(list)
    if course_staff:
        for (sec,course), candidates in course_staff.items():
            selected = []
            for fid, literals in candidates.items():
                used = model.new_bool_var("")
                model.add_max_equality(used,literals)
                selected.append(used)
                teacher_demand[fid].append(demand[sec,course]*used)
                if data.get("originalFaculty") and fid not in data["originalFaculty"].get(sec+"|"+course,[]):
                    changed.append(used)
            model.add(sum(selected) == 1)
    for fid, terms in teacher_demand.items():
        model.add(sum(terms) <= sum(remaining_capacity[fid]))
    fourth = {}
    for fid in faculty:
        if fid in data.get("priorFourthYearFaculty",[]):
            fourth[fid] = model.new_constant(1)
        else:
            fourth[fid] = model.new_bool_var("")
            model.add_max_equality(fourth[fid], selected_fourth[fid] or [0])
    excess_by_section = defaultdict(list)
    for (sec,course), count in demand.items():
        week = section_days(sec)
        loads = {}
        total = count
        for day in week:
            pinned_blocks = sum(1 for r in fixed if r["sectionId"] == sec and r["courseId"] == course and r["day"] == day and r["blockType"] == "THEORY" and r["endPeriod"] > r["startPeriod"])
            model.add(sum(theory_blocks[sec,course,day]) + pinned_blocks <= max(1,pinned_blocks))
            cells = {p:sum(by_course[sec,course,day,p]) + theory_fixed[sec,course,day,p] for p in grid}
            total += sum(theory_fixed[sec,course,day,p] for p in grid)
            loads[day] = sum(cells.values())
            for p in grid:
                if year(sec) == "4" and p+1 in grid and not (theory_fixed[sec,course,day,p] and theory_fixed[sec,course,day,p+1]):
                    adjacent = model.new_bool_var("")
                    model.add_min_equality(adjacent,[cells[p],cells[p+1]])
                    theory_adjacencies.append(adjacent)
                if not (year(sec) == "4" and p in (1,2,3,4,5,6,7)) and p+1 in grid and not (theory_fixed[sec,course,day,p] and theory_fixed[sec,course,day,p+1]):
                    require(model.add(cells[p] + cells[p+1] <= 1 + sum(theory_internal[sec,course,day,p])), f"Repeated subject adjacency for {sec}, {course} on {day} P{p}", sectionId=sec,courseId=course,day=day)
            if year(sec) == "4" and all(p in grid for p in (1,2,3)) and not all(theory_fixed[sec,course,day,p] for p in (1,2,3)):
                triple = model.new_bool_var("")
                model.add_min_equality(triple,[cells[p] for p in (1,2,3)])
                morning_triples.append(triple)
                model.add(triple == 0)
        if year(sec) == "4":
            for day in week:
                for window in ((1,2,3),(4,5,6),(5,6,7),(6,7,8)):
                    if all(p in grid for p in window):
                        pinned_count = sum(theory_fixed[sec,course,day,p] for p in window)
                        model.add(sum(sum(by_course[sec,course,day,p]) + theory_fixed[sec,course,day,p] for p in window) <= max(2,pinned_count))
        if year(sec) == "4" and all(p in grid for p in (4,5,6,7)):
            for day in week:
                model.add(sum(sum(by_course[sec,course,day,p]) + theory_fixed[sec,course,day,p] for p in (4,5,6,7)) <= 3)
        for p in grid:
            pinned = sum(theory_fixed[sec,course,d,p] for d in week)
            model.add(sum(sum(by_course[sec,course,d,p]) for d in week) + pinned <= max(2,pinned))
        if (sec,course) not in cores:
            for day in week:
                pins = sum(theory_fixed[sec,course,day,p] for p in grid)
                cap = max(course_block[sec,course],max(4,ceil(total/len(week))) if year(sec) == "4" or len(week)<=2 else max(2,ceil(total/len(week))))
                require(model.add(loads[day] <= max(cap,pins)), f"Daily subject limit for {sec}, {course} on {day}", sectionId=sec,courseId=course,day=day)
            continue
        ordinary = []
        for fid,xs in course_staff[sec,course].items():
            used = model.new_bool_var("")
            model.add_max_equality(used,xs)
            regular = model.new_bool_var("")
            model.add(regular <= used)
            model.add(regular + fourth[fid] <= 1)
            model.add(regular >= used-fourth[fid])
            ordinary.append(regular)
        regular = model.new_bool_var("")
        if year(sec) == "3":
            model.add_max_equality(regular, ordinary or [1])
        else:
            model.add(regular == 1)
        open_days = [d for d in week if len(pinned_section[sec,d])<len(grid) or any(theory_fixed[sec,course,d,p] for p in grid)]
        later = [d for d in open_days if d in ("WED","THU","FRI")]
        spread_override = next((r for r in cfg.get("theorySpreadOverrides",[]) if r["sectionId"] == sec and r["subjectId"] == course and r["semester"] == sections[sec].get("semester")), {})
        course_excess = []
        for day in week:
            pins = sum(theory_fixed[sec,course,day,p] for p in grid)
            cap = max(pins, course_block[sec,course], ceil(total/max(1,len(week))))
            excess = model.new_int_var(0,len(grid),"")
            course_excess.append(excess)
            if day in spread_override.get("excludedDays",[]):
                model.add(loads[day] == pins)
            model.add(loads[day] <= cap+excess).only_enforce_if(regular)
            override_cap = ceil(total/max(1,len(later))) if day in later else 1
            model.add(loads[day] <= max(pins,override_cap)).only_enforce_if(regular.Not())
            if day in ("MON","TUE"):
                cost = model.new_int_var(0,len(grid),"")
                model.add(cost == loads[day]).only_enforce_if(regular.Not())
                model.add(cost == 0).only_enforce_if(regular)
                early.append(cost)
        unapproved_excess = model.new_int_var(0,len(grid)*len(week),"")
        spread_plan = next((r for r in cfg.get("coreSpreadPlans",[]) if r["sectionId"] == sec and r["semester"] == sections[sec].get("semester")), None)
        approved_repeats = spread_plan["weeklyRepeatsBySubject"].get(course,0) if spread_plan is not None else spread_override.get("maxWeeklyRepeats",0)
        model.add_max_equality(unapproved_excess,[0,sum(course_excess)-approved_repeats])
        excess_by_section[sec].append(unapproved_excess)
        for day in week:
            deviation = model.new_int_var(0,len(grid)**2,"")
            daily = model.new_int_var(0,len(grid),"")
            model.add(daily==loads[day])
            model.add_multiplication_equality(deviation,[daily,daily])
            balance.append(deviation)

    for sec, excess in excess_by_section.items():
        planned = any(r["sectionId"] == sec and r["semester"] == sections[sec].get("semester") for r in cfg.get("coreSpreadPlans",[]))
        require(model.add(sum(excess) <= (0 if planned else data.get("forcedCoreRepeats",{}).get(sec,0))), f"Core subject daily spread for {sec}", sectionId=sec)

    for sec, rule in cfg.get("sectionExtraDays",{}).items():
        if sec not in sections or rule.get("semester") != sections[sec].get("semester"):
            continue
        terms = [x*length for x,day,start,length,rows in decode if day == rule["day"] and any(r["sectionId"] == sec for r in rows)]
        model.add(sum(terms) <= rule["maxPeriods"])

    # Approved fourth-year blocks are exceptions to minimize, not a preferred layout.
    model.minimize(10000000*sum(required_limits) + 1000000*sum(changed) + 1000000*sum(morning_triples) + 10000*sum(theory_adjacencies) + 50*sum(balance) + 15*sum(exceptions) + 20*sum(early))
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = max(0.01,data.get("options",{}).get("deadlineMs",45000)/1000)
    solver.parameters.num_search_workers = 8
    if data.get("hintAssignments"):
        hints = {(r["sectionId"],r["courseId"],r["day"],r["startPeriod"],r["facultyId"]) for r in data["hintAssignments"]}
        for x, day, start, length, rows in decode:
            model.add_hint(x,int(all((r["sectionId"],r["courseId"],day,start,r["facultyId"]) in hints for r in rows)))
        solver.parameters.repair_hint = True
        solver.parameters.hint_conflict_limit = 100000
    solve_started = time.monotonic()
    status = solver.solve(model)
    if status == cp_model.INFEASIBLE and assumptions:
        model.clear_objective()
        diagnostic = cp_model.CpSolver()
        diagnostic.parameters.num_search_workers = 1
        diagnostic.parameters.max_time_in_seconds = 10
        if diagnostic.solve(model) == cp_model.INFEASIBLE:
            core = diagnostic.sufficient_assumptions_for_infeasibility()
            conflicts = [assumptions[i] for i in core if i in assumptions]
            if conflicts:
                for conflict in conflicts:
                    fid = conflict.get("facultyId")
                    if fid and fid in faculty:
                        conflict["message"] = conflict["message"].replace(fid, faculty[fid].get("name",fid) + " (" + fid + ")")
                result = failure("Existing pins and allocations conflict with the listed scheduling rules.", True)
                result["conflicts"] = [dict(type="NO_FEASIBLE_SOLUTION",message="These rules cannot all hold with the existing pins and allocations.")] + conflicts
                return result
    if status not in (cp_model.FEASIBLE,cp_model.OPTIMAL):
        result = failure("Department CP-SAT returned " + solver.status_name(status) + " with department pins fixed.", status==cp_model.INFEASIBLE)
        result["solverStatus"] = solver.status_name(status)
        result["budgetExceeded"] = status == cp_model.UNKNOWN
        return result
    assignments=[row for x,row in pin_decode if solver.value(x)]
    for x,day,start,length,rows in decode:
        if solver.value(x):
            assignments.extend(dict(r,day=day,startPeriod=start,endPeriod=start+length-1) for r in rows)
    return dict(solverStatus=solver.status_name(status), solveTimeMs=int((time.monotonic()-solve_started)*1000), status="GREEN", assignments=assignments,unscheduled=[],conflicts=[], fourthYearDailyCaps={key:solver.value(value) for key,value in daily_caps.items()}, objective=solver.objective_value, optimal=status==cp_model.OPTIMAL)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    with open(args.input,encoding="utf-8") as source:
        result = solve(json.load(source))
    with open(args.output,"w",encoding="utf-8") as target:
        json.dump(result,target)
