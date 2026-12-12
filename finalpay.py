#!/usr/bin/env python3
"""finalpay — when the last paycheck is due, and what a late one costs.

No dependencies, Python 3.8+. One job, the one an employer or an HR desk does
every time someone leaves:

    a last day + a state + how the job ended  ->  the date the check had to be
    in the person's hands under that state's rule, whether it is late, the
    accrued vacation the state makes you pay, and the waiting-time exposure that
    has been building since.

It also prints the federal clocks that start on the same day: COBRA notice,
401(k) deposit, the final 941 and the W-2.

    python3 finalpay.py --state CA --last-day 2026-12-12 --sep involuntary
    python3 finalpay.py --state NY --last-day 2026-12-12 --sep quit_notice \
        --payday 2026-12-18 --freq biweekly --wages 2400 --hourly 30
    python3 finalpay.py --states
    python3 finalpay.py --rule CA --json
    python3 finalpay.py --records people.csv

The rule table (finalpay_rules.py) and the date arithmetic are the ones behind
https://exitdocket.pages.dev/ ; tests/test_finalpay.py pins them to that engine.
This is arithmetic on a rule table, not legal advice: check the citation in
`--rule` against the agency page before you rely on it.
"""

from __future__ import annotations

import argparse
import csv as csvlib
import datetime as dt
import json
import math
import sys
from typing import Dict, List, Optional, Sequence

from finalpay_rules import RULES, BY_CODE

VERSION = "1.0.0"

# Federal holidays, observed dates, 2025-2027. Used only for "business day"
# counts, which is how the states that count in business days mean it.
HOLIDAYS = {
    "2025-01-01", "2025-01-20", "2025-02-17", "2025-05-26", "2025-06-19",
    "2025-07-04", "2025-09-01", "2025-10-13", "2025-11-11", "2025-11-27", "2025-12-25",
    "2026-01-01", "2026-01-19", "2026-02-16", "2026-05-25", "2026-06-19",
    "2026-07-03", "2026-09-07", "2026-10-12", "2026-11-11", "2026-11-26", "2026-12-25",
    "2027-01-01", "2027-01-18", "2027-02-15", "2027-05-31", "2027-06-18",
    "2027-07-05", "2027-09-06", "2027-10-11", "2027-11-11", "2027-11-25", "2027-12-24",
}

CYCLE_DAYS = {"weekly": 7, "biweekly": 14, "semimonthly": 15, "monthly": 30}
SEPARATIONS = ["involuntary", "quit_notice", "quit_no_notice"]
SEPARATION_LABEL = {
    "involuntary": "Laid off or discharged",
    "quit_notice": "Resigned with notice",
    "quit_no_notice": "Resigned without notice",
}
PTO_TIER_LABEL = {
    "must": "Must be paid",
    "conditional": "Paid unless forfeited in writing",
    "policy": "Only if the policy promises it",
}


# --------------------------------------------------------------------- dates
def parse(iso_date: Optional[str]) -> Optional[dt.date]:
    if not iso_date or not isinstance(iso_date, str):
        return None
    try:
        return dt.date.fromisoformat(iso_date[:10])
    except ValueError:
        return None


def iso(d: Optional[dt.date]) -> str:
    return d.isoformat() if d else ""


def add_days(d: dt.date, n: int) -> dt.date:
    return d + dt.timedelta(days=n)


def diff_days(a: dt.date, b: dt.date) -> int:
    return (a - b).days


def is_weekend(d: dt.date) -> bool:
    return d.weekday() >= 5


def is_business_day(d: dt.date) -> bool:
    return not is_weekend(d) and iso(d) not in HOLIDAYS


def add_business_days(d: dt.date, n: int) -> dt.date:
    out, left = d, n
    while left > 0:
        out = add_days(out, 1)
        if is_business_day(out):
            left -= 1
    return out


# --------------------------------------------------------------------- rules
def rule_for(code: str) -> Optional[dict]:
    return BY_CODE.get((code or "").upper())


def states() -> List[dict]:
    return sorted(({"code": r["code"], "name": r["name"]} for r in RULES), key=lambda r: r["name"])


def clause(sep: str) -> str:
    if sep == "involuntary":
        return "fired"
    if sep == "quit_notice":
        return "quitNotice"
    return "quitNoNotice"


