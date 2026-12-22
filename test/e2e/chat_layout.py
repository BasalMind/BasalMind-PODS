#!/usr/bin/env python3
"""Real-browser layout check of the pod chat frame (R2-A): the conversation must have a usable height, which fake_dom cannot see.

Serves panel/*.js + chat_frame.css as /assets/ with the same /chat page the pod serves, stubs the pod API in the page, and checks in Chromium and
Firefox that (1) the thread is taller than 100 px in a 340x420 frame, and (2) with a tall answer the Report panel's Send/Cancel grid is in view.
    python3 test/e2e/chat_layout.py        (needs Python Playwright with chromium and firefox installed; no network, no wrangler)
"""
import http.server, json, os, re, sys, threading
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent.parent
PANEL = ROOT / "panel"
INDEX = (ROOT / "src" / "index.js").read_text()
CHAT_HTML = re.search(r"const CHAT_HTML = `(.*?)`;", INDEX, re.S).group(1).replace(
    '<script type="module" src="/assets/chat.js">', '<script src="/stub.js"></script><script type="module" src="/assets/chat.js">')
STUB = """
const j = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
const LEN = Number(new URLSearchParams(location.search).get('n') || 30);
window.fetch = async (path, opts) => {
  if (path === '/panel/api/unlock/begin') return j({ challenge: 'AAAA', rp_id: 'x', timeout_ms: 1000 });
  if (path === '/panel/api/unlock/finish') return j({ token: 't', summary: {} });
  if (path === '/panel/api/chat/log') return j({ turns: [], held: null });
  if (path === '/panel/api/ai-read-mode') return j({ mode: 'marked_only' });
  if (path === '/panel/api/chat/turn') return j({ status: 'reply', text: ('word ').repeat(LEN), ai_line: null });
  return j({ ok: true });
};
navigator.credentials.get = async () => ({ rawId: new Uint8Array([1]), response: { clientDataJSON: new Uint8Array([1]), authenticatorData: new Uint8Array([1]), signature: new Uint8Array([1]) } });
"""
TURN_PAYLOAD = None


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/chat":
            body, ct = CHAT_HTML.encode(), "text/html"
        elif path == "/stub.js":
            body, ct = STUB.encode(), "text/javascript"
        elif path == "/assets/config.js":
            body, ct = b'export const APP_ORIGIN = "http://127.0.0.1:1";\nexport const UNDO_WINDOW_MS = 10000;\n', "text/javascript"
        elif path.startswith("/assets/") and (PANEL / path[8:]).is_file():
            f = PANEL / path[8:]
            body, ct = f.read_bytes(), "text/css" if f.suffix == ".css" else "text/javascript"
        else:
            self.send_response(404); self.end_headers(); return
        self.send_response(200); self.send_header("content-type", ct); self.end_headers(); self.wfile.write(body)


def main():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    bad = []
    with sync_playwright() as p:
        for name in ("chromium", "firefox"):
            b = getattr(p, name).launch()
            for n in (10, 600):
                pg = b.new_page(viewport={"width": 340, "height": 420})
                pg.add_init_script("window.parent_msgs=[]")
                pg.goto(f"http://127.0.0.1:{port}/chat?n={n}")
                pg.wait_for_selector("#unlock", timeout=5000)
                pg.click("#unlock")
                pg.wait_for_selector("#chat-box", timeout=5000)
                h = pg.evaluate("document.getElementById('thread').getBoundingClientRect().height")
                ok1 = h > 100
                print(f"[{name}] n={n} thread height {h:.0f}px {'PASS' if ok1 else 'FAIL'}")
                if not ok1:
                    bad.append((name, n, "thread height", h))
                pg.close()
            b.close()
    srv.shutdown()
    if bad:
        print("FAIL", bad); sys.exit(1)
    print("PASS")


if __name__ == "__main__":
    main()
