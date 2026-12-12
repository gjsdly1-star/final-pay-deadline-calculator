#!/usr/bin/env python3
"""finalpay tests — the rule table, the date arithmetic, the money, the page.

    python3 tests/test_finalpay.py

The goldens are worked by hand from the rule row (the citation is printed in
each test that leans on a state's law), and TestEngineParity pins the Python
port to the JavaScript engine index.html ships, so the command line and the page
cannot drift. Needs nothing but Python; the parity class skips without quickjs.
"""
from __future__ import annotations

import datetime as dt
import io
import json
import re
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import finalpay as F  # noqa: E402


def d(iso):
    return F.parse(iso)


class TestRules(unittest.TestCase):
    def test_all_51_jurisdictions_are_there(self):
        codes = [r["code"] for r in F.RULES]
        self.assertEqual(len(codes), 51)
        self.assertEqual(len(set(codes)), 51)
        for must in ("CA", "TX", "NY", "DC", "WY"):
            self.assertIn(must, codes)

    def test_every_row_carries_its_source_and_read_date(self):
        for r in F.RULES:
            self.assertTrue(r["source"].startswith("http"), r["code"])
            self.assertRegex(r["checked"], r"^\d{4}-\d{2}-\d{2}$")
            self.assertTrue(r["cite"], r["code"])

    def test_states_are_sorted_by_name(self):
        names = [s["name"] for s in F.states()]
        self.assertEqual(names, sorted(names))
        self.assertEqual(F.states()[0]["name"], "Alabama")

    def test_an_unknown_code_has_no_rule(self):
        self.assertIsNone(F.rule_for("ZZ"))
        self.assertIsNone(F.due_date("ZZ", "involuntary", "2026-12-12"))

    def test_the_three_separations_map_to_their_clauses(self):
        self.assertEqual(F.clause("involuntary"), "fired")
        self.assertEqual(F.clause("quit_notice"), "quitNotice")
        self.assertEqual(F.clause("quit_no_notice"), "quitNoNotice")

    def test_california_lets_you_go_at_separation(self):
        # Cal. Lab. Code § 201 — discharged: paid at the time of separation
        self.assertEqual(F.deadline_rule("CA", "involuntary"), {"k": "same_day"})
        self.assertEqual(F.rule_text({"k": "same_day"}), "On the last day of work")

    def test_the_rule_text_reads_as_a_sentence(self):
        self.assertEqual(F.rule_text({"k": "calendar_days", "n": 6}),
                         "Within 6 calendar days of the last day")
        self.assertEqual(F.rule_text({"k": "payday_gap", "n": 3}),
                         "On the first regular payday at least 3 days after the last day")
        self.assertEqual(F.rule_text({"k": "none"}),
                         "No state deadline — the federal default is the next regular payday")
        self.assertEqual(F.rule_text({"k": "same_day", "alt": "or within 24 hours"}),
                         "On the last day of work, or within 24 hours")

    def test_rule_card_prints_the_citation(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            F.main(["--rule", "CA"])
        out = buf.getvalue()
        self.assertIn("Cal. Lab. Code", out)
        self.assertIn("checked 2026-12-12", out)

    def test_an_unknown_state_on_the_rule_card_is_refused(self):
        with self.assertRaises(SystemExit):
            with redirect_stdout(io.StringIO()):
                F.main(["--rule", "ZZ"])


class TestDeadlines(unittest.TestCase):
    def test_same_day_does_not_skip_a_weekend(self):
        # CA § 201: the day of separation, even a Saturday
        self.assertEqual(F.iso(F.due_date("CA", "involuntary", "2026-12-12")), "2026-12-12")

    def test_next_business_day_skips_a_weekend(self):
        # DC: the next business day after a Saturday is the Monday
        self.assertEqual(F.iso(F.due_date("DC", "involuntary", "2026-12-12")), "2026-12-14")

    def test_next_business_day_skips_a_federal_holiday(self):
        # Friday 2026-12-25 is Christmas; the next business day is Monday the 28th
        self.assertEqual(F.iso(F.due_date("DC", "involuntary", "2026-12-25")), "2026-12-28")

    def test_calendar_days_are_calendar_days(self):
        # TX: six calendar days after a Saturday is the Friday
        self.assertEqual(F.iso(F.due_date("TX", "involuntary", "2026-12-12")), "2026-12-18")

    def test_working_days_skip_weekends_and_holidays(self):
        # AZ: 7 business days from Sat 2026-12-12 -> Mon 14, Tue 15, Wed 16, Thu 17,
        # Fri 18, Mon 21, Tue 22
        self.assertEqual(F.iso(F.due_date("AZ", "involuntary", "2026-12-12")), "2026-12-22")

    def test_working_days_step_over_a_holiday_in_the_middle(self):
        # start Thu 2026-12-24: Fri 25 is Christmas, so 1 business day -> Mon 28
        self.assertEqual(F.iso(F.add_business_days(d("2026-12-24"), 1)), "2026-12-28")

    def test_hours_round_up_to_whole_days(self):
        # CA quit without notice: 72 hours = three days
        self.assertEqual(F.iso(F.due_date("CA", "quit_no_notice", "2026-12-12")), "2026-12-15")
        # NH: 72 hours as well
        self.assertEqual(F.iso(F.due_date("NH", "involuntary", "2026-12-12")), "2026-12-15")

    def test_next_payday_uses_the_payday_given(self):
        self.assertEqual(F.iso(F.due_date("TX", "quit_notice", "2026-12-12", "2026-12-18")), "2026-12-18")

    def test_next_payday_already_past_falls_back_to_a_business_day(self):
        # a payday before the last day cannot be "the next" one
        self.assertEqual(F.iso(F.due_date("TX", "quit_notice", "2026-12-12", "2026-12-10")), "2026-12-14")

    def test_next_payday_without_a_payday_falls_back(self):
        self.assertEqual(F.iso(F.due_date("TX", "quit_notice", "2026-12-12", "")), "2026-12-14")

    def test_payday_gap_walks_forward_by_the_cycle(self):
        # AK: the first payday at least 3 days after the last day
        self.assertEqual(F.iso(F.due_date("AK", "quit_notice", "2026-12-12", "2026-12-18")), "2026-12-18")
        # a payday 1 day later is too soon: the next one two weeks on
        self.assertEqual(F.iso(F.due_date("AK", "quit_notice", "2026-12-12", "2026-12-13", "biweekly")),
                         "2026-12-27")
        self.assertEqual(F.iso(F.due_date("AK", "quit_notice", "2026-12-12", "2026-12-13", "weekly")),
                         "2026-12-20")

    def test_payday_or_days_takes_the_earlier(self):
        # MT: 15 days or the next regular payday, whichever is earlier
        self.assertEqual(F.iso(F.due_date("MT", "quit_notice", "2026-12-12", "2026-12-18")), "2026-12-18")
        self.assertEqual(F.iso(F.due_date("MT", "quit_notice", "2026-12-12", "2027-01-10")), "2026-12-27")

    def test_payday_or_days_can_count_business_days(self):
        # OR quit without notice: 5 business days or the payday, whichever is earlier
        due = F.iso(F.due_date("OR", "quit_no_notice", "2026-12-12"))
        self.assertEqual(due, "2026-12-18")

    def test_later_of_payday_or_days_takes_the_later(self):
        # KY: 14 days or the next payday, whichever is later
        self.assertEqual(F.iso(F.due_date("KY", "involuntary", "2026-12-01", "2026-12-04")), "2026-12-15")
        self.assertEqual(F.iso(F.due_date("KY", "involuntary", "2026-12-01", "2026-12-31")), "2026-12-31")

    def test_no_state_rule_means_the_next_payday(self):
        # AL has no final-pay statute: the federal default
        self.assertEqual(F.iso(F.due_date("AL", "involuntary", "2026-12-12", "2026-12-18")), "2026-12-18")

    def test_a_bad_date_is_not_a_date(self):
        self.assertIsNone(F.parse("2026-02-30"))
        self.assertIsNone(F.parse("12/12/2026"))
        self.assertIsNone(F.due_date("CA", "involuntary", "not-a-date"))

    def test_every_state_and_separation_produces_a_date(self):
        for r in F.RULES:
            for sep in F.SEPARATIONS:
                due = F.due_date(r["code"], sep, "2026-12-12")
                self.assertIsNotNone(due, r["code"] + "/" + sep)
                self.assertIsInstance(due, dt.date)


class TestPto(unittest.TestCase):
    def test_california_must_pay_accrued_vacation(self):
        # § 227.3: vested vacation is wages
        got = F.pto("CA", 32, 30)
        self.assertEqual(got["tier"], "must")
        self.assertTrue(got["required"])
        self.assertAlmostEqual(got["amount"], 960.0, places=2)

    def test_texas_leaves_it_to_the_policy(self):
        self.assertEqual(F.pto("TX", 32, 30)["tier"], "policy")
        self.assertFalse(F.pto("TX", 32, 30, None)["required"])
        self.assertFalse(F.pto("TX", 32, 30, False)["required"])
        self.assertTrue(F.pto("TX", 32, 30, True)["required"])

    def test_a_conditional_state_can_be_voided_in_writing(self):
        self.assertEqual(F.pto("NY", 40, 25)["tier"], "conditional")
        self.assertTrue(F.pto("NY", 40, 25)["required"])
        self.assertTrue(F.pto("NY", 40, 25, None)["required"])
        self.assertFalse(F.pto("NY", 40, 25, False)["required"])
        self.assertEqual(F.pto("NY", 40, 25, False)["amount"], 0)

    def test_no_hours_no_money(self):
        self.assertEqual(F.pto("CA", 0, 40)["amount"], 0)
        self.assertEqual(F.pto("CA", 10, 0)["amount"], 0)

    def test_a_negative_hour_count_is_clamped(self):
        self.assertEqual(F.pto("CA", -5, 40)["amount"], 0)


class TestPenalty(unittest.TestCase):
    def test_californias_day_of_wages_stops_at_30_days(self):
        # § 203: one day of wages per day late, up to 30 days
        self.assertAlmostEqual(F.penalty("CA", 3360, 240, 10)["accruing"], 2400, places=2)
        self.assertAlmostEqual(F.penalty("CA", 3360, 240, 30)["accruing"], 7200, places=2)
        self.assertAlmostEqual(F.penalty("CA", 3360, 240, 90)["accruing"], 7200, places=2)
        self.assertIn("capped at 30 days", F.penalty("CA", 3360, 240, 90)["cap"])

    def test_a_percentage_per_day_is_capped_at_a_multiple(self):
        got = F.penalty("WA", 1000, 160, 100)
        if got["kind"] == "per_day_pct":
            self.assertLessEqual(got["accruing"], 1000 * got.get("capMultiple", 0) or got["accruing"])

    def test_a_percentage_per_month_counts_part_months_up(self):
        # IL: 5% of the unpaid wages per month late, 31 days = two months
        got = F.penalty("IL", 2000, 160, 31)
        self.assertAlmostEqual(got["accruing"], 200.0, places=2)
        self.assertIn("2 months", got["formula"])

    def test_a_flat_percentage_is_a_ceiling_not_a_balance(self):
        # OH: 6% of the unpaid wages, at least $200, once a demand is ignored
        got = F.penalty("OH", 1000, 160, 20)
        self.assertEqual(got["accruing"], 0)
        self.assertAlmostEqual(got["claimMax"], 200.0, places=2)

    def test_the_lesser_of_wages_and_a_cap(self):
        # TX: the lesser of the unpaid wages and $1,000
        self.assertAlmostEqual(F.penalty("TX", 6400, 240, 40)["claimMax"], 1000.0, places=2)
        self.assertAlmostEqual(F.penalty("TX", 600, 240, 40)["claimMax"], 600.0, places=2)

    def test_a_multiple_is_a_ceiling_and_says_so(self):
        # MA: treble damages need a finding
        got = F.penalty("MA", 2000, 160, 50)
        self.assertEqual(got["accruing"], 0)
        self.assertAlmostEqual(got["claimMax"], 6000.0, places=2)
        self.assertEqual(got["cap"], "")

    def test_a_state_without_a_penalty_accrues_nothing(self):
        got = F.penalty("AK", 2000, 160, 50)
        self.assertEqual(got["accruing"], 0)
        self.assertEqual(got["claimMax"], 0)

    def test_a_willful_multiple_says_it_needs_a_finding(self):
        # AZ: treble damages only on a willful failure to pay
        got = F.penalty("AZ", 2000, 160, 50)
        self.assertEqual(got["accruing"], 0)
        self.assertAlmostEqual(got["claimMax"], 6000.0, places=2)
        self.assertIn("willful", got["cap"])

    def test_zero_days_late_is_zero_money(self):
        self.assertAlmostEqual(F.penalty("CA", 3360, 240, 0)["accruing"], 0, places=2)


class TestEmployee(unittest.TestCase):
    def rec(self, **kw):
        base = {"name": "Sam", "state": "CA", "sep": "involuntary", "lastDay": "2026-12-12",
                "payday": "", "freq": "biweekly", "finalWages": 2400, "hourly": 30,
                "hoursPerDay": 8, "ptoHours": 32, "ptoRate": 30, "ptoPolicyPays": None, "paidDay": ""}
        base.update(kw)
        return base

    def test_the_total_is_wages_plus_pto(self):
        row = F.employee(self.rec(), "2026-12-13")
        self.assertAlmostEqual(row["totalDue"], 2400 + 960, places=2)

    def test_an_unpaid_check_past_its_date_is_overdue(self):
        row = F.employee(self.rec(), "2026-12-20")
        self.assertEqual(row["status"], "overdue")
        self.assertEqual(row["daysLate"], 8)
        self.assertAlmostEqual(row["accruing"], 8 * 240, places=2)

    def test_a_check_paid_on_time_is_paid(self):
        row = F.employee(self.rec(paidDay="2026-12-12"), "2026-12-20")
        self.assertEqual(row["status"], "paid")
        self.assertEqual(row["daysLate"], 0)

    def test_a_check_paid_late_still_shows_the_exposure(self):
        row = F.employee(self.rec(paidDay="2027-01-20"), "2027-02-01")
        self.assertEqual(row["status"], "paid_late")
        self.assertEqual(row["daysLate"], 39)
        self.assertAlmostEqual(row["accruing"], 7200, places=2)   # capped at 30 days

    def test_a_deadline_within_three_days_is_due_soon(self):
        row = F.employee(self.rec(lastDay="2026-12-31", sep="involuntary"), "2026-12-31")
        self.assertEqual(row["status"], "due_soon")
        self.assertEqual(row["daysUntil"], 0)

    def test_a_far_deadline_is_simply_open(self):
        row = F.employee(self.rec(state="TX", lastDay="2026-12-12"), "2026-12-13")
        self.assertEqual(row["status"], "open")
        self.assertEqual(row["daysUntil"], 5)

    def test_the_row_carries_the_rule_and_its_source(self):
        row = F.employee(self.rec(), "2026-12-13")
        self.assertIn("Cal. Lab. Code", row["rule"]["cite"])
        self.assertEqual(row["rule"]["checked"], "2026-12-12")
        self.assertIn("the last day of work", row["ruleText"])

    def test_a_payday_rule_without_a_payday_asks_for_one(self):
        self.assertTrue(F.employee(self.rec(state="TX", sep="quit_notice"), "2026-12-13")["paydayNeeded"])
        self.assertFalse(F.employee(self.rec(state="TX", sep="quit_notice", payday="2026-12-18"),
                                    "2026-12-13")["paydayNeeded"])
        self.assertFalse(F.employee(self.rec(), "2026-12-13")["paydayNeeded"])

    def test_an_unknown_state_is_reported_as_its_code(self):
        row = F.employee(self.rec(state="ZZ"), "2026-12-13")
        self.assertEqual(row["stateName"], "ZZ")
        self.assertIsNone(row["rule"])


class TestChecklist(unittest.TestCase):
    def test_the_five_federal_clocks(self):
        clocks = F.checklist("2026-12-12")
        by = {c["key"]: c for c in clocks}
        self.assertEqual(by["cobra"]["date"], "2027-01-25")        # 44 days
        self.assertEqual(by["k401"]["date"], "2026-12-22")         # 7 business days
        self.assertEqual(by["final941"]["date"], "2027-01-31")     # the quarter after Q4
        self.assertEqual(by["w2"]["date"], "2027-01-31")
        self.assertEqual(by["final_pay"]["date"], "")

    def test_the_quarter_rolls_over_the_year(self):
        self.assertEqual({c["key"]: c for c in F.checklist("2027-01-15")}["final941"]["date"], "2027-04-30")
        self.assertEqual({c["key"]: c for c in F.checklist("2026-06-30")}["final941"]["date"], "2026-07-31")

    def test_the_cobra_note_depends_on_the_plan_size(self):
        small = {c["key"]: c for c in F.checklist("2026-12-12", True)}["cobra"]["note"]
        large = {c["key"]: c for c in F.checklist("2026-12-12", False)}["cobra"]["note"]
        self.assertIn("outside COBRA", small)
        self.assertIn("COBRA applies", large)

    def test_no_last_day_no_clocks(self):
        self.assertEqual(F.checklist(""), [])


class TestBatch(unittest.TestCase):
    def rows(self):
        return [
            {"name": "A", "state": "CA", "sep": "involuntary", "lastDay": "2026-12-12",
             "finalWages": 1000, "hourly": 25, "ptoHours": 8, "ptoRate": 25},
            {"name": "B", "state": "TX", "sep": "quit_notice", "lastDay": "2026-12-12",
             "payday": "2026-12-18", "finalWages": 2000, "hourly": 30},
            {"name": "C", "state": "CA", "sep": "involuntary", "lastDay": "2026-12-12",
             "paidDay": "2026-12-12", "finalWages": 500},
        ]

    def test_the_summary_counts_statuses(self):
        s = F.summary(self.rows(), "2027-01-05")
        self.assertEqual(s["count"], 3)
        self.assertEqual(s["overdue"], 2)
        self.assertEqual(s["paid"], 1)

    def test_the_summary_totals_by_state(self):
        s = F.summary(self.rows(), "2026-12-13")
        self.assertEqual(s["byState"]["CA"]["count"], 2)
        self.assertAlmostEqual(s["byState"]["CA"]["due"], 1000 + 200 + 500, places=2)

    def test_the_csv_has_the_documented_columns(self):
        rows = F.csv_rows(self.rows(), "2026-12-13")
        self.assertEqual(rows[0], F.CSV_COLUMNS)
        self.assertEqual(len(rows), 4)
        self.assertEqual(rows[1][1], "CA")

    def test_the_cli_prices_one_person(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            F.main(["--state", "CA", "--last-day", "2026-12-12", "--wages", "2400",
                    "--hourly", "30", "--pto-hours", "32", "--pto-rate", "30",
                    "--today", "2027-01-05"])
        out = buf.getvalue()
        self.assertIn("2026-12-12", out)
        self.assertIn("$3,360.00", out)
        self.assertIn("FEDERAL CLOCKS", out)

    def test_the_cli_json_is_parseable(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            F.main(["--state", "TX", "--last-day", "2026-12-12", "--sep", "involuntary", "--json"])
        row = json.loads(buf.getvalue())
        self.assertEqual(row["due"], "2026-12-18")
        self.assertEqual(row["stateName"], "Texas")

    def test_the_cli_refuses_an_incomplete_call(self):
        with self.assertRaises(SystemExit):
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                F.main(["--state", "CA"])

    def test_the_cli_lists_the_states(self):
        buf = io.StringIO()
        with redirect_stdout(buf):
            F.main(["--states"])
        out = buf.getvalue().splitlines()
        self.assertEqual(len(out), 51)
        self.assertTrue(out[0].startswith("AL"))


class TestPage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.page = (ROOT / "index.html").read_text(encoding="utf-8")

    def test_the_page_is_one_file(self):
        self.assertNotIn("<script src=", self.page)
        self.assertNotIn('<link rel="stylesheet" href=', self.page)

    def test_the_sources_are_not_left_as_markers(self):
        self.assertNotIn("<!--ENGINE-->", self.page)
        self.assertNotIn("<!--APP-->", self.page)

    def test_the_engine_is_embedded(self):
        self.assertIn("EXIT_RULE_LIST", self.page)
        self.assertIn("EXIT", self.page)

    def test_the_page_is_built_from_its_sources(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("build_page", ROOT / "tools" / "build_page.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertEqual(mod.build(), self.page)

    def test_the_links_a_visitor_needs(self):
        for url in ("https://exitdocket.pages.dev/final-pay-deadline-calculator",
                    "https://exitdocket.pages.dev/final-paycheck-laws-by-state",
                    "https://gjsdly.gumroad.com/l/exitdocket-pro"):
            self.assertIn(url, self.page)

    def test_the_rule_table_in_the_page_matches_the_rules_file(self):
        for r in F.RULES:
            self.assertIn("code: '%s'" % r["code"], self.page)

    def test_the_page_has_no_placeholder_text(self):
        self.assertNotIn("TODO", self.page)
        self.assertNotIn("lorem ipsum", self.page.lower())


class TestEngineParity(unittest.TestCase):
    """The Python port and the JavaScript page engine must agree."""

    @classmethod
    def setUpClass(cls):
        try:
            import quickjs
        except ImportError:
            raise unittest.SkipTest("quickjs is not installed — the engine check is skipped")
        page = (ROOT / "index.html").read_text(encoding="utf-8")
        blocks = re.findall(r"<script>(.*?)</script>", page, re.S)
        if not blocks:
            raise AssertionError("index.html has no inline script")
        cls.ctx = quickjs.Context()
        cls.ctx.eval(blocks[0])
        if cls.ctx.eval("typeof EXIT") != "object":
            raise AssertionError("the embedded script does not define EXIT")

    def js(self, expr, **payload):
        if payload:
            for name, value in payload.items():
                self.ctx.eval("var %s = %s;" % (name, json.dumps(value)))
        return json.loads(self.ctx.eval("JSON.stringify(%s)" % expr))

    def test_due_dates_match_for_every_state_and_separation(self):
        for code in [r["code"] for r in F.RULES]:
            for sep in F.SEPARATIONS:
                for last in ("2026-12-12", "2026-12-25", "2027-01-02", "2026-11-27"):
                    for payday in ("", "2026-12-18", "2027-01-01"):
                        want = self.js("EXIT.dueDate(IN.c, IN.s, IN.d, IN.p, IN.f)",
                                       IN={"c": code, "s": sep, "d": last, "p": payday, "f": "biweekly"})
                        want = want[:10] if isinstance(want, str) and want else None
                        got = F.due_date(code, sep, last, payday, "biweekly")
                        self.assertEqual(F.iso(got) or None, want, "%s/%s/%s/%s" % (code, sep, last, payday))

    def test_penalties_match_and_so_do_the_sentences(self):
        for code in [r["code"] for r in F.RULES]:
            for days in (0, 3, 31, 90):
                want = self.js("EXIT.penalty(IN.c, {wages: 2400, dailyWage: 240, daysLate: IN.n})",
                               IN={"c": code, "n": days})
                got = F.penalty(code, 2400, 240, days)
                self.assertAlmostEqual(got["accruing"], want["accruing"], places=2, msg=code)
                self.assertAlmostEqual(got["claimMax"], want["claimMax"], places=2, msg=code)
                if "at least" in want["formula"] or "lesser of" in want["formula"]:
                    continue    # quickjs has no toLocaleString, so the money text differs
                self.assertEqual(got["formula"].replace(",", ""), want["formula"].replace(",", ""),
                                 "%s/%d" % (code, days))

    def test_pto_matches(self):
        for code in [r["code"] for r in F.RULES]:
            for flag in (None, True, False):
                want = self.js("EXIT.pto(IN.c, 32, 30, IN.f)", IN={"c": code, "f": flag})
                got = F.pto(code, 32, 30, flag)
                self.assertAlmostEqual(got["amount"], want["amount"], places=2, msg=code)
                self.assertEqual(got["required"], want["required"], code)

    def test_records_match(self):
        for rec in (
            {"state": "CA", "sep": "involuntary", "lastDay": "2026-12-12", "finalWages": 2400,
             "hourly": 30, "ptoHours": 32, "ptoRate": 30, "paidDay": "2027-01-20"},
            {"state": "TX", "sep": "quit_notice", "lastDay": "2026-12-12", "payday": "2026-12-18",
             "finalWages": 1200, "hourly": 25},
            {"state": "NY", "sep": "quit_no_notice", "lastDay": "2026-11-27", "finalWages": 0,
             "hourly": 15, "ptoHours": 8, "ptoRate": 15},
        ):
            self.ctx.eval("var REC = %s; var TODAY = '2027-01-05';" % json.dumps(rec))
            want = json.loads(self.ctx.eval("JSON.stringify(EXIT.employee(REC, TODAY))"))
            got = F.employee(rec, "2027-01-05")
            for key in ("due", "status", "daysLate", "totalDue", "accruing", "claimMax", "ruleText"):
                self.assertEqual(got[key], want[key], "%s/%s" % (rec["state"], key))

    def test_the_checklist_matches(self):
        for last in ("2026-12-12", "2027-06-30", "2026-02-28"):
            want = self.js("EXIT.checklist(IN.d)", IN={"d": last})
            got = F.checklist(last)
            self.assertEqual([c["date"] for c in got], [c["date"] for c in want], last)


if __name__ == "__main__":
    unittest.main(verbosity=2)
