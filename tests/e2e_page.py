#!/usr/bin/env python3
"""Browser end-to-end check for index.html.

What a static page gets wrong quietly: a console error on load, a deadline that
does not follow the state, a penalty that keeps counting after a check was paid,
a state table that pushes the page sideways on a phone.

    pip install playwright && playwright install chromium
    python3 tests/e2e_page.py

Exit 0 = pass.
"""
from __future__ import annotations

import sys
import threading
from functools import partial
from http.server import HTTPServer, SimpleHTTPRequestHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
failures: list = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(("  ok   " if ok else "  FAIL ") + name + (("  — " + detail) if detail and not ok else ""))
    if not ok:
        failures.append(name)


def serve():
    handler = partial(SimpleHTTPRequestHandler, directory=str(ROOT))
    srv = HTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, "http://127.0.0.1:%d/index.html" % srv.server_address[1]


def main(argv) -> int:
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("playwright is not installed — skipping the browser check")
        return 0

    srv, url = serve()
    errors = []
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            page = browser.new_page(viewport={"width": 1280, "height": 1000})
            page.on("console", lambda m: errors.append("console %s: %s" % (m.type, m.text))
                    if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append("pageerror: %s" % e))
            page.goto(url, wait_until="load")
            page.wait_for_timeout(400)

            check("the page loads with a title", "final pay" in page.title().lower())
            check("all 51 jurisdictions are in the picker", page.locator("#state option").count() == 51,
                  "%d options" % page.locator("#state option").count())
            check("the federal clocks are drawn", page.locator("table.clocks tbody tr").count() == 5)
            check("the state table has 51 rows", page.locator("table.states tbody tr").count() == 51)

            # California, let go, paid late: due the day of separation, capped penalty
            page.select_option("#state", "CA")
            page.select_option("#sep", "involuntary")
            page.fill("#lastDay", "2026-12-12")
            page.fill("#paid", "2027-01-20")
            page.wait_for_timeout(200)
            text = page.inner_text("#result")
            check("California is paid at separation", "On the last day of work" in text, text[:120])
            check("the lateness is counted", "39 days late" in text, text[:200])
            check("the 30-day cap is applied", "$7,200.00" in text, text[:260])
            check("the citation travels with the date", "Cal. Lab. Code" in text)
            check("a paid-late check is not due soon", "Paid late" in text)

            # a policy state: no written policy means no PTO money
            page.select_option("#state", "TX")
            page.select_option("#sep", "involuntary")
            page.select_option("#ptoPolicy", "none")
            page.wait_for_timeout(200)
            check("Texas pays no vacation without a policy", "$960.00" not in page.inner_text("#result"))

            # a rule counted from a payday asks for the payday
            page.select_option("#state", "NY")
            page.select_option("#sep", "quit_notice")
            page.wait_for_timeout(200)
            check("a payday rule without a payday warns", page.locator(".warn").count() == 1)
            page.fill("#payday", "2026-12-18")
            page.wait_for_timeout(200)
            check("the warning goes once the payday is given", page.locator(".warn").count() == 0)
            check("the payday becomes the deadline", "Dec 18, 2026" in page.inner_text("#result"))

            # the state table opens
            page.click("details.allstates summary")
            page.wait_for_timeout(150)
            check("the state table opens", page.locator("table.states tbody tr:visible").count() == 51)

            # a phone must not scroll sideways
            page.set_viewport_size({"width": 360, "height": 800})
            page.wait_for_timeout(250)
            overflow = page.evaluate(
                "document.documentElement.scrollWidth - document.documentElement.clientWidth")
            check("no horizontal overflow at 360 px", overflow <= 0, "%d px" % overflow)

            browser.close()
    finally:
        srv.shutdown()

    check("no console or page errors", not errors, "; ".join(errors[:3]))
    print("\n%d failure(s)" % len(failures))
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
