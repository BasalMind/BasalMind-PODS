"""Real-Chromium check of the pod panel's footer buttons (BL#22532 R1): not run by CI (vitest has no DOM); run by hand before a release:
    node test/ui/dump_assets.mjs /tmp/podui && python3 test/ui/panel_footer_check.py /tmp/podui
The panel is loaded from the BUILT assets with every /panel/api call and navigator.credentials stubbed. Checks:
  top-level plans: Delete all my plans -> the ask (what is kept / removed) -> Keep them closes it -> Delete all sends erase/begin + erase with an assertion -> closes;
  framed health / plans / journal: the footer 'Open my pod' (journal: 'Delete all (open my pod)') posts open_pod_tab {facet} to the host page, and never calls an erase route.
Exit 0 when every check passes."""
import json, pathlib, sys
from playwright.sync_api import sync_playwright

D = pathlib.Path(sys.argv[1])
POD, APP = "https://pod.test", "https://app.test"
SHELL = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/assets/panel.css"></head><body><main id="app"></main><script type="module" src="/assets/panel.js"></script></body></html>'
LISTS = {"plans": {"alcohol": [], "tobacco": [], "vaping": [], "doomscrolling": []}, "health": {"allergies": [], "medications": [], "history": [], "providers": [], "insurance": []}, "journal": {"entries": []}}
STUB_CRED = """
navigator.credentials.get = async () => ({ id: "AAAA", rawId: new Uint8Array([0,0,0]).buffer, response: { clientDataJSON: new Uint8Array([1]).buffer, authenticatorData: new Uint8Array([1]).buffer, signature: new Uint8Array([1]).buffer } });
"""
fails = []
def ok(cond, what):
    print(("PASS " if cond else "FAIL ") + what)
    if not cond: fails.append(what)

def pod_route(calls):
    def h(route):
        req = route.request
        path = req.url.split(POD, 1)[-1].split("?", 1)[0]
        js = lambda o, s=200: route.fulfill(status=s, content_type="application/json", body=json.dumps(o))
        if path.startswith("/open/") or path.startswith("/panel/") and not path.startswith("/panel/api/"):
            return route.fulfill(status=200, content_type="text/html", body=SHELL)
        if path == "/assets/config.js":
            return route.fulfill(status=200, content_type="text/javascript", body='export const APP_ORIGIN = "%s"; export const UNDO_WINDOW_MS = 86400000;' % APP)
        if path.startswith("/assets/"):
            f = D / path.rsplit("/", 1)[-1]
            return route.fulfill(status=200, content_type="text/javascript" if f.suffix == ".js" else "text/css", body=f.read_text())
        calls.append((req.method, path, req.post_data))
        if path == "/panel/api/unlock/begin" or path.endswith("/erase/begin") or path == "/panel/api/export/begin":
            return js({"challenge": "AAAA", "rp_id": "pod.test", "timeout_ms": 60000})
        if path == "/panel/api/unlock/finish": return js({"token": "tok", "summary": None})
        if path == "/panel/api/summary/ack": return js({"ok": True})
        if path.endswith("/erase"): return js({"ok": True})
        if path == "/panel/api/ai-read-mode": return js({"mode": "marked_only"})
        m = path.split("/panel/api/facet/")[-1] if "/panel/api/facet/" in path else ""
        if m in LISTS: return js({"facet": m, "version": 1, "lists": LISTS[m], "undoable": []})
        return js({"ok": True})
    return h

def open_unlocked(page, url):
    page.goto(url)
    page.click("#unlock")
    page.wait_for_selector("button:has-text('Continue'), #ack, .footer", timeout=8000)
    for sel in ("#ack", "button:has-text('Continue')"):
        if page.locator(sel).count():
            page.click(sel); break
    page.wait_for_selector(".footer", timeout=8000)

with sync_playwright() as pw:
    b = pw.chromium.launch()
    # --- top level plans
    ctx = b.new_context(viewport={"width": 520, "height": 800}); ctx.add_init_script(STUB_CRED)
    calls = []; page = ctx.new_page(); page.route(POD + "/**", pod_route(calls))
    errs = []; page.on("pageerror", lambda e: errs.append(str(e)[:150]))
    open_unlocked(page, POD + "/open/plans")
    ok(page.locator("#erase").inner_text() == "Delete all my plans", "top level plans: footer says 'Delete all my plans'")
    ok(page.locator("#download-all").count() == 1, "top level plans: 'Download all my data' is in the same footer")
    page.click("#erase")
    ask = page.locator("#erase-ask").inner_text()
    ok("Your own chat messages that mention them stay" in ask and "Your settings" in ask and "30 days" in ask, "the ask says what stays and what is removed")
    page.click("#erase-no")
    ok(page.locator("#erase-ask").count() == 0, "Keep them closes the question")
    page.click("#erase"); page.click("#erase-yes")
    page.wait_for_selector("#erase:visible", timeout=8000)
    posted = [c for c in calls if c[1].endswith("/plans/erase")]
    ok(len(posted) == 1 and json.loads(posted[0][2]).get("assertion"), "Delete all posts /plans/erase with an assertion")
    ok(any(c[1].endswith("/plans/erase/begin") for c in calls), "after erase/begin")
    ok(not errs, "no page error (%s)" % errs[:1])
    ctx.close()
    # --- framed: the footer button posts open_pod_tab for every facet (never an erase)
    for facet, sel in (("health", "#erase-open-tab"), ("plans", "#erase-open-tab"), ("journal", "#erase-open-tab")):
        ctx = b.new_context(viewport={"width": 520, "height": 800}); ctx.add_init_script(STUB_CRED)
        calls = []
        host = ctx.new_page()
        host.route(APP + "/**", lambda r: r.fulfill(status=200, content_type="text/html", body='<html><body><script>window.msgs=[];addEventListener("message",e=>window.msgs.push([e.origin,e.data]));</script><iframe id="f" src="%s/panel/%s" width="500" height="700"></iframe></body></html>' % (POD, facet)))
        ctx.route(POD + "/**", pod_route(calls))
        host.goto(APP + "/")
        fr = host.frame_locator("#f")
        fr.locator("#unlock").click()
        fr.locator(".footer, #ack, button:has-text('Continue')").first.wait_for(timeout=8000)
        if fr.locator("#ack").count(): fr.locator("#ack").click()
        elif fr.locator("button:has-text('Continue')").count(): fr.locator("button:has-text('Continue')").first.click()
        fr.locator(".footer").wait_for(timeout=8000)
        fr.locator(sel).click()
        host.wait_for_timeout(300)
        msgs = host.evaluate("window.msgs.filter(m => m[1] && m[1].type === 'open_pod_tab')")
        ok(len(msgs) == 1 and msgs[0][1]["facet"] == facet and msgs[0][0] == POD, "framed %s: the button posts open_pod_tab {facet:%s}" % (facet, facet))
        ok(not any(c[1].endswith("/erase") or c[1].endswith("/erase/begin") for c in calls), "framed %s: no erase route was called" % facet)
        ctx.close()
    b.close()
sys.exit(1 if fails else 0)
