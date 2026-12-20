#!/usr/bin/env python3
"""writers — the program writers' trial (build 17). Saves nothing: every call
goes through metcon-dry-run, which writes to no table.

For one member it runs what a build runs, in order:
  the plan, week 1's metcons, week 1, week 2's metcons, week 2,
and then the day writer on days you name. Each AI answer is kept in a file.

  COACH_SUITE_URL     the project URL (https://<ref>.supabase.co)
  COACH_SUITE_KEY     a service-role key (Authorization: Bearer)
  COACH_SUITE_APIKEY  optional apikey header (defaults to COACH_SUITE_KEY)

  writers.py --member <id> --out <dir> [--day "<week>:<day>:<request>"]... [--max-requests 20]

This script judges nothing by opinion. It checks sums and counts requests:
  - every barbell weight equals its percentage of the saved max, rounded to
    the nearest 5 lb / 2.5 kg (the app's own rule, lift-loads.ts barbellLoad);
  - no barbell carries a weight without a lift and a percentage;
  - every metcon that is not intervals or an EMOM states its clock or time cap;
  - on a changed day, which movements kept their written line exactly.
It stops before making more requests than --max-requests. One request is at
most two AI calls (a send-back or a retry inside the server).
"""
import argparse, json, os, sys, time, urllib.request

URL = os.environ.get("COACH_SUITE_URL", "").rstrip("/")
KEY = os.environ.get("COACH_SUITE_KEY", "")
APIKEY = os.environ.get("COACH_SUITE_APIKEY", KEY)
REQUESTS = 0
MAX_REQUESTS = 20


def call(body, out_dir, name):
    """One request, never repeated: a failure is reported, not retried."""
    global REQUESTS
    if REQUESTS >= MAX_REQUESTS:
        sys.exit(f"stopped: {REQUESTS} requests made, the limit is {MAX_REQUESTS}")
    REQUESTS += 1
    req = urllib.request.Request(
        URL + "/functions/v1/metcon-dry-run", data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + KEY, "apikey": APIKEY, "Content-Type": "application/json"})
    started = time.time()
    try:
        r = json.load(urllib.request.urlopen(req, timeout=400))
    except Exception as e:
        r = {"error": str(e)}
        try:
            r["body"] = e.read().decode()[:600]
        except Exception:
            pass
    json.dump(r, open(os.path.join(out_dir, name + ".json"), "w"), indent=1)
    print(f"  {name}: {round(time.time() - started)}s" + (f"  ERROR {r['error']} {r.get('body', '')}" if r.get("error") else ""), flush=True)
    return r


def expected_weight(mx, pct, units):
    step = 2.5 if units == "kg" else 5
    # Halves round UP, as the app's Math.round does (62.5 lb -> 65). Python's
    # own round() sends a half to the even number and would say 60.
    import math
    n = math.floor(mx * pct / 100 / step + 0.5) * step
    return int(n) if n == int(n) else n


def check_movements(where, movements, lifts, units, found):
    for m in movements or []:
        name = m.get("movement")
        # The lift a percentage is of: the one named, else the lift the movement
        # counts toward (written-loads.ts loadLiftOf; rows saved before build 17 name none).
        lift, pct, weight = m.get("load_lift") or m.get("counts_toward"), m.get("target_pct_1rm"), m.get("weight")
        if m.get("on_barbell") is False:
            continue
        if lift and pct:
            mx = lifts.get(lift)
            if isinstance(mx, (int, float)) and mx > 0:
                want = expected_weight(mx, pct, units)
                found["barbell_weights_checked"] += 1
                if weight != want:
                    found["wrong_weights"].append(f"{where} {name}: {pct}% of {lift} {mx} should be {want}, written {weight}")
            elif weight is not None:
                found["wrong_weights"].append(f"{where} {name}: no {lift} max on the profile, yet a weight {weight} is written")
            else:
                found["no_max_no_weight"] += 1
        elif m.get("on_barbell") is True and weight is not None:
            found["wrong_weights"].append(f"{where} {name}: a barbell weight {weight} with no lift and percentage")


def check_week(label, wk, pieces, lifts, units, found):
    for d in (wk or {}).get("days") or []:
        for b in d.get("blocks") or []:
            check_movements(f"{label} day {d.get('day_num')} {b.get('block_type')}", b.get("movements"), lifts, units, found)
    for p in pieces or []:
        fmt = (p.get("scheme_format") or {}).get("format") or p.get("format") or ""
        # The form check's own rule (form-check.ts): a piece is bounded by a
        # stated clock or cap, or by being intervals or an EMOM.
        if fmt not in ("intervals", "emom"):
            found["pieces_needing_a_clock_or_cap"] += 1
            if not p.get("time_cap_seconds"):
                found["pieces_without_one"].append(f"{label} day {p.get('day_num')}")