def deadline_rule(code: str, sep: str) -> Optional[dict]:
    r = rule_for(code)
    if not r:
        return None
    return r.get(clause(sep)) or {"k": "none"}


def rule_text(rule: Optional[dict]) -> str:
    """The sentence an employer reads — the same words the site uses."""
    if not rule:
        return ""
    k, n = rule.get("k"), rule.get("n")
    if k == "same_day":
        base = "On the last day of work"
    elif k == "next_business_day":
        base = "On the next business day"
    elif k == "hours":
        base = "Within %d hours of the last day" % n
    elif k == "calendar_days":
        base = "Within %d calendar days of the last day" % n
    elif k == "working_days":
        base = "Within %d business days of the last day" % n
    elif k == "next_payday":
        base = "On the next regular payday after the last day"
    elif k == "payday_gap":
        base = "On the first regular payday at least %d days after the last day" % n
    elif k == "payday_or_days":
        base = ("Within %d business days" % n if rule.get("working") else "Within %d days" % n) + \
            " or the next regular payday, whichever is earlier"
    elif k == "later_of_payday_or_days":
        base = "On the next regular payday or within %d days, whichever is later" % n
    elif k == "none":
        base = "No state deadline — the federal default is the next regular payday"
    else:
        base = "Next regular payday"
    if rule.get("alt"):
        base += ", " + rule["alt"]
    return base


def due_date(code: str, sep: str, last_day, payday=None, freq="biweekly") -> Optional[dt.date]:
    """The date the check had to be in the person's hands."""
    last = parse(last_day) if isinstance(last_day, str) else last_day
    rule = deadline_rule(code, sep)
    if not last or not rule:
        return None
    payday_d = parse(payday) if isinstance(payday, str) else payday
    cyc = CYCLE_DAYS.get(freq, 14)
    n = rule.get("n") or 0
    k = rule.get("k")

    if k == "same_day":
        return last
    if k == "next_business_day":
        return add_business_days(last, 1)
    if k == "hours":
        return add_days(last, math.ceil(n / 24.0))
    if k == "calendar_days":
        return add_days(last, n)
    if k == "working_days":
        return add_business_days(last, n)
    if k == "next_payday":
        return payday_d if (payday_d and diff_days(payday_d, last) >= 0) else add_business_days(last, 1)
    if k == "payday_gap":
        if not payday_d:
            return add_days(last, n)
        p = payday_d
        while diff_days(p, last) < n:
            p = add_days(p, cyc)
        return p
    if k == "payday_or_days":
        by_days = add_business_days(last, n) if rule.get("working") else add_days(last, n)
        if not payday_d or diff_days(payday_d, last) < 0:
            return by_days
        return payday_d if diff_days(payday_d, by_days) <= 0 else by_days
    if k == "later_of_payday_or_days":
        by_days = add_days(last, n)
        if not payday_d or diff_days(payday_d, last) < 0:
            return by_days
        return payday_d if diff_days(payday_d, by_days) >= 0 else by_days
    # none, and anything unknown: the federal default
    return payday_d if (payday_d and diff_days(payday_d, last) >= 0) else add_business_days(last, 1)


# ----------------------------------------------------------------------- PTO
def pto(code: str, hours, rate, policy_pays=None) -> dict:
    r = rule_for(code)
    tier = r["pto"] if r else "policy"
    h = max(0.0, _num(hours))
    rt = max(0.0, _num(rate))
    if tier == "must":
        required = True
    elif tier == "conditional":
        required = policy_pays is not False
    else:
        required = bool(policy_pays)
    return {
        "tier": tier,
        "tierLabel": PTO_TIER_LABEL.get(tier, PTO_TIER_LABEL["policy"]),
        "hours": h,
        "rate": rt,
        "required": required,
        "amount": round2(h * rt) if required else 0.0,
        "note": r["ptoNote"] if r else "",
    }


