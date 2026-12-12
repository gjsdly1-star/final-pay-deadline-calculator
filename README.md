# Final pay deadline calculator

When the last paycheck is due, by state — and what a late one has already cost.

Give it a last day, a state and how the job ended, and it returns the date the
check had to be in the person's hands under that state's rule, the accrued
vacation the state makes you pay, the waiting-time penalty that has been running
since, and the federal clocks (COBRA, 401(k), Form 941, W-2) that start on the
same day.

- **`index.html`** — one file you double-click. Free, no account, nothing leaves
  the page.
- **`finalpay.py`** — the same arithmetic on the command line, for one person or
  a CSV of people.
- **`finalpay_rules.py`** — the 51-jurisdiction rule table as data, each row with
  the agency page it was read from and the date it was read.
- **`engine.js`** — the rule table and functions the page runs, unchanged from
  [ExitDocket](https://exitdocket.pages.dev/), so the page and the CLI are the
  same engine.

(`index.html` is built from `index.template.html` + `engine.js` + `app.js` by
`tools/build_page.py`; the built file is committed, so nothing has to be built.)

## The question it answers

A final paycheck is not "next payroll" everywhere. All 51 jurisdictions have
their own rule and they disagree on the basics:

| state | layoff | resigned with notice | accrued vacation |
| --- | --- | --- | --- |
| California | on the last day (§ 201) | on the last day | must be paid (§ 227.3) |
| Texas | within 6 calendar days | next regular payday | only if the policy says |
| New York | next regular payday | next regular payday | paid unless forfeited in writing |
| Arizona | 7 business days | next regular payday | only if the policy says |
| Montana | on the last day | 15 days or the payday, whichever is earlier | must be paid |
| Ohio | 15 days or the payday, whichever is earlier | same | paid unless forfeited in writing |

The same job, one state over, can be due nine days earlier with a penalty that
runs per day. That is what this tool computes, and each row of the table carries
the citation behind it.

## Why "penalty" is two different numbers

- **Accrued** — an amount the statute says grows with time (California's one day
  of wages per day late, capped at 30 days). This is what the employer owes
  today, and it is the number that keeps moving.
- **Claim ceiling** — damages that need a finding first ("treble for a willful
  refusal"). Real, but not a running balance, so it is shown separately and never
  added to the exposure.

Mixing the two is how a payroll desk talks itself into a wrong number. Here the
first is added up, the second is labelled.

## The command line

```bash
python3 finalpay.py --state CA --last-day 2026-12-12 --sep involuntary \
    --wages 2400 --hourly 30 --pto-hours 32 --pto-rate 30 --today 2027-01-05

python3 finalpay.py --state NY --last-day 2026-12-12 --sep quit_notice \
    --payday 2026-12-18 --freq biweekly

python3 finalpay.py --rule CA            # the whole rule card with its citation
python3 finalpay.py --states             # all 51 rows, one line each
python3 finalpay.py --records people.csv # a batch, as a table
python3 finalpay.py --records people.csv --csv   # ...or as CSV
python3 finalpay.py --state TX --last-day 2026-12-12 --json
```

The batch CSV takes `name,state,sep,lastDay,payday,freq,wages,hourly,hoursPerDay,ptoHours,ptoRate,ptoPolicy,paid`
(header names are matched loosely, and `Employee`/`Final wages`/`Paid on` from a
payroll export are understood too).

### What the single record prints

```
Termination — California
  last day      2026-12-12 (Laid off or discharged)
  rule          On the last day of work
  CHECK DUE     2026-12-12  (Overdue)
  days late     24
  final wages   $2,400.00
  PTO           32 h — $960.00 (Must be paid)
  total due     $3,360.00
  accruing      $5,760.00  ($240.00 a day x 24 days; capped at 30 days)
                Waiting-time penalty: a day of wages for each day late, up to 30 days (Cal. Lab. Code § 203).
  citation      Cal. Lab. Code §§ 201-203 — checked 2026-12-12
                https://www.dir.ca.gov/dlse/faq_paydays.htm

FEDERAL CLOCKS
  Final paycheck                   —            The state deadline above.
  COBRA election notice            2027-01-25   ...
  Deposit the last 401(k) deferrals 2026-12-22   ...
  Final Form 941 for the quarter   2026-12-31   ...
  Form W-2                         2027-01-31   ...
```

## How the dates are counted

Every date is a UTC calendar date, so a browser time zone cannot move a deadline
by a day. A business-day rule skips weekends and the federal holidays of
2025–2027. When a rule is counted from a regular payday and none was given, the
date falls back to the next business day **and the tool says so** rather than
quietly inventing a payday — that is the `paydayNeeded` flag in the JSON and the
warning on the page.

## Tests

```bash
python3 tests/test_finalpay.py
```

72 checks: the rule table (51 rows, every row sourced and dated), the six
deadline kinds against hand-worked dates (weekends, a holiday, a payday before
the last day, a pay gap walked forward by cycle), PTO across the three tiers, all
eight penalty kinds including the caps, the five statuses, the federal clocks and
the CSV — plus a parity class that runs the engine embedded in `index.html`
through QuickJS and compares it with the Python port state by state. That class
skips itself if `quickjs` is not installed (`pip install quickjs`).

`tests/e2e_page.py` drives the page in Chromium via Playwright: console errors, a
state change moving the deadline, the 30-day cap, the payday warning, the state
table, and horizontal overflow at 360 px.

## The paid version

The page does one person at a time. [ExitDocket, $19](https://gjsdly.gumroad.com/l/exitdocket-pro)
keeps the whole roster: every termination on one board, the deadlines sorted by
urgency, the same calc where the check has already gone out, and a CSV export for
the accountant.

More free tools:

- [Final pay deadline calculator](https://exitdocket.pages.dev/final-pay-deadline-calculator)
- [Final paycheck laws by state](https://exitdocket.pages.dev/final-paycheck-laws-by-state)

## Licence

MIT. The rules are arithmetic on a published rule table, not legal advice: each
row shows the citation and the day it was read, and states change their rules.
For a disputed check, talk to an employment lawyer in that state.
