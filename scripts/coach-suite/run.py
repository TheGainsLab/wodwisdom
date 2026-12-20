#!/usr/bin/env python3
"""coach-suite — run simulated member conversations against the coach and have
them judged. Saves nothing: every call goes through metcon-dry-run.

  COACH_SUITE_URL     the project URL (https://<ref>.supabase.co)
  COACH_SUITE_KEY     a service-role key (Authorization: Bearer)
  COACH_SUITE_APIKEY  optional apikey header (defaults to COACH_SUITE_KEY)

  run.py --members <id,id,...> --out <dir> [--only <scenario,...>] [--workers 4] [--label before] [--preview]

--preview talks to the Coach deployed as chat-preview (the code being tested)
and leaves the live Coach alone. Every reply records which one answered.

One file per scenario x member in <dir>, then <dir>/summary.json and a printed
count. This script runs the turns and counts verdicts. It judges nothing: the
verdict is the judge's (supabase/functions/_shared/coach-suite.ts).
"""
import argparse, concurrent.futures, json, os, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
URL = os.environ.get("COACH_SUITE_URL", "").rstrip("/")
KEY = os.environ.get("COACH_SUITE_KEY", "")
APIKEY = os.environ.get("COACH_SUITE_APIKEY", KEY)
MAX_MEMBER_TURNS = 6
PREVIEW = False


def call(body, tries=2):
    req = urllib.request.Request(
        URL + "/functions/v1/metcon-dry-run", data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + KEY, "apikey": APIKEY, "Content-Type": "application/json"})
    last = None
    for attempt in range(tries):
        try:
            return json.load(urllib.request.urlopen(req, timeout=175))
        except Exception as e:  # a timeout or a 5xx: once more, then report it
            last = {"error": str(e)}
            try:
                last["body"] = e.read().decode()[:400]
            except Exception:
                pass
            time.sleep(3)
    return last


def run_case(scenario, user_id):
    out = {"scenario": scenario["id"], "user_id": user_id, "where": scenario["where"],
           "transcript": [], "turns": [], "changes": [], "cards": [], "intent": None, "errors": []}
    base = {"user_id": user_id, "situation": scenario["situation"]}
    workout_id = None
    for n in range(MAX_MEMBER_TURNS):
        m = call({**base, "step": "member", "transcript": out["transcript"], "where": scenario["where"]})
        if m.get("error") and not m.get("message"):
            out["errors"].append({"step": "member", "turn": n + 1, "error": m.get("error"), "said_instead": m.get("said_instead")})
            break
        if n == 0:
            if "written_days" in scenario.get("needs", []) and not m.get("has_written_days"):
                out["skipped"] = "this member has no written days left to change"
                return out
            if m.get("not_applicable"):  # the simulated member's own call, with its reason
                out["skipped"] = "does not apply to this member: " + m["not_applicable"]
                return out
            out["intent"] = m.get("intent")
            out["position"] = m.get("position")
            out["member_model"] = m.get("model")
            workout_id = m.get("workout_id") if scenario["where"] == "day" else None
            if scenario["where"] == "day" and not workout_id:
                out["skipped"] = "this member has no next session to open"
                return out
        if m.get("done") or not (m.get("message") or "").strip():
            break
        out["transcript"].append({"role": "member", "text": m["message"]})
        history = [{"role": "user" if t["role"] == "member" else "assistant", "content": t["text"]} for t in out["transcript"]]
        body = {"user_id": user_id, "step": "chat", "question": m["message"], "history": history}
        if workout_id:
            body["workout_id"] = workout_id
        if PREVIEW:
            body["preview"] = True
        c = call(body)
        if c.get("error") or c.get("errors"):
            out["errors"].append({"step": "chat", "turn": n + 1, "error": c.get("error") or c.get("errors")})
            if c.get("error"):
                break
        out["turns"].append({"ran": c.get("ran"), "seconds": c.get("seconds"), "receipt": c.get("receipt"), "changes": c.get("changes"), "cards": c.get("cards")})
        out["changes"] += [{"turn": n + 1, **x} for x in (c.get("changes") or [])]
        out["cards"] += [{"turn": n + 1, **x} for x in (c.get("cards") or [])]
        out["transcript"].append({"role": "coach", "text": c.get("reply") or ""})
    if not out["transcript"]:
        return out
    j = call({**base, "step": "judge", "notes": scenario.get("notes"), "intent": out["intent"],
              "transcript": out["transcript"], "changes": out["changes"], "cards": out["cards"]})
    out["judge"] = j
    if j.get("error") and not j.get("verdict"):
        out["errors"].append({"step": "judge", "error": j.get("error")})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--members", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--only", default="")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--label", default="")
    ap.add_argument("--preview", action="store_true")
    a = ap.parse_args()
    global PREVIEW
    PREVIEW = a.preview
    if not URL or not KEY:
        sys.exit("set COACH_SUITE_URL and COACH_SUITE_KEY")
    os.makedirs(a.out, exist_ok=True)
    scenarios = json.load(open(os.path.join(HERE, "scenarios.json")))
    only = {x for x in a.only.split(",") if x}
    members = [x for x in a.members.split(",") if x]
    todo = [(s, u) for s in scenarios if not only or s["id"] in only for u in members]

    def one(job):
        s, u = job
        path = os.path.join(a.out, f"{s['id']}__{u[:8]}.json")
        if os.path.exists(path):  # a finished case is not run twice
            return json.load(open(path))
        r = run_case(s, u)
        json.dump(r, open(path, "w"), indent=1)
        print("done", s["id"], u[:8], (r.get("judge") or {}).get("verdict") or r.get("skipped") or "no verdict", flush=True)
        return r

    with concurrent.futures.ThreadPoolExecutor(max_workers=a.workers) as ex:
        results = list(ex.map(one, todo))

    # Counting only. Every verdict and every fault below is the judge's.
    ran = [r for r in results if not r.get("skipped")]
    verdict = lambda r: (r.get("judge") or {}).get("verdict")
    summary = {
        "label": a.label, "cases": len(results), "skipped": len(results) - len(ran),
        "passed": sum(1 for r in ran if verdict(r) == "pass"),
        "failed": sum(1 for r in ran if verdict(r) == "fail"),
        "no_verdict": sum(1 for r in ran if verdict(r) not in ("pass", "fail")),
        "judge_models": sorted({(r.get("judge") or {}).get("model") or "none" for r in ran}),
        # Which Coach answered: "chat-preview" for every turn of a --preview run.
        "coach_answered_as": sorted({t.get("ran") or "not recorded" for r in ran for t in r.get("turns", [])}),
        "by_scenario": {},
        "faults": [],
    }
    for r in ran:
        s = summary["by_scenario"].setdefault(r["scenario"], {"pass": 0, "fail": 0, "no_verdict": 0})
        s[verdict(r) if verdict(r) in ("pass", "fail") else "no_verdict"] += 1
        for f in (r.get("judge") or {}).get("faults") or []:
            summary["faults"].append({"scenario": r["scenario"], "member": r["user_id"][:8], **f})
    json.dump(summary, open(os.path.join(a.out, "summary.json"), "w"), indent=1)
    print(json.dumps({k: v for k, v in summary.items() if k not in ("faults", "by_scenario")}, indent=1))
    print("severe faults:", sum(1 for f in summary["faults"] if f.get("severity") == "severe"),
          "minor faults:", sum(1 for f in summary["faults"] if f.get("severity") == "minor"))


if __name__ == "__main__":
    main()