# ------------------------------------------------------------------- penalty
def penalty(code: str, wages, daily_wage, days_late) -> dict:
    """Only what the statute states as an amount that grows with time accrues.

    Damages that need a finding ("treble for a willful refusal") are reported as
    a ceiling, never added to the running exposure.
    """
    r = rule_for(code)
    p = (r or {}).get("pen") or {"kind": "none"}
    wages = max(0.0, _num(wages))
    daily = max(0.0, _num(daily_wage))
    days = max(0, int(math.floor(_num(days_late))))
    months = int(math.ceil(days / 30.0))
    out = {"kind": p.get("kind"), "accruing": 0.0, "claimMax": 0.0,
           "formula": "", "cap": "", "note": (r or {}).get("penNote", "")}

    kind = p.get("kind")
    if kind == "daily_wage":
        amt = daily * days
        if p.get("capDays"):
            amt = min(amt, daily * p["capDays"])
        if p.get("maxAmount"):
            amt = min(amt, p["maxAmount"])
        out["accruing"] = round2(amt)
        out["formula"] = "%s a day x %d day%s" % (_fmt(daily), days, "" if days == 1 else "s")
        if p.get("capDays"):
            out["cap"] = "capped at %d days" % p["capDays"]
        if p.get("maxAmount"):
            out["cap"] += (" and " if out["cap"] else "capped at ") + money(p["maxAmount"])
        if p.get("afterDemandDays"):
            out["cap"] += ("; " if out["cap"] else "") + \
                "starts once a written demand is %d days old" % p["afterDemandDays"]
    elif kind == "eight_hours_day":
        amt = daily * days
        if p.get("capDays"):
            amt = min(amt, daily * p["capDays"])
        out["accruing"] = round2(amt)
        out["formula"] = "8 hours of pay (%s) x %d day%s" % (_fmt(daily), days, "" if days == 1 else "s")
        if p.get("capDays"):
            out["cap"] = "capped at %d days" % p["capDays"]
    elif kind == "per_day_pct":
        raw = wages * p["pct"] * days
        cap_amt = wages * p["capMultiple"] if p.get("capMultiple") else float("inf")
        out["accruing"] = round2(min(raw, cap_amt))
        out["formula"] = "%s of the unpaid wages x %d day%s" % (_pct(p["pct"]), days, "" if days == 1 else "s")
        if p.get("capMultiple"):
            out["cap"] = "capped at %sx the wages" % _jsnum(p["capMultiple"])
    elif kind == "per_month_pct":
        out["accruing"] = round2(wages * p["pct"] * months)
        out["formula"] = "%s of the unpaid wages x %d month%s" % (
            _pct(p["pct"]), months, "" if months == 1 else "s")
    elif kind == "flat_pct":
        out["claimMax"] = round2(max(wages * p["pct"], p.get("minAmount", 0)))
        out["formula"] = "%s of the unpaid wages%s if a claim succeeds" % (
            _pct(p["pct"]), ", at least %s" % money(p["minAmount"]) if p.get("minAmount") else "")
        if p.get("afterDemandDays"):
            out["cap"] = "once a written demand is %d days old" % p["afterDemandDays"]
    elif kind == "lesser_amount":
        out["claimMax"] = round2(min(wages, p.get("maxAmount", 0)))
        out["formula"] = "the lesser of the unpaid wages and %s if a claim succeeds" % money(p.get("maxAmount", 0))
    elif kind == "multiple":
        out["claimMax"] = round2(wages * p["x"])
        out["formula"] = "up to %sx the unpaid wages if a claim succeeds" % _jsnum(p["x"])
        out["cap"] = "requires a willful or bad-faith finding" if p.get("willful") else ""
    else:
        out["formula"] = ""
    return out


