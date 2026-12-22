// ONE own-AI reply bubble (the BasalMind iframe at /chat/bubble#t=<turn_id>, FRAME-CONTRACT.md). It has no session, makes no API call and uses no passkey. Its words come from the
// engine frame over chat_bus.js, inside the pod. It tells BasalMind's page only a height STEP (bubble_height), never a word. Everything is drawn with textContent.
import { APP_ORIGIN } from "/assets/config.js";
import { bubbleLink, stepFor, TURN_RE } from "/assets/chat_bus.js";

const FRAMED = window.parent !== window;
const t = (location.hash.match(/^#t=([A-Za-z0-9_-]{8,64})$/) || [])[1];
document.body.classList.add("bubble");

const app = document.getElementById("app");
const send = (m) => { if (FRAMED) window.parent.postMessage(m, APP_ORIGIN); };

let last = 0;
function tell(box) {
  const px = stepFor(Math.ceil(box.getBoundingClientRect().height) + 2);
  if (px !== last) { last = px; send({ type: "bubble_height", turn_id: t, px }); }
}
function draw(state) {
  app.textContent = "";
  const box = document.createElement("div");
  box.className = "bub";
  const who = document.createElement("span");
  who.className = "bub-who";
  who.textContent = "Your AI";
  box.append(who);
  if (!state || state.state === "typing") {
    const dots = document.createElement("span");
    dots.className = "dots";
    dots.setAttribute("role", "status");
    dots.setAttribute("aria-label", "Your AI is answering");
    for (let i = 0; i < 3; i++) dots.append(document.createElement("i"));
    box.append(dots);
  } else if (state.state === "wiped") {
    const p = document.createElement("p");
    p.textContent = "Hidden. You locked your AI.";
    box.append(p);
  } else {
    for (const line of state.lines) {
      const p = document.createElement("p");
      p.textContent = line;
      if (state.help) p.setAttribute("role", "alert");
      box.append(p);
    }
  }
  app.append(box);
  tell(box);
}

if (t && TURN_RE.test(t)) {
  draw(null);
  bubbleLink(t, draw);
  if (typeof ResizeObserver === "function") new ResizeObserver(() => { const b = app.firstChild; if (b) tell(b); }).observe(document.documentElement);
}