def main():
    global MAX_REQUESTS
    ap = argparse.ArgumentParser()
    ap.add_argument("--member", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--day", action="append", default=[], help='"<week>:<day>:<request>"')
    ap.add_argument("--max-requests", type=int, default=20)
    a = ap.parse_args()
    if not URL or not KEY:
        sys.exit("set COACH_SUITE_URL and COACH_SUITE_KEY")
    MAX_REQUESTS = a.max_requests
    out = os.path.join(a.out, a.member[:8])
    os.makedirs(out, exist_ok=True)
    base = {"user_id": a.member}
    found = {"member": a.member[:8], "barbell_weights_checked": 0, "wrong_weights": [], "no_max_no_weight": 0,
             "load_problems_from_the_server": [], "form_problems_left": [], "pieces_needing_a_clock_or_cap": 0,
             "pieces_without_one": [], "day_changes": [], "errors": []}
    print("member", a.member[:8], flush=True)

    # The plan: one call, and one send-back on a miss, as a build makes.
    plan = call({**base, "step": "plan"}, out, "1_plan")
    if not plan.get("error"):
        back = plan.get("hard_failures") or ([plan["counts"]] if plan.get("counts") and plan["counts"].get("passed") is False else [])
        if back:
            again = call({**base, "step": "plan", "retry_failures": back}, out, "1_plan_sent_back")
            if again.get("skeleton") and again.get("hard_passed"):
                plan = again
    if plan.get("error") or not plan.get("skeleton"):
        found["errors"].append("plan: " + str(plan.get("error")))
    else:
        skeleton, pieces_so_far, weeks_so_far = plan["skeleton"], [], []
        for week in (1, 2):
            comp = call({**base, "step": "compose", "skeleton": skeleton, "week": week, "prior_pieces": pieces_so_far}, out, f"{week + 1}a_week{week}_metcons")
            if comp.get("error"):
                found["errors"].append(f"week {week} metcons: {comp['error']}")
                break
            pieces = comp.get("pieces") or []
            wr = call({**base, "step": "write", "skeleton": skeleton, "week": week, "pieces": pieces, "prior_weeks": weeks_so_far}, out, f"{week + 1}b_week{week}")
            # A build sends the week back once with what could not be saved.
            if not wr.get("error") and wr.get("would_be_sent_back_with"):
                wr2 = call({**base, "step": "write", "skeleton": skeleton, "week": week, "pieces": pieces, "prior_weeks": weeks_so_far,
                            "send_back": {"problems": wr["would_be_sent_back_with"], "as_written": wr["week_written"]}}, out, f"{week + 1}c_week{week}_sent_back")
                if not wr2.get("error"):
                    wr = wr2
            if wr.get("error"):
                found["errors"].append(f"week {week}: {wr['error']}")
                break
            lifts, units = wr.get("lifts") or {}, wr.get("units")
            check_week(f"week {week}", wr.get("week_written"), pieces, lifts, units, found)
            found["load_problems_from_the_server"] += [f"week {week}: {p}" for p in wr.get("load_problems") or []]
            found["form_problems_left"] += [f"week {week}: {p}" for p in wr.get("would_be_sent_back_with") or []]
            pieces_so_far += pieces
            weeks_so_far.append(wr["week_written"])

    # The day writer, on the member's own saved days.
    for n, spec in enumerate(a.day, 1):
        week, day, request = spec.split(":", 2)
        r = call({**base, "step": "day", "week": int(week), "day": int(day), "request": request}, out, f"day_{n}_w{week}d{day}")
        entry = {"where": f"week {week} day {day}", "request": request, "error": r.get("error"), "nothing_changed": r.get("nothing"),
                 "load_problems": r.get("load_problems") or [], "blocks": []}
        for c in r.get("changed") or []:
            was, now = c.get("was") or [], c.get("now") or []
            entry["blocks"].append({"block": c.get("where"), "was": was, "now": now, "kept_exactly": [x for x in was if x in now]})
            check_movements(f"week {week} day {day} {c.get('where')} (changed)", [m for m in (c.get("block") or {}).get("movements") or []
                                                                                   if not any((m.get("movement") or "") in k for k in entry["blocks"][-1]["kept_exactly"])],
                            r.get("lifts") or {}, r.get("units"), found)
        found["day_changes"].append(entry)

    found["requests_made"] = REQUESTS
    json.dump(found, open(os.path.join(out, "summary.json"), "w"), indent=1)
    print(json.dumps(found, indent=1))


if __name__ == "__main__":
    main()