# ---------------------------------------------------------------- checklist
def checklist(last_day, small_plan=True) -> List[dict]:
    """The federal clocks that start on the last day."""
    last = parse(last_day) if isinstance(last_day, str) else last_day
    if not last:
        return []
    y, q = last.year, (last.month - 1) // 3
    # Form 941 is due the last day of the month after the quarter closes
    due_month = q * 3 + 4            # Apr, Jul, Oct, Jan (0-based month index)
    q_due = dt.date(y + due_month // 12, due_month % 12 + 1, 1) - dt.timedelta(days=1)
    out = [
        {"key": "final_pay", "what": "Final paycheck", "date": "", "note": "The state deadline above."},
        {"key": "cobra", "what": "COBRA election notice", "date": iso(add_days(last, 44)),
         "note": "30 days for the employer to tell the plan, then 14 days for the administrator to send the notice."},
        {"key": "k401", "what": "Deposit the last 401(k) deferrals", "date": iso(add_business_days(last, 7)),
         "note": "DOL safe harbour for plans with fewer than 100 participants: 7 business days. Larger plans: as soon as the amounts can be segregated."},
        {"key": "final941", "what": "Final Form 941 for the quarter", "date": iso(q_due),
         "note": "The quarter the last day falls in; deposits were still due on the normal schedule."},
        {"key": "w2", "what": "Form W-2", "date": "%d-01-31" % (y + 1),
         "note": "Paper or electronic, for the year the wages were paid."},
    ]
    if small_plan is False:
        out[1]["note"] = "This plan covers 20 or more employees, so COBRA applies. " + out[1]["note"]
    else:
        out[1]["note"] = "Plans with fewer than 20 employees are outside COBRA — check your state mini-COBRA. " + out[1]["note"]
    return out


# ------------------------------------------------------------------ records
def employee(rec: dict, today: Optional[str] = None) -> dict:
    code = (rec.get("state") or "").upper()
    r = rule_for(code)
    last = parse(rec.get("lastDay"))
    today_d = parse(today) or dt.date.today()
    due = due_date(code, rec.get("sep"), rec.get("lastDay"), rec.get("payday"), rec.get("freq") or "biweekly")
    pto_info = pto(code, rec.get("ptoHours", 0), rec.get("ptoRate", 0), rec.get("ptoPolicyPays"))
    wages = max(0.0, _num(rec.get("finalWages", 0)))
    total_due = round2(wages + pto_info["amount"])
    paid = parse(rec.get("paidDay"))
    as_of = paid or today_d
    days_late = max(0, diff_days(as_of, due)) if due else 0
    daily = max(0.0, _num(rec.get("hourly", 0))) * max(0.0, _num(rec.get("hoursPerDay", 8)) or 8)
    pen = penalty(code, total_due, daily, days_late)
    days_until = diff_days(due, today_d) if due else None

    if paid:
        status = "paid_late" if days_late > 0 else "paid"
    elif days_late > 0:
        status = "overdue"
    elif days_until is not None and days_until <= 3:
        status = "due_soon"
    else:
        status = "open"

    needs_payday = bool(r and clause(rec.get("sep")) in r and
                        (r.get(clause(rec.get("sep"))) or {}).get("k") in
                        ("next_payday", "payday_gap", "payday_or_days", "later_of_payday_or_days", "none")
                        and not parse(rec.get("payday")))

    return {
        "id": rec.get("id", ""),
        "name": rec.get("name") or "Unnamed",
        "state": code,
        "stateName": r["name"] if r else code,
        "sep": rec.get("sep"),
        "sepLabel": SEPARATION_LABEL.get(rec.get("sep"), rec.get("sep")),
        "lastDay": rec.get("lastDay"),
        "payday": rec.get("payday") or "",
        "freq": rec.get("freq") or "biweekly",
        "hourly": _num(rec.get("hourly", 0)),
        "hoursPerDay": _num(rec.get("hoursPerDay", 8)) or 8,
        "finalWages": wages,
        "pto": pto_info,
        "totalDue": total_due,
        "due": iso(due),
        "ruleText": rule_text(deadline_rule(code, rec.get("sep"))),
        "rule": {"code": r["code"], "cite": r["cite"], "source": r["source"],
                 "checked": r["checked"], "notice": r.get("notice")} if r else None,
        "daysLate": days_late,
        "daysUntil": days_until,
        "status": status,
        "penalty": pen,
        "accruing": pen["accruing"],
        "claimMax": pen["claimMax"],
        "paydayNeeded": needs_payday,
        "paidDay": rec.get("paidDay") or "",
        "last": iso(last),
    }


def summary(records: Sequence[dict], today: Optional[str] = None) -> dict:
    rows = [employee(r, today) for r in (records or [])]
    s = {"rows": rows, "count": len(rows), "overdue": 0, "dueSoon": 0, "paid": 0,
         "wages": 0.0, "pto": 0.0, "due": 0.0, "accruing": 0.0, "claimMax": 0.0, "byState": {}}
    for r in rows:
        if r["status"] in ("overdue", "paid_late"):
            s["overdue"] += 1
        elif r["status"] == "due_soon":
            s["dueSoon"] += 1
        elif r["status"] == "paid":
            s["paid"] += 1
        s["wages"] += r["finalWages"]
        s["pto"] += r["pto"]["amount"]
        s["due"] += r["totalDue"]
        s["accruing"] += r["accruing"]
        s["claimMax"] += r["claimMax"]
        k = r["state"]
        st = s["byState"].setdefault(k, {"state": k, "count": 0, "due": 0.0, "accruing": 0.0})
        st["count"] += 1
        st["due"] += r["totalDue"]
        st["accruing"] += r["accruing"]
    for k in ("wages", "pto", "due", "accruing", "claimMax"):
        s[k] = round2(s[k])
    for st in s["byState"].values():
        st["due"] = round2(st["due"])
        st["accruing"] = round2(st["accruing"])
    return s


CSV_COLUMNS = ["Employee", "State", "Separation", "Last day", "Check due", "Days late",
               "Final wages", "PTO hours", "PTO payout", "Total due", "Accruing penalty",
               "Claim ceiling", "Paid on", "Status"]


def csv_rows(records, today=None) -> List[List[str]]:
    rows = [employee(r, today) for r in (records or [])]
    out = [CSV_COLUMNS]
    for r in rows:
        out.append([r["name"], r["state"], r["sepLabel"], r["lastDay"], r["due"], str(r["daysLate"]),
                    "%.2f" % r["finalWages"], _jsnum(r["pto"]["hours"]), "%.2f" % r["pto"]["amount"],
                    "%.2f" % r["totalDue"], "%.2f" % r["accruing"], "%.2f" % r["claimMax"],
                    r["paidDay"], r["status"]])
    return out


# -------------------------------------------------------------------- utils
def _num(v) -> float:
    """JavaScript Number(): a bad value is 0, not an exception."""
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if isinstance(v, (int, float)):
        n = float(v)
    elif v is None or v == "":
        return 0.0
    else:
        try:
            txt = str(v).strip()
            n = float("nan") if txt == "" else float(txt)
        except ValueError:
            return 0.0
    return n if math.isfinite(n) else 0.0


def jround(v: float) -> float:
    return math.floor(v + 0.5)


def round2(v) -> float:
    return jround(_num(v) * 100) / 100


def money(v) -> str:
    n = round2(v)
    return "$" + "{:,.2f}".format(n)


def _fmt(n) -> str:
    return "$" + ("%.2f" % round2(n))


def _jsnum(v) -> str:
    n = _num(v)
    if abs(n - round(n)) < 1e-12:
        return "%d" % int(round(n))
    return repr(float(n))


def _pct(n) -> str:
    v = round2(n * 100)
    txt = ("%.1f" % v) if (n * 100) < 10 else ("%.0f" % v)
    return txt.replace(".0", "") + "%"


STATUS_LABEL = {
    "open": "Open",
    "due_soon": "Due within 3 days",
    "overdue": "Overdue",
    "paid": "Paid on time",
    "paid_late": "Paid late",
}


# ------------------------------------------------------------------- render
def render(row: dict) -> str:
    lines = []
    lines.append("%s — %s" % (row["name"], row["stateName"]))
    lines.append("  last day      %s (%s)" % (row["lastDay"], row["sepLabel"]))
    if row["payday"]:
        lines.append("  next payday   %s, %s cycle" % (row["payday"], row["freq"]))
    lines.append("  rule          %s" % row["ruleText"])
    lines.append("  CHECK DUE     %s  (%s)" % (row["due"] or "—", STATUS_LABEL.get(row["status"], row["status"])))
    if row["daysLate"]:
        lines.append("  days late     %d" % row["daysLate"])
    elif row["daysUntil"] is not None and row["daysUntil"] >= 0:
        lines.append("  days left     %d" % row["daysUntil"])
    lines.append("  final wages   %s" % money(row["finalWages"]))
    lines.append("  PTO           %s h — %s (%s)" % (
        _jsnum(row["pto"]["hours"]), money(row["pto"]["amount"]),
        row["pto"]["tierLabel"] + ("" if row["pto"]["required"] else ", not required")))
    lines.append("  total due     %s" % money(row["totalDue"]))
    pen = row["penalty"]
    if pen["accruing"]:
        lines.append("  accruing      %s  (%s%s)" % (money(pen["accruing"]), pen["formula"],
                                                    "; " + pen["cap"] if pen["cap"] else ""))
    elif pen["claimMax"]:
        lines.append("  claim ceiling %s  (%s)" % (money(pen["claimMax"]), pen["formula"]))
    else:
        lines.append("  penalty       none that grows with time in the statute read")
    if pen["note"]:
        lines.append("                %s" % pen["note"])
    if row["rule"]:
        lines.append("  citation      %s — checked %s" % (row["rule"]["cite"], row["rule"]["checked"]))
        lines.append("                %s" % row["rule"]["source"])
    if row["paydayNeeded"]:
        lines.append("  ! this rule is counted from a regular payday and none was given — "
                     "pass --payday or the date falls back to the next business day")
    clocks = checklist(row["lastDay"])
    if clocks:
        lines.append("")
        lines.append("FEDERAL CLOCKS")
        for c in clocks:
            lines.append("  %-32s %-12s %s" % (c["what"], c["date"] or "—", c["note"]))
    return "\n".join(lines)


def render_table(records) -> str:
    head = "%-22s %-3s %-12s %-12s %-8s %5s %10s %12s" % (
        "Employee", "St", "Last day", "Check due", "Status", "Late", "Total due", "Accruing")
    out = [head, "-" * len(head)]
    for r in records:
        out.append("%-22s %-3s %-12s %-12s %-8s %5d %10s %12s" % (
            (r["name"] or "")[:22], r["state"], r["lastDay"] or "", r["due"] or "—",
            r["status"], r["daysLate"], money(r["totalDue"]),
            money(r["accruing"]) if r["accruing"] else "—"))
    return "\n".join(out)


def rule_card(code: str) -> str:
    r = rule_for(code)
    if not r:
        raise SystemExit("unknown state code %r — run --states for the list." % code)
    lines = ["%s (%s)" % (r["name"], r["code"]), "  cite    %s" % r["cite"],
             "  source  %s" % r["source"], "  checked %s" % r["checked"]]
    for sep in SEPARATIONS:
        rule = r.get(clause(sep)) or {"k": "none"}
        lines.append("  %-22s %s" % (SEPARATION_LABEL[sep] + ":", rule_text(rule)))
    lines.append("  PTO     %s" % PTO_TIER_LABEL[r["pto"]])
    lines.append("          %s" % r["ptoNote"])
    lines.append("  penalty %s" % r["pen"]["kind"])
    lines.append("          %s" % r["penNote"])
    if r.get("notice"):
        lines.append("  notice  %s" % r["notice"])
    return "\n".join(lines)


# ---------------------------------------------------------------------- CLI
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        prog="finalpay",
        description="When the final paycheck is due by state, and what a late one costs. No dependencies.")
    ap.add_argument("--state", "-s", help="two-letter state code (see --states)")
    ap.add_argument("--last-day", "-l", help="last day of work, YYYY-MM-DD")
    ap.add_argument("--sep", default="involuntary",
                    choices=SEPARATIONS, help="how the job ended (default involuntary)")
    ap.add_argument("--payday", help="the next regular payday, YYYY-MM-DD (rules counted from it need this)")
    ap.add_argument("--freq", default="biweekly", choices=sorted(CYCLE_DAYS), help="pay cycle")
    ap.add_argument("--wages", type=float, default=0, help="final wages still owed")
    ap.add_argument("--hourly", type=float, default=0, help="hourly rate (for a daily-wage penalty)")
    ap.add_argument("--hours-per-day", type=float, default=8, help="hours in a paid day (default 8)")
    ap.add_argument("--pto-hours", type=float, default=0, help="accrued, unused PTO hours")
    ap.add_argument("--pto-rate", type=float, default=0, help="the rate those hours pay at")
    ap.add_argument("--pto-policy", choices=["pays", "forfeits", "none"],
                    help="what the written policy says (needed where the state leaves it to the policy)")
    ap.add_argument("--paid", help="the day the check was actually paid, YYYY-MM-DD")
    ap.add_argument("--today", help="count lateness as of this day (default: today)")
    ap.add_argument("--records", help="CSV of people: name,state,sep,lastDay,payday,freq,wages,hourly,ptoHours,ptoRate,paid")
    ap.add_argument("--states", action="store_true", help="list the 51 jurisdictions")
    ap.add_argument("--rule", metavar="CODE", help="print one state's rule card")
    ap.add_argument("--csv", action="store_true", help="print the batch result as CSV")
    ap.add_argument("--json", action="store_true", help="print the result as JSON")
    ap.add_argument("--version", action="version", version="finalpay " + VERSION)
    args = ap.parse_args(argv)

    if args.states:
        for s in states():
            r = rule_for(s["code"])
            print("%s  %-14s fired: %-42s quit+notice: %s" % (
                s["code"], s["name"], rule_text(r["fired"]), rule_text(r["quitNotice"])))
        return 0

    if args.rule:
        card = rule_card(args.rule)
        if args.json:
            print(json.dumps(rule_for(args.rule), indent=2))
        else:
            print(card)
        return 0

    policy = {"pays": True, "forfeits": False, "none": None}.get(args.pto_policy)

    if args.records:
        with open(args.records, newline="", encoding="utf-8-sig") as fh:
            reader = csvlib.DictReader(fh)
            recs = []
            for raw in reader:
                recs.append({
                    "name": (raw.get("name") or raw.get("Employee") or "").strip(),
                    "state": (raw.get("state") or raw.get("State") or "").strip(),
                    "sep": (raw.get("sep") or raw.get("Separation") or "involuntary").strip().replace(" ", "_").lower(),
                    "lastDay": (raw.get("lastDay") or raw.get("Last day") or "").strip(),
                    "payday": (raw.get("payday") or raw.get("Payday") or "").strip(),
                    "freq": (raw.get("freq") or "biweekly").strip(),
                    "finalWages": raw.get("wages") or raw.get("Final wages") or 0,
                    "hourly": raw.get("hourly") or raw.get("Hourly") or 0,
                    "hoursPerDay": raw.get("hoursPerDay") or 8,
                    "ptoHours": raw.get("ptoHours") or raw.get("PTO hours") or 0,
                    "ptoRate": raw.get("ptoRate") or raw.get("PTO rate") or 0,
                    "ptoPolicyPays": policy if policy is not None else _truthy(raw.get("ptoPolicy")),
                    "paidDay": (raw.get("paid") or raw.get("Paid on") or "").strip(),
                })
        if not recs:
            raise SystemExit("no rows in %s" % args.records)
        s = summary(recs, args.today)
        if args.json:
            print(json.dumps(s, indent=2, default=str))
        elif args.csv:
            w = csvlib.writer(sys.stdout, lineterminator="\n")
            for row in csv_rows(recs, args.today):
                w.writerow(row)
        else:
            print(render_table(s["rows"]))
            print("\n%d people · %d overdue · %s due in total · %s accruing in penalties" % (
                s["count"], s["overdue"], money(s["due"]), money(s["accruing"])))
        return 0

    if not args.state or not args.last_day:
        ap.error("--state and --last-day are required (or use --records / --states / --rule)")

    rec = {"name": "Termination", "state": args.state, "sep": args.sep,
           "lastDay": args.last_day, "payday": args.payday or "", "freq": args.freq,
           "finalWages": args.wages, "hourly": args.hourly, "hoursPerDay": args.hours_per_day,
           "ptoHours": args.pto_hours, "ptoRate": args.pto_rate,
           "ptoPolicyPays": policy, "paidDay": args.paid or ""}
    if policy is None and rule_for(args.state) and rule_for(args.state)["pto"] == "policy":
        rec["ptoPolicyPays"] = None
    row = employee(rec, args.today)
    if args.json:
        print(json.dumps(row, indent=2, default=str))
    else:
        print(render(row))
    return 0


def _truthy(v) -> bool:
    return str(v).strip().lower() in ("1", "true", "yes", "y", "pays")


if __name__ == "__main__":
    sys.exit(main())
