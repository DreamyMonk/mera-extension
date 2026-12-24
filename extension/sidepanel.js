// Mira side panel: chat UI, action approvals, password vault and settings.
// All AI and browser work happens in the background service worker; this
// file only renders state and forwards user input.

const DEFAULTS = { maxSteps: 40, mode: "suggest" };

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

// ---------- Icons (24px line icons, drawn with the current text colour) ----------
const ICONS = {
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  signal: '<path d="M3 12h3.5l2.5-6 4 13 3-9 1.5 2H21"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  chart: '<path d="M4 20h16M7 16v-5M12 16V7M17 16v-8"/>',
  pen: '<path d="M4 20l4-1L19 8a2.1 2.1 0 0 0-3-3L5 16l-1 4z"/><path d="M14 7l3 3"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".6"/>',
  phone: '<path d="M5 4h3.5l1.5 4-2 1.5a11 11 0 0 0 6.5 6.5l1.5-2 4 1.5V19a1.5 1.5 0 0 1-1.6 1.5A16 16 0 0 1 3.5 5.6 1.5 1.5 0 0 1 5 4z"/>',
  pin: '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  flask: '<path d="M9.5 3.5h5M10.5 3.5v6L5 19a1 1 0 0 0 .9 1.5h12.2A1 1 0 0 0 19 19l-5.5-9.5v-6"/><path d="M7.5 15h9"/>',
  calendar: '<rect x="4" y="5.5" width="16" height="14.5" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  chevron: '<path d="M9.5 6.5l5.5 5.5-5.5 5.5"/>',
};
function icon(name, size = 16) {
  const span = document.createElement("span");
  span.className = "icon";
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ""}</svg>`;
  return span;
}

// ---------- Tabs ----------
$$(".tab").forEach((tab) =>
  tab.addEventListener("click", () => {
    $$(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${tab.dataset.view}`));
    if (tab.dataset.view === "vault") refreshVault();
    if (tab.dataset.view === "settings") loadSettings();
  })
);

// Settings are split into a few short sections.
function showSettingsSection(name) {
  $$(".subtab").forEach((t) => {
    t.classList.toggle("active", t.dataset.section === name);
    t.setAttribute("aria-selected", String(t.dataset.section === name));
  });
  $$("#view-settings .section").forEach((sec) => sec.classList.toggle("active", sec.dataset.section === name));
  $("#view-settings").scrollTop = 0;
}
$$(".subtab").forEach((t) => t.addEventListener("click", () => showSettingsSection(t.dataset.section)));

// ---------- Mode toggle ----------
async function renderMode() {
  const { mode = DEFAULTS.mode } = await chrome.storage.local.get("mode");
  $(".mode").dataset.mode = mode;
  $$(".mode-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === mode);
    b.setAttribute("aria-checked", String(b.dataset.mode === mode));
  });
}
$$(".mode-btn").forEach((b) =>
  b.addEventListener("click", async () => {
    await chrome.storage.local.set({ mode: b.dataset.mode });
    renderMode();
  })
);
renderMode();

// ---------- Connection to the background worker ----------
let port;
let running = false;

let portAlive = false;
let transcriptShown = false; // the saved chat is already on screen

function connect() {
  port = chrome.runtime.connect({ name: "mira-panel" });
  portAlive = true;
  port.onMessage.addListener(onWorkerMessage);
  port.onDisconnect.addListener(() => {
    portAlive = false;
    setTimeout(() => portAlive || connect(), 300);
  });
}
connect();

// Sends to Mira's background, reconnecting first if Chrome restarted it, so
// nothing the user clicks is silently lost.
function post(msg) {
  if (!portAlive) connect();
  try {
    port.postMessage(msg);
  } catch {
    connect();
    port.postMessage(msg);
  }
}

// Keep the service worker awake while a task runs (each message resets its idle timer).
// Keep the worker awake while the panel is open (Chrome stops it after ~30s idle,
// which would drop the connection right when the user clicks something).
setInterval(() => post({ type: "ping" }), 20000);

const messagesEl = $("#messages");
const emptyState = $("#empty-state").cloneNode(true); // shown again after "New chat"
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

function scrollToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// New items always go above the typing indicator.
function addEl(className, text) {
  $("#empty-state")?.remove();
  const el = document.createElement("div");
  el.className = className;
  if (text !== undefined) el.textContent = text;
  messagesEl.insertBefore(el, typing.el.isConnected ? typing.el : null);
  scrollToBottom();
  return el;
}

function addBot() {
  const row = addEl("bot");
  const avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.textContent = "M";
  const body = document.createElement("div");
  body.className = "bot-body";
  row.append(avatar, body);
  return body;
}

// ---------- Typing indicator ("Mira is thinking…") ----------
const typing = {
  el: (() => {
    const el = document.createElement("div");
    el.className = "typing";
    el.innerHTML = '<div class="avatar">M</div><div class="bubble"><span class="dots"><span></span><span></span><span></span></span><span class="label">Thinking</span></div>';
    return el;
  })(),
  timer: null,
  show(label) {
    if (!running) return;
    if (label) this.el.querySelector(".label").textContent = label;
    messagesEl.appendChild(this.el);
    scrollToBottom();
  },
  hide() {
    clearTimeout(this.timer);
    this.el.remove();
  },
  // Hide while text streams in; come back if nothing arrives for a moment.
  pause(label) {
    this.hide();
    this.timer = setTimeout(() => this.show(label), 900);
  },
};

// ---------- Typewriter for streamed text ----------
// The worker sends the full text so far; we reveal it smoothly with a caret.
const streams = new Map();

function streamText(key, text) {
  let s = streams.get(key);
  if (!s) {
    s = { body: addBot(), shown: 0, target: "", frame: 0 };
    s.body.classList.add("streaming");
    streams.set(key, s);
  }
  s.target = text;
  if (reduceMotion) {
    s.shown = text.length;
    s.body.innerHTML = renderMarkdown(text);
    scrollToBottom();
    return;
  }
  if (!s.frame) s.frame = requestAnimationFrame(() => tick(s));
}

function tick(s) {
  const backlog = s.target.length - s.shown;
  if (backlog > 0) {
    // Type faster when we fall behind, so long answers never lag far behind.
    s.shown += Math.max(1, Math.ceil(backlog / 10));
    s.body.innerHTML = renderMarkdown(s.target.slice(0, s.shown));
    const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 80;
    if (nearBottom) scrollToBottom();
    s.frame = requestAnimationFrame(() => tick(s));
  } else {
    s.frame = 0;
  }
}

// Stop the caret on every block once Mira moves on (an action, or the end of the turn).
function finishStreams() {
  for (const s of streams.values()) {
    if (s.frame) cancelAnimationFrame(s.frame);
    s.frame = 0;
    s.shown = s.target.length;
    s.body.innerHTML = renderMarkdown(s.target);
    s.body.classList.remove("streaming");
  }
  streams.clear();
}

function addStep(text, error) {
  let box = typing.el.isConnected ? typing.el.previousElementSibling : messagesEl.lastElementChild;
  if (!box?.classList.contains("steps")) box = addEl("steps");
  const step = document.createElement("div");
  step.className = error ? "step err" : "step";
  step.textContent = text;
  box.appendChild(step);
  scrollToBottom();
}

function onWorkerMessage(msg) {
  switch (msg.type) {
    case "state":
      setRunning(msg.running);
      break;
    case "text":
      typing.pause("Working on it");
      streamText(msg.key, msg.text);
      break;
    case "note":
      finishStreams();
      addEl("note", msg.text);
      typing.show("Working on it");
      break;
    case "activity":
      finishStreams();
      addStep(msg.text, msg.error);
      typing.show("Working on it");
      break;
    case "approvalRequest":
      finishStreams();
      typing.hide();
      showApproval(msg);
      break;
    case "approvalResolved": {
      const card = document.querySelector(`[data-approval="${msg.id}"]`);
      card?.classList.add("done");
      card?.querySelectorAll("button").forEach((b) => (b.disabled = true));
      if (card && msg.expired) {
        card.appendChild(textDiv("risk", "This request is no longer active (Mira was restarted). Ask Mira to continue and it will check again."));
      } else if (card && msg.decision === "timeout") {
        card.appendChild(textDiv("risk", "No answer for 15 minutes, so Mira skipped this step."));
      }
      if (!msg.expired) typing.show();
      break;
    }
    case "error":
      finishStreams();
      addEl("error", msg.text);
      break;
    case "ack": {
      const entry = unconfirmed.get(msg.id);
      if (entry) {
        clearTimeout(entry.timer);
        unconfirmed.delete(msg.id);
      }
      break;
    }
    case "transcript":
      // After a reconnect the worker re-sends the chat; it's already on screen.
      if (!msg.replace && transcriptShown) break;
      transcriptShown = true;
      renderTranscript(msg.items, msg.replace);
      break;
    case "account":
      renderAccount(msg.account);
      break;
    case "autoStatus":
      refreshAutopilot();
      break;
    case "info": // e.g. "Mira was updated to version 0.2.0." (not part of the chat)
      addEl("note", msg.text);
      break;
    case "insight":
      showInsight(msg.insight);
      break;
    case "checkIn":
      showCheckIn(msg);
      break;
    case "report":
    case "posts":
      showCard(msg.type, msg.data);
      break;
    case "cleared": {
      finishStreams();
      typing.hide();
      messagesEl.innerHTML = "";
      transcriptShown = true; // the screen now matches the (empty) chat
      const empty = emptyState.cloneNode(true);
      fillExamples(empty);
      messagesEl.appendChild(empty);
      break;
    }
  }
}

function setRunning(value) {
  running = value;
  $("#stop").classList.toggle("hidden", !value);
  $("#send").classList.toggle("hidden", value);
  $("#status").classList.toggle("busy", value);
  $("#status-text").textContent = value ? "Working…" : "Ready";
  if (value) {
    typing.show("Thinking");
  } else {
    typing.hide();
    finishStreams();
    setTimeout(sendQueued, 300); // let the last reply settle first
  }
}

function showApproval({ id, title, detail, risky }) {
  if (document.querySelector(`[data-approval="${id}"]`)) return; // already shown (re-sent after reopening the panel)
  const card = addEl("approval");
  card.dataset.approval = id;
  const kicker = document.createElement("div");
  kicker.className = "kicker";
  kicker.textContent = risky ? "Sensitive action, needs your OK" : "Needs your OK";
  const t = document.createElement("div");
  t.className = "title";
  t.textContent = title;
  card.append(kicker, t);
  if (detail) {
    const d = document.createElement("div");
    d.textContent = detail;
    card.appendChild(d);
  }
  if (risky) {
    const r = document.createElement("div");
    r.className = "risk";
    r.textContent = "This looks like it could spend money, publish, delete or send something. Check it carefully.";
    card.appendChild(r);
  }
  const row = document.createElement("div");
  row.className = "row";
  const buttons = [
    ["Approve", "primary", "approve"],
    ["Skip", "ghost", "skip"],
  ];
  if (!risky) buttons.push(["Approve all for this task", "ghost", "approveAll"]);
  for (const [label, cls, decision] of buttons) {
    const b = document.createElement("button");
    b.className = `${cls} small`;
    b.textContent = label;
    b.addEventListener("click", () => {
      // Lock the card right away so a double click can't answer twice.
      row.querySelectorAll("button").forEach((x) => (x.disabled = true));
      b.textContent = decision === "skip" ? "Skipping…" : "Approved…";
      post({ type: "approval", id, decision });
    });
    row.appendChild(b);
  }
  card.appendChild(row);
  scrollToBottom();
}

// ---------- Saved chats ----------

// Rebuilds a saved chat in the panel. Without `replace` (the panel just
// opened), it goes above anything already shown, such as new insight cards.
function renderTranscript(items, replace) {
  finishStreams();
  if (replace) {
    typing.hide();
    messagesEl.innerHTML = "";
  }
  $("#empty-state")?.remove();
  const frag = document.createDocumentFragment();
  let steps = null;
  for (const item of items) {
    if (item.kind === "step" || item.kind === "stepError") {
      if (!steps) {
        steps = document.createElement("div");
        steps.className = "steps";
        frag.appendChild(steps);
      }
      steps.appendChild(textDiv(item.kind === "stepError" ? "step err" : "step", item.text));
      continue;
    }
    steps = null;
    if (item.kind === "user") {
      frag.appendChild(textDiv("msg-user", item.text));
    } else if (item.kind === "assistant") {
      const row = document.createElement("div");
      row.className = "bot";
      const body = document.createElement("div");
      body.className = "bot-body";
      body.innerHTML = renderMarkdown(item.text);
      row.append(textDiv("avatar", "M"), body);
      frag.appendChild(row);
    } else if (item.kind === "report" || item.kind === "posts") {
      try {
        const data = JSON.parse(item.text);
        frag.appendChild(item.kind === "report" ? reportCard(data) : postsCard(data));
      } catch {
        // a damaged card is skipped
      }
    } else if (item.kind === "note") {
      frag.appendChild(textDiv("note", item.text));
    } else if (item.kind === "error") {
      frag.appendChild(textDiv("error", item.text));
    }
  }
  messagesEl.prepend(frag);
  scrollToBottom();
}

const historyEl = $("#history");

function relativeDate(ts) {
  const days = Math.floor((Date.now() - ts) / 86400000);
  if (days < 1) return new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (days === 1) return "Yesterday";
  if (days < 7) return new Date(ts).toLocaleDateString([], { weekday: "short" });
  return new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
}

async function openHistory() {
  historyEl.classList.remove("hidden");
  const { chats = [], currentId } = await chrome.runtime.sendMessage({ history: "list" });
  const list = $("#history-list");
  list.innerHTML = "";
  if (!chats.length) {
    list.appendChild(textDiv("history-empty", "No saved chats yet. Your conversations will show up here."));
    return;
  }
  for (const c of chats) {
    const li = document.createElement("li");
    li.className = c.id === currentId ? "history-item current" : "history-item";
    const main = document.createElement("div");
    main.className = "h-main";
    main.append(textDiv("h-title", c.title || "Untitled chat"), textDiv("h-preview", c.preview));
    const del = document.createElement("button");
    del.className = "h-del";
    del.title = "Delete chat";
    del.setAttribute("aria-label", "Delete chat");
    del.appendChild(icon("close", 14));
    del.addEventListener("click", async (e) => {
      e.stopPropagation();
      await chrome.runtime.sendMessage({ history: "delete", id: c.id });
      openHistory();
    });
    li.append(main, textDiv("h-date", relativeDate(c.updatedAt)), del);
    li.addEventListener("click", () => {
      if (running) return;
      post({ type: "loadChat", id: c.id });
      historyEl.classList.add("hidden");
    });
    list.appendChild(li);
  }
}

$("#open-history").addEventListener("click", openHistory);
$("#history-close").addEventListener("click", () => historyEl.classList.add("hidden"));
$("#history-new").addEventListener("click", () => {
  post({ type: "newChat" });
  historyEl.classList.add("hidden");
});

// ---------- Proactive cards ----------
const shownInsights = new Set();

function button(label, cls, onClick) {
  const b = document.createElement("button");
  b.className = `${cls} small`;
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
}

function textDiv(className, text) {
  const d = document.createElement("div");
  d.className = className;
  d.textContent = text;
  return d;
}

function showInsight(insight) {
  if (shownInsights.has(insight.id)) return;
  shownInsights.add(insight.id);
  if (insight.kind === "auto") return showAutopilotReport(insight);
  const card = addEl("insight");
  const finish = () => {
    card.classList.add("done");
    card.querySelectorAll("button").forEach((b) => (b.disabled = true));
    post({ type: "insightDone", id: insight.id });
  };
  const row = document.createElement("div");
  row.className = "row";
  row.append(
    button("Dig in", "primary", () => {
      finish();
      send(insight.task);
    }),
    button("Dismiss", "ghost", finish)
  );
  card.append(
    textDiv("kicker", "Mira noticed"),
    textDiv("headline", insight.headline),
    textDiv("detail", insight.detail),
    textDiv("source", insight.title || insight.url),
    row
  );
}

const SEVERITY_LABEL = { ok: "All good", attention: "Needs attention", urgent: "Urgent" };

// An Autopilot report: severity, headline, summary, key numbers, what Mira did,
// and one-click proposals for things it wasn't allowed to do on its own.
function showAutopilotReport(report) {
  const sev = report.severity || "ok";
  const card = addEl(`insight report ${sev}`);
  const finish = () => {
    card.classList.add("done");
    card.querySelectorAll("button").forEach((b) => (b.disabled = true));
    post({ type: "insightDone", id: report.id });
  };

  const kicker = textDiv("kicker", "");
  const dot = document.createElement("span");
  dot.className = `sev ${sev}`;
  const time = new Date(report.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  kicker.append(dot, document.createTextNode(`${SEVERITY_LABEL[sev]}, ${report.watchName || "Autopilot"} at ${time}`));
  card.append(kicker, textDiv("headline", report.headline));

  if (report.summary) {
    const summary = document.createElement("div");
    summary.className = "summary";
    summary.innerHTML = renderMarkdown(report.summary);
    card.appendChild(summary);
  }

  if (report.metrics?.length) {
    const grid = document.createElement("div");
    grid.className = "metrics";
    for (const m of report.metrics) {
      const box = document.createElement("div");
      box.className = "metric";
      box.append(textDiv("m-name", m.name), textDiv("m-value", m.value));
      if (m.change) box.appendChild(textDiv(`m-change ${changeClass(m.name, m.change)}`, m.change));
      grid.appendChild(box);
    }
    card.appendChild(grid);
  }

  if (report.actions?.length) {
    const details = document.createElement("details");
    const blocked = report.actions.filter((a) => a.blocked).length;
    const summary = document.createElement("summary");
    summary.textContent = `${report.actions.length} step${report.actions.length > 1 ? "s" : ""}${blocked ? ` · ${blocked} blocked by your limits` : ""}`;
    const list = document.createElement("ul");
    for (const a of report.actions) {
      const li = document.createElement("li");
      li.textContent = a.blocked ? `${a.text}: blocked (${a.blocked})` : a.text;
      if (a.blocked) li.className = "blocked";
      list.appendChild(li);
    }
    details.append(summary, list);
    card.appendChild(details);
  }

  for (const p of report.proposals || []) {
    const row = document.createElement("div");
    row.className = "proposal";
    const text = document.createElement("div");
    text.append(textDiv("", p.action), textDiv("p-why", p.reason));
    row.append(
      text,
      button("Do it", "primary", () => {
        send(`Autopilot (${report.watchName}) suggested this: ${p.action}. Reason: ${p.reason}. Please do it now.`);
      })
    );
    card.appendChild(row);
  }

  const row = document.createElement("div");
  row.className = "row";
  row.append(
    button("Discuss", "ghost", () => {
      send(`Let's talk about the latest Autopilot report from "${report.watchName}":\n${report.headline}\n${report.summary || ""}`);
    }),
    button("Dismiss", "ghost", finish)
  );
  card.appendChild(row);
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function showCheckIn({ pages, followUps }) {
  if ($(".checkin")) return;
  const card = addEl("insight checkin");
  const close = () => {
    card.classList.add("done");
    card.querySelectorAll("button").forEach((b) => (b.disabled = true));
    post({ type: "checkInDone" });
  };
  card.append(textDiv("kicker", "Daily check-in"), textDiv("headline", `${greeting()}! Here's what I'd look at today.`));

  if (pages.length) {
    card.append(textDiv("detail", `Your ${pages.length} key dashboard${pages.length > 1 ? "s" : ""}: I'll review them and brief you on what needs attention.`));
  }
  for (const f of followUps) {
    const line = document.createElement("div");
    line.className = "follow";
    const text = document.createElement("span");
    text.textContent = `Follow up: ${f.text}`;
    line.append(
      text,
      button("Check now", "ghost", () => {
        line.remove();
        post({ type: "followUpDone", id: f.id });
        send(`Follow up on this (noted for ${f.due}): ${f.text}`);
      })
    );
    card.appendChild(line);
  }

  const row = document.createElement("div");
  row.className = "row";
  if (pages.length) {
    row.append(
      button("Run my daily check", "primary", () => {
        close();
        send(
          "Run my daily check. Open each of these pages in a new tab, review it, and give me a short prioritized briefing: " +
            "what changed, what needs attention today, and what you recommend. Don't change anything.\n" +
            pages.map((p) => `- ${p}`).join("\n")
        );
      })
    );
  }
  row.append(button("Not today", "ghost", close));
  card.appendChild(row);
}

// Next-step chips at the end of Mira's replies send that step as a message.
messagesEl.addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (chip) send(chip.dataset.send);
});

// ---------- Composer ----------
const input = $("#input");

function autoGrow() {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
}
input.addEventListener("input", autoGrow);

// A message sent while Mira is still busy is queued (not dropped) and goes out
// as soon as Mira finishes. Only the latest one is kept.
let queued = null;

function send(text) {
  text = text.trim();
  if (!text) return;
  input.value = "";
  autoGrow();
  if (running) {
    queued?.note.remove();
    queued = { text, note: addEl("note", `Queued: "${text.length > 80 ? `${text.slice(0, 77)}…` : text}". Mira will do this next.`) };
    return;
  }
  transcriptShown = true;
  const bubble = addEl("msg-user", text);
  deliver(text, bubble);
}

// Each message gets a receipt from Mira. Without one in 4 seconds it's sent
// once more (Mira ignores duplicates); still nothing, and the user gets a Retry.
const unconfirmed = new Map();

async function deliver(text, bubble) {
  const id = crypto.randomUUID();
  const { id: windowId } = await chrome.windows.getCurrent();
  const msg = { type: "chat", id, text, windowId };
  const entry = { tries: 1 };
  unconfirmed.set(id, entry);
  post(msg);
  const check = () => {
    if (!unconfirmed.has(id)) return;
    if (entry.tries < 2) {
      entry.tries++;
      post(msg);
      entry.timer = setTimeout(check, 5000);
      return;
    }
    unconfirmed.delete(id);
    const row = document.createElement("div");
    row.className = "error";
    row.append(document.createTextNode("Mira didn't get that message. "), button("Retry", "ghost", () => {
      row.remove();
      deliver(text, bubble);
    }));
    bubble.after(row);
  };
  entry.timer = setTimeout(check, 4000);
}

function sendQueued() {
  if (!queued || running) return;
  const { text, note } = queued;
  queued = null;
  note.remove();
  send(text);
}

$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  send(input.value);
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    send(input.value);
  }
});
$("#stop").addEventListener("click", () => post({ type: "stop" }));
$("#new-chat").addEventListener("click", () => post({ type: "newChat" }));
messagesEl.addEventListener("click", (e) => {
  const example = e.target.closest(".example");
  if (example) send(example.dataset.send);
});

// ---------- Quick actions ----------

const BUSINESS_TYPES = {
  ecommerce: "Online store / e-commerce",
  service: "Service business (agency, dev studio, consulting…)",
  local: "Local business (clinic, salon, restaurant, trades…)",
  saas: "Software / SaaS / app",
  b2b: "B2B / lead generation",
  creator: "Creator / personal brand / education",
  other: "Something else",
};
const CHANNELS = {
  seo: "SEO", google_ads: "Google Ads", meta_ads: "Meta Ads", tiktok_ads: "TikTok Ads", linkedin_ads: "LinkedIn Ads",
  instagram: "Instagram", facebook: "Facebook", linkedin: "LinkedIn", x: "X (Twitter)", tiktok: "TikTok", youtube: "YouTube",
  email: "Email", google_business: "Google Business Profile", marketplaces: "Marketplaces",
};
const SOCIAL = { instagram: "Instagram", facebook: "Facebook", linkedin: "LinkedIn", x: "X", tiktok: "TikTok", youtube: "YouTube", google_business: "Google Business Profile" };
const isClientRole = (role) => role === "agency" || role === "freelancer";
const shortUrl = (url) => (url || "").replace(/^https?:\/\//, "").replace(/\/$/, "");

// What Mira can do for this business, worded for its type and profile.
function quickActions(acct) {
  const b = acct?.business || {};
  const site = shortUrl(b.website);
  const competitors = (b.competitors || "").split("\n").map((c) => c.trim()).filter(Boolean);
  const channels = (b.channels || []).map((c) => CHANNELS[c]).filter(Boolean);
  const social = (b.channels || []).map((c) => SOCIAL[c]).filter(Boolean);
  const byType = {
    ecommerce: ["target", "Ads that waste money", "Find my worst performing ads and products, and tell me what to change"],
    service: ["phone", "More leads & calls", "Find ways to get more qualified leads and booked calls, starting with my website and ads"],
    local: ["pin", "Google Business Profile", "Check my Google Business Profile and reviews, and tell me how to get more local customers"],
    saas: ["flask", "Pricing & sign-up", "Review my pricing page and sign-up flow, and find where people drop off"],
    b2b: ["phone", "More pipeline", "Find ways to get more qualified leads and demos booked, starting with my website and LinkedIn"],
    creator: ["calendar", "Content plan", "Plan a month of content to grow my audience and sales"],
    other: ["target", "What to fix first", "Look at my website and marketing and tell me what to fix first"],
  }[b.type] || ["target", "What to fix first", "Look at my website and marketing and tell me what to fix first"];
  return [
    { icon: "search", label: "Website & SEO audit", text: `Audit ${site || "my website"} for SEO, speed and conversion, and tell me what to fix first` },
    { icon: "signal", label: "Check my tracking", text: `Check that the tracking on ${site || "my website"} works: pixels, GA4, Google Ads, GTM and UTMs` },
    { icon: "eye", label: "Spy on competitor ads", text: `Show me what ads my competitors${competitors.length ? ` (${competitors.slice(0, 3).join(", ")})` : ""} are running, and what I can learn from them` },
    { icon: "chart", label: "Weekly report", text: `Build this week's marketing report${channels.length ? ` across ${channels.join(", ")}` : " across my channels"}, compared with last week` },
    { icon: "pen", label: "Write social posts", text: `Write this week's social posts for ${social.length ? social.slice(0, 3).join(", ") : "LinkedIn and Instagram"}` },
    { icon: byType[0], label: byType[1], text: byType[2] },
  ];
}

function fillExamples(root = document) {
  const box = root.querySelector?.(".examples");
  if (!box) return;
  box.innerHTML = "";
  for (const q of quickActions(currentAccount).slice(0, 5)) {
    const b = document.createElement("button");
    b.className = "example";
    b.dataset.send = q.text;
    const label = document.createElement("span");
    label.className = "ex-text";
    label.append(textDiv("ex-label", q.label), textDiv("ex-detail", q.text));
    b.append(icon(q.icon), label, icon("chevron", 14));
    b.title = q.text;
    box.appendChild(b);
  }
}

const quickBtn = $("#quick");
const quickMenu = $("#quick-menu");
function closeQuick() {
  quickMenu.classList.add("hidden");
  quickBtn.setAttribute("aria-expanded", "false");
}
quickBtn.addEventListener("click", () => {
  if (!quickMenu.classList.contains("hidden")) return closeQuick();
  quickMenu.innerHTML = "";
  for (const q of quickActions(currentAccount)) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "quick-item";
    item.setAttribute("role", "menuitem");
    item.title = q.text;
    item.append(icon(q.icon), textDiv("q-label", q.label));
    item.addEventListener("click", () => {
      closeQuick();
      send(q.text);
    });
    quickMenu.appendChild(item);
  }
  quickMenu.classList.remove("hidden");
  quickBtn.setAttribute("aria-expanded", "true");
  quickMenu.querySelector("button")?.focus();
});
document.addEventListener("click", (e) => {
  if (!quickMenu.contains(e.target) && !quickBtn.contains(e.target)) closeQuick();
});
document.addEventListener("keydown", (e) => e.key === "Escape" && closeQuick());

// ---------- Report and social post cards ----------

const POST_LIMITS = { x: 280, threads: 500, linkedin: 3000, instagram: 2200, tiktok: 2200, facebook: 63206, youtube: 5000, google_business: 1500 };
const PLATFORM_NAMES = { linkedin: "LinkedIn", x: "X", instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok", threads: "Threads", youtube: "YouTube", google_business: "Google Business Profile" };

function reportText(r) {
  const out = [r.title, r.period, "", r.summary, ""];
  for (const c of r.channels || []) {
    out.push(c.name.toUpperCase());
    for (const m of c.metrics || []) out.push(`- ${m.name}: ${m.value}${m.change ? ` (${m.change})` : ""}`);
    if (c.notes) out.push(c.notes);
    out.push("");
  }
  const list = (title, items) => items?.length && out.push(title.toUpperCase(), ...items.map((i) => `- ${i}`), "");
  list("Wins", r.wins);
  list("Issues", r.issues);
  list("Next steps", r.next_steps);
  return out.join("\n").trim();
}

// A standalone, printable HTML version of the report (it can be saved as PDF from the browser).
function reportHtml(r) {
  const e = escapeHtml;
  const metric = (m) => `<td><div class="n">${e(m.name)}</div><div class="v">${e(m.value)}</div>${m.change ? `<div class="c ${changeClass(m.name, m.change)}">${e(m.change)}</div>` : ""}</td>`;
  const list = (title, items) => (items?.length ? `<h2>${title}</h2><ul>${items.map((i) => `<li>${e(i)}</li>`).join("")}</ul>` : "");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${e(r.title)}</title><style>
body{font:15px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#17171f;max-width:760px;margin:40px auto;padding:0 20px}
h1{font-size:26px;margin:0}.period{color:#6c6c80;margin:4px 0 20px}h2{font-size:17px;margin:28px 0 8px}
table{border-collapse:separate;border-spacing:8px;margin:0 -8px}td{background:#f3f3f8;border-radius:10px;padding:10px 12px;vertical-align:top;min-width:110px}
.n{font-size:12px;color:#6c6c80}.v{font-size:18px;font-weight:700}.c{font-size:12px;font-weight:600}.up{color:#1f9d63}.down{color:#e04848}.notes{color:#3a3a48}
</style></head><body><h1>${e(r.title)}</h1><div class="period">${e(r.period)}</div><p>${e(r.summary)}</p>${(r.channels || [])
    .map((c) => `<h2>${e(c.name)}</h2>${c.metrics?.length ? `<table><tr>${c.metrics.map(metric).join("")}</tr></table>` : ""}${c.notes ? `<p class="notes">${e(c.notes)}</p>` : ""}`)
    .join("")}${list("Wins", r.wins)}${list("Issues", r.issues)}${list("Next steps", r.next_steps)}</body></html>`;
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    const old = btn.textContent;
    btn.textContent = "Copied";
    setTimeout(() => (btn.textContent = old), 1500);
  } catch {
    btn.textContent = "Couldn't copy";
  }
}

function download(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// For costs, bounce rate and the like, going down is good news.
const LOWER_IS_BETTER = /cost|cpc|cpl|cpa|cpm|cpi|bounce|refund|return rate|churn|unsubscrib|complaint|no-show|response time|load time|lcp|cls/i;
function changeClass(name, change) {
  const dir = /^\+/.test(change) ? 1 : /^[-−]/.test(change) ? -1 : 0;
  if (!dir) return "";
  return (LOWER_IS_BETTER.test(name) ? -dir : dir) > 0 ? "up" : "down";
}

function metricsGrid(metrics) {
  const grid = document.createElement("div");
  grid.className = "metrics";
  for (const m of metrics) {
    const box = document.createElement("div");
    box.className = "metric";
    box.append(textDiv("m-name", m.name), textDiv("m-value", m.value));
    if (m.change) box.appendChild(textDiv(`m-change ${changeClass(m.name, m.change)}`, m.change));
    grid.appendChild(box);
  }
  return grid;
}

function reportCard(r) {
  const card = document.createElement("div");
  card.className = "insight report mkt-report";
  card.append(textDiv("kicker", "Report"), textDiv("headline", r.title || "Report"));
  if (r.period) card.appendChild(textDiv("period", r.period));
  if (r.summary) card.appendChild(textDiv("detail", r.summary));
  for (const c of r.channels || []) {
    const sec = document.createElement("div");
    sec.className = "channel";
    sec.appendChild(textDiv("ch-name", c.name));
    if (c.metrics?.length) sec.appendChild(metricsGrid(c.metrics));
    if (c.notes) sec.appendChild(textDiv("detail", c.notes));
    card.appendChild(sec);
  }
  for (const [title, items] of [["Wins", r.wins], ["Issues", r.issues], ["Next steps", r.next_steps]]) {
    if (!items?.length) continue;
    const sec = document.createElement("div");
    sec.className = "channel";
    sec.appendChild(textDiv("ch-name", title));
    const ul = document.createElement("ul");
    for (const i of items) ul.appendChild(Object.assign(document.createElement("li"), { textContent: i }));
    sec.appendChild(ul);
    card.appendChild(sec);
  }
  const row = document.createElement("div");
  row.className = "row";
  const slug = (r.title || "report").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "report";
  const copy = button("Copy", "ghost", () => copyText(reportText(r), copy));
  row.append(copy, button("Download", "ghost", () => download(`${slug}.html`, reportHtml(r), "text/html")));
  card.appendChild(row);
  return card;
}

function postsCard(posts) {
  const wrap = document.createElement("div");
  wrap.className = "posts";
  for (const p of posts) {
    const name = PLATFORM_NAMES[p.platform] || p.platform;
    const full = `${p.text}${p.hashtags?.length ? `\n\n${p.hashtags.map((h) => `#${h.replace(/^#/, "")}`).join(" ")}` : ""}`;
    const limit = POST_LIMITS[p.platform];
    const card = document.createElement("div");
    card.className = "insight post-card";
    const head = textDiv("kicker", "");
    head.append(textDiv(`platform p-${p.platform}`, name), document.createTextNode(p.best_time ? ` · ${p.best_time}` : ""));
    const count = textDiv(`p-count${limit && full.length > limit ? " over" : ""}`, `${full.length}${limit ? ` / ${limit}` : ""} characters${limit && full.length > limit ? " · too long" : ""}`);
    card.append(head, textDiv("p-text", full));
    if (p.visual) card.appendChild(textDiv("p-visual", `Visual: ${p.visual}`));
    card.appendChild(count);
    const row = document.createElement("div");
    row.className = "row";
    const copy = button("Copy", "ghost", () => copyText(full, copy));
    row.append(
      copy,
      button("Post now", "ghost", () => send(`Post this on ${name} now, exactly as written:\n\n${full}`)),
      button("Schedule", "primary", () => send(`Schedule this ${name} post for ${p.best_time || "the best time this week"}, exactly as written:\n\n${full}`))
    );
    card.appendChild(row);
    wrap.appendChild(card);
  }
  return wrap;
}

function showCard(kind, data) {
  finishStreams();
  $("#empty-state")?.remove();
  messagesEl.appendChild(kind === "report" ? reportCard(data) : postsCard(data));
  scrollToBottom();
}

// ---------- Minimal, safe markdown ----------
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function inline(s) {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
}

function renderMarkdown(src) {
  const lines = src.split("\n");
  let html = "";
  let list = null;
  let para = [];
  let inCode = false;
  let code = [];
  const chips = [];

  const flushPara = () => {
    if (para.length) html += `<p>${para.map(inline).join("<br>")}</p>`;
    para = [];
  };
  const closeList = () => {
    if (list) html += `</${list}>`;
    list = null;
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      if (inCode) {
        html += `<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`;
        code = [];
      } else {
        flushPara();
        closeList();
      }
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      code.push(line);
      continue;
    }
    const nextStep = line.match(/^\s*(?:→|->)\s+(.*)/);
    if (nextStep) {
      flushPara();
      closeList();
      chips.push(nextStep[1].trim());
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.*)/);
    const bullet = line.match(/^\s*[-*]\s+(.*)/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)/);
    if (heading) {
      flushPara();
      closeList();
      html += `<h4>${inline(heading[1])}</h4>`;
    } else if (bullet || numbered) {
      flushPara();
      const kind = bullet ? "ul" : "ol";
      if (list !== kind) {
        closeList();
        html += `<${kind}>`;
        list = kind;
      }
      html += `<li>${inline((bullet || numbered)[1])}</li>`;
    } else if (!line.trim()) {
      flushPara();
      closeList();
    } else {
      closeList();
      para.push(line);
    }
  }
  if (inCode) html += `<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`;
  flushPara();
  closeList();
  if (chips.length) {
    const buttons = chips.map((c) => `<button class="chip" data-send="${escapeHtml(c.replace(/\*\*/g, ""))}">${inline(c)}</button>`);
    html += `<div class="chips">${buttons.join("")}</div>`;
  }
  return html;
}

// ---------- Settings ----------
async function loadSettings() {
  const s = await chrome.storage.local.get(["maxSteps", "showCursor"]);
  $("#set-cursor").checked = s.showCursor !== false;
  $("#set-steps").value = s.maxSteps || DEFAULTS.maxSteps;
  renderAccount(await chrome.runtime.sendMessage({ account: "get" }));

  const defaults = await chrome.runtime.sendMessage({ defaults: true });
  const p = { ...defaults, ...(await chrome.storage.local.get(Object.keys(defaults))) };
  $("#set-proactive").checked = p.proactive;
  $("#set-cap").value = p.proactiveCap;
  $("#set-sites").value = p.sites;
  $("#set-daily").value = p.dailyPages;
  $("#mem-chats").checked = p.saveChats;
  $("#mem-days").value = String(p.historyDays);
  $("#mem-notes").checked = p.autoNotes;
  $("#ap-enabled").checked = p.autoEnabled;
  $("#ap-sites").value = p.autoSites;
  $("#ap-alerts").value = p.autoAlerts;
  renderNotes();
  renderHistoryCount();
  refreshAutopilot();
}

// ---------- Autopilot ----------

const TEMPLATES = {
  weekly: {
    name: "Weekly marketing report",
    every: 10080,
    goal: "Build the weekly marketing report: for each page (analytics, ads, search, social, CRM or store), read the last 7 days against the 7 days before: traffic, leads or sales, conversion rate, spend, cost per lead or purchase, ROAS. Summarize what went well, what went badly and why, and the 3 things to do next week, in plain language I can send to my client or boss.",
    actions: { click: true, edit: false, risky: false, login: false },
  },
  leads: {
    name: "Leads & bookings",
    every: 240,
    goal: "Check new leads, form submissions, booked calls and messages (CRM, inbox, booking tool). Flag leads waiting more than 2 hours for a reply, a drop in leads versus the same day last week, rising cost per lead, and no-shows. Draft short follow-up messages in your report.",
    actions: { click: true, edit: false, risky: false, login: false },
  },
  seo: {
    name: "SEO & website health",
    every: 1440,
    goal: "Check Search Console (clicks, impressions, average position, indexing and page experience problems) and the website's key pages: are they up, fast, and is the main call to action working? Flag drops in clicks or rankings, new errors, and pages that stopped being indexed.",
    actions: { click: true, edit: false, risky: false, login: false },
  },
  competitors: {
    name: "Competitor ads watch",
    every: 10080,
    goal: "Look at my competitors' ads in the ad libraries (pages below). Note new ads, offers, hooks and landing pages since last week, which ads have run longest, and any price or positioning changes. Suggest 3 things I should test in response.",
    actions: { click: true, edit: false, risky: false, login: false },
  },
  social: {
    name: "Social media check",
    every: 1440,
    goal: "Check my social accounts and their insights: new comments and messages waiting for a reply, follower growth, and which recent posts did best and worst. Flag negative comments, and draft replies and one post idea based on what worked.",
    actions: { click: true, edit: false, risky: false, login: false },
  },
  ads: {
    name: "Ads health",
    every: 60,
    goal: "Check spend, results and ROAS (or cost per purchase) for active campaigns and ad sets, today and over the last 7 days. Flag anything spending without results, ROAS below my target, disapproved or limited ads, and budgets running out.",
    actions: { click: true, edit: false, risky: false, login: false },
  },
  orders: {
    name: "Orders & fulfillment",
    every: 120,
    goal: "Check new and unfulfilled orders. Flag orders older than 2 days that haven't shipped, payment problems, refunds and chargebacks.",
    actions: { click: true, edit: false, risky: false, login: false },
  },
  store: {
    name: "Store health",
    every: 240,
    goal: "Check today's sales, sessions and conversion rate against yesterday and the same day last week. Flag best sellers that are out of stock or running low, and any store warnings.",
    actions: { click: true, edit: false, risky: false, login: false },
  },
  reviews: {
    name: "Reviews & customer messages",
    every: 240,
    goal: "Check new reviews, customer messages and support tickets. Flag negative reviews and messages waiting more than a day, and draft short replies in your report.",
    actions: { click: true, edit: false, risky: false, login: false },
  },
};

let editingWatch = null;

function everyLabel(min) {
  if (min < 60) return `every ${min} min`;
  if (min === 60) return "every hour";
  if (min < 1440) return `every ${min / 60} h`;
  if (min < 10080) return "daily";
  return "weekly";
}

function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
}

async function refreshAutopilot() {
  const status = await chrome.runtime.sendMessage({ auto: "status" });
  if (!status || status.error) return;
  const enabled = $("#ap-enabled").checked;
  const badge = $("#ap-status");
  badge.className = `ap-status ${status.running ? "busy" : enabled ? "on" : ""}`;
  badge.textContent = status.running ? `Running "${status.running.name}"…` : enabled ? "On" : "Off";

  const list = $("#ap-list");
  list.innerHTML = "";
  if (!status.watches.length) {
    list.appendChild(textDiv("muted small", "No routines yet. Add one, or start from a template like the weekly marketing report."));
    return;
  }
  for (const w of status.watches) {
    const li = document.createElement("li");
    li.className = w.enabled ? "ap-item" : "ap-item off";
    const top = document.createElement("div");
    top.className = "ap-top";
    // Agencies see which client each routine works for.
    const forBiz = (currentAccount?.businesses?.length || 0) > 1 ? currentAccount.businesses.find((b) => b.id === w.businessId)?.name : "";
    top.append(textDiv("ap-name", forBiz ? `${w.name} · ${forBiz}` : w.name), textDiv("ap-meta", w.enabled ? everyLabel(w.every) : "Off"));
    li.appendChild(top);

    const last = document.createElement("div");
    last.className = "ap-last";
    if (status.running?.id === w.id) {
      last.textContent = "Running now…";
    } else if (w.last) {
      const dot = document.createElement("span");
      dot.className = `sev ${w.last.severity || "ok"}`;
      last.append(dot, document.createTextNode(`${w.last.headline} · ${ago(w.last.at)}`));
    } else {
      last.textContent = "Hasn't run yet.";
    }
    li.appendChild(last);

    const row = document.createElement("div");
    row.className = "row";
    row.append(
      button("Run now", "ghost", async () => {
        await chrome.runtime.sendMessage({ auto: "runNow", id: w.id });
        refreshAutopilot();
      }),
      button("Edit", "ghost", () => openEditor(w)),
      button("Delete", "ghost", async () => {
        if (!confirm(`Delete the "${w.name}" routine?`)) return;
        await chrome.runtime.sendMessage({ auto: "delete", id: w.id });
        refreshAutopilot();
      })
    );
    li.appendChild(row);
    list.appendChild(li);
  }
}

function openEditor(watch) {
  editingWatch = watch || null;
  const w = watch || { name: "", every: 60, pages: "", goal: "", actions: { click: true, edit: false, risky: false, login: false }, maxSteps: 15, enabled: true };
  $("#ap-template").value = "";
  $("#ap-template").parentElement.querySelector('label[for="ap-template"]').classList.toggle("hidden", !!watch);
  $("#ap-template").classList.toggle("hidden", !!watch);
  $("#ap-name").value = w.name;
  $("#ap-every").value = String(w.every);
  $("#ap-pages").value = w.pages;
  $("#ap-goal").value = w.goal;
  $("#ap-click").checked = w.actions.click;
  $("#ap-edit").checked = w.actions.edit;
  $("#ap-risky").checked = w.actions.risky;
  $("#ap-login").checked = w.actions.login;
  $("#ap-steps").value = w.maxSteps;
  $("#ap-on").checked = w.enabled;
  $("#ap-risky-warn").classList.toggle("hidden", !w.actions.risky);
  $("#ap-editor").classList.remove("hidden");
  $("#ap-name").focus();
}

$("#ap-add").addEventListener("click", () => openEditor(null));
$("#ap-editor-cancel").addEventListener("click", () => $("#ap-editor").classList.add("hidden"));
$("#ap-risky").addEventListener("change", (e) => $("#ap-risky-warn").classList.toggle("hidden", !e.target.checked));
$("#ap-template").addEventListener("change", (e) => {
  const t = TEMPLATES[e.target.value];
  if (!t) return;
  $("#ap-name").value = t.name;
  $("#ap-every").value = String(t.every);
  $("#ap-goal").value = t.goal;
  $("#ap-click").checked = t.actions.click;
  $("#ap-edit").checked = t.actions.edit;
  $("#ap-risky").checked = t.actions.risky;
  $("#ap-login").checked = t.actions.login;
  $("#ap-risky-warn").classList.add("hidden");
});

$("#ap-editor-save").addEventListener("click", async () => {
  if (!$("#ap-pages").value.trim()) return showMsg("#ap-msg", "Add at least one page for the routine to check.", false);
  const watch = {
    ...(editingWatch || {}),
    name: $("#ap-name").value.trim() || "Routine",
    every: Number($("#ap-every").value),
    pages: $("#ap-pages").value.trim(),
    goal: $("#ap-goal").value.trim(),
    actions: { click: $("#ap-click").checked, edit: $("#ap-edit").checked, risky: $("#ap-risky").checked, login: $("#ap-login").checked },
    maxSteps: Number($("#ap-steps").value) || 15,
    enabled: $("#ap-on").checked,
  };
  const r = await chrome.runtime.sendMessage({ auto: "save", watch });
  if (r?.error) return showMsg("#ap-msg", r.error, false);
  $("#ap-editor").classList.add("hidden");
  // Warn about pages Autopilot won't be allowed to open.
  const sites = $("#ap-sites").value.split("\n").map((s) => s.trim()).filter(Boolean);
  const outside = watch.pages.split("\n").map((p) => p.trim()).filter(Boolean).filter((p) => {
    try {
      const host = new URL(p).hostname;
      return !sites.some((s) => {
        const d = s.replace(/^https?:\/\//, "").replace(/^\*\./, "").split(/[/:]/)[0];
        return host === d || host.endsWith(`.${d}`);
      });
    } catch {
      return true;
    }
  });
  showMsg("#ap-msg", outside.length ? `Saved, but these pages aren't on your allowed sites, so they'll be skipped: ${outside.join(", ")}` : "Routine saved.", !outside.length);
  refreshAutopilot();
});

$("#ap-save").addEventListener("click", async () => {
  await chrome.storage.local.set({ autoEnabled: $("#ap-enabled").checked, autoSites: $("#ap-sites").value.trim(), autoAlerts: $("#ap-alerts").value });
  showMsg("#ap-msg", $("#ap-enabled").checked ? "Saved. Autopilot is on." : "Saved. Autopilot is off.", true);
  refreshAutopilot();
});

async function renderHistoryCount() {
  const { chats = [] } = await chrome.runtime.sendMessage({ history: "list" });
  $("#history-count").textContent = chats.length ? `${chats.length} saved chat${chats.length > 1 ? "s" : ""}. Open them from the history button in the chat box.` : "No saved chats.";
}

$("#mem-save").addEventListener("click", async () => {
  const days = parseInt($("#mem-days").value, 10);
  await chrome.storage.local.set({ saveChats: $("#mem-chats").checked, historyDays: days, autoNotes: $("#mem-notes").checked });
  await chrome.runtime.sendMessage({ history: "prune", days });
  showMsg("#mem-msg", "Saved.", true);
  renderHistoryCount();
});

$("#note-add").addEventListener("click", async () => {
  const text = $("#note-text").value.trim();
  if (!text) return;
  const r = await chrome.runtime.sendMessage({ notes: "add", text, category: $("#note-cat").value });
  if (r?.error) return showMsg("#mem-msg", r.error, false);
  $("#note-text").value = "";
  renderNotes();
});
$("#note-text").addEventListener("keydown", (e) => e.key === "Enter" && $("#note-add").click());

$("#notes-clear").addEventListener("click", async () => {
  if (!confirm("Delete everything Mira has noted about your business?")) return;
  await chrome.runtime.sendMessage({ notes: "clear" });
  renderNotes();
});

$("#history-clear").addEventListener("click", async () => {
  if (!confirm("Delete all saved chats? This can't be undone.")) return;
  await chrome.runtime.sendMessage({ history: "clear" });
  renderHistoryCount();
});

$("#set-save-proactive").addEventListener("click", async () => {
  await chrome.storage.local.set({
    proactive: $("#set-proactive").checked,
    proactiveCap: Math.min(200, Math.max(0, parseInt($("#set-cap").value, 10) || 0)),
    sites: $("#set-sites").value.trim(),
    dailyPages: $("#set-daily").value.trim(),
  });
  showMsg("#proactive-msg", "Saved.", true);
});

async function renderNotes() {
  const { notes = [] } = await chrome.runtime.sendMessage({ notes: "list" });
  const list = $("#notes-list");
  list.innerHTML = "";
  if (!notes.length) {
    list.appendChild(textDiv("muted small", "Nothing yet. Mira saves notes as it learns about your business."));
    return;
  }
  for (const n of [...notes].reverse()) {
    const li = document.createElement("li");
    li.className = "note-item";
    const body = document.createElement("div");
    body.className = "txt";
    body.append(textDiv("", n.text), textDiv("meta", `${n.date}${n.due ? ` · follow up ${n.due}` : ""}`));
    li.append(
      textDiv("tag", n.category.replace("_", " ")),
      body,
      button("Forget", "ghost", async () => {
        await chrome.runtime.sendMessage({ notes: "delete", id: n.id });
        renderNotes();
      })
    );
    list.appendChild(li);
  }
}

$("#set-save").addEventListener("click", async () => {
  const steps = Math.min(200, Math.max(5, parseInt($("#set-steps").value, 10) || DEFAULTS.maxSteps));
  await chrome.storage.local.set({ maxSteps: steps, showCursor: $("#set-cursor").checked });
  showMsg("#set-msg", "Saved.", true);
});

// ---------- Account and businesses ----------
let currentAccount = null;

function renderAccount(acct) {
  if (!acct || acct.error) return;
  currentAccount = acct;
  $("#signin").classList.toggle("hidden", !!acct.signedIn);
  $("#bizbar").classList.toggle("hidden", !acct.signedIn);
  if (acct.accountsUrl) $("#signin-note").textContent = `A new tab opens at ${new URL(acct.accountsUrl).host}. Come back here when you're done.`;
  if (!acct.signedIn) return;

  const clients = isClientRole(acct.user?.role);
  const noun = clients ? "client" : "business";
  const select = $("#biz-select");
  select.innerHTML = "";
  select.setAttribute("aria-label", clients ? "Client" : "Business");
  for (const b of acct.businesses || []) select.appendChild(new Option(b.name, b.id, false, b.id === acct.businessId));
  $("#biz-current").textContent = acct.business?.name || (clients ? "Client" : "Business");
  select.appendChild(new Option(`+ Add a ${noun}…`, "__add"));
  select.appendChild(new Option(`Manage ${clients ? "clients" : "businesses"}…`, "__manage"));

  const used = acct.usage?.usedUsd || 0;
  const quota = acct.usage?.quotaUsd || 0;
  const pct = quota > 0 ? Math.min(100, Math.round((used / quota) * 100)) : 100;
  const mini = $("#usage-mini");
  mini.textContent = `${pct}% used`;
  mini.title = `AI usage this month: $${used.toFixed(2)} of $${quota.toFixed(2)}`;
  mini.classList.toggle("low", pct >= 90);

  $("#acct-email").textContent = acct.user?.email || "";
  $("#acct-plan").textContent = acct.plan?.name || "No plan";
  $("#acct-usage-fill").style.width = `${pct}%`;
  $("#acct-usage-fill").classList.toggle("full", pct >= 90);
  $("#acct-usage-text").textContent = `AI usage this month: ${pct}% ($${used.toFixed(2)} of $${quota.toFixed(2)})`;
  $("#biz-title").textContent = clients ? "This client" : "This business";
  $("#biz-name-label").textContent = clients ? "Client name" : "Business name";
  $("#set-role").value = acct.user?.role || "owner";
  renderBusinessForm(acct.business);
  fillExamples();
  renderSetup(acct);
}

// The business (or client) profile form in Settings. Fields the user is
// editing right now aren't overwritten by a refresh.
let channelChoice = [];
function renderBusinessForm(b) {
  if (!b) return;
  const typeSelect = $("#biz-type");
  if (!typeSelect.options.length) for (const [id, label] of Object.entries(BUSINESS_TYPES)) typeSelect.appendChild(new Option(label, id));
  const fields = { "#biz-name": b.name, "#biz-type": b.type || "other", "#biz-website": b.website, "#set-about": b.about, "#biz-goals": b.goals, "#biz-competitors": b.competitors };
  const editing = $("#view-settings").contains(document.activeElement) && document.activeElement.closest(".card")?.contains($("#biz-name"));
  if (editing) return;
  for (const [sel, value] of Object.entries(fields)) $(sel).value = value || "";
  channelChoice = [...(b.channels || [])];
  const box = $("#biz-channels");
  box.innerHTML = "";
  for (const [id, label] of Object.entries(CHANNELS)) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "channel-chip";
    chip.textContent = label;
    chip.setAttribute("aria-pressed", String(channelChoice.includes(id)));
    chip.addEventListener("click", () => {
      channelChoice = channelChoice.includes(id) ? channelChoice.filter((c) => c !== id) : [...channelChoice, id];
      chip.setAttribute("aria-pressed", String(channelChoice.includes(id)));
    });
    box.appendChild(chip);
  }
}

$("#set-role").addEventListener("change", async (e) => {
  const r = await chrome.runtime.sendMessage({ account: "setRole", role: e.target.value });
  if (r?.error) return showMsg("#about-msg", r.error, false);
  renderAccount(await chrome.runtime.sendMessage({ account: "get" }));
});

// ---------- First-run setup: role, then the first business or client ----------

function renderSetup(acct) {
  const setup = $("#setup");
  chrome.storage.local.get("setupSkipped").then(({ setupSkipped }) => {
    const show = acct.signedIn && acct.plan && !acct.user?.role && !setupSkipped;
    setup.classList.toggle("hidden", !show);
    if (!show) return;
    const typeSelect = $("#setup-type");
    if (!typeSelect.options.length) for (const [id, label] of Object.entries(BUSINESS_TYPES)) typeSelect.appendChild(new Option(label, id));
  });
}

let setupRole = "owner";
for (const b of document.querySelectorAll(".role-btn")) {
  b.addEventListener("click", () => {
    setupRole = b.dataset.role;
    const clients = isClientRole(setupRole);
    const biz = currentAccount?.business || {};
    $("#setup-biz-title").textContent = clients ? "Your first client" : setupRole === "in_house" ? "About your company" : "About your business";
    $("#setup-biz-sub").textContent = clients
      ? "Each client gets its own workspace: chats, notes and routines. Add more clients from the menu at the top."
      : "A few details so Mira's advice fits. You can change them in Settings.";
    $("#setup-name-label").textContent = clients ? "Client name" : setupRole === "in_house" ? "Company name" : "Business name";
    $("#setup-name").value = biz.name && biz.name !== "My business" ? biz.name : "";
    $("#setup-type").value = biz.type && biz.type !== "other" ? biz.type : clients ? "service" : "ecommerce";
    $("#setup-website").value = biz.website || "";
    $("#setup-goals").value = biz.goals || "";
    $("#setup-role").classList.add("hidden");
    $("#setup-biz").classList.remove("hidden");
    $("#setup-name").focus();
  });
}

$("#setup-save").addEventListener("click", async () => {
  const fields = { type: $("#setup-type").value, website: $("#setup-website").value.trim(), goals: $("#setup-goals").value.trim() };
  const name = $("#setup-name").value.trim();
  if (name) fields.name = name;
  $("#setup-save").disabled = true;
  try {
    let r = await chrome.runtime.sendMessage({ account: "saveBusiness", fields });
    if (r?.error) throw new Error(r.error);
    r = await chrome.runtime.sendMessage({ account: "setRole", role: setupRole });
    if (r?.error) throw new Error(r.error);
    renderAccount(await chrome.runtime.sendMessage({ account: "get" }));
  } catch (err) {
    showMsg("#setup-msg", err.message, false);
  }
  $("#setup-save").disabled = false;
});

$("#setup-skip").addEventListener("click", async () => {
  await chrome.storage.local.set({ setupSkipped: true });
  $("#setup").classList.add("hidden");
});

const openAccounts = (path) => chrome.tabs.create({ url: `${currentAccount?.accountsUrl || "https://accounts.dreamymonk.xyz"}${path}` });

$("#signin-btn").addEventListener("click", () => chrome.tabs.create({ url: currentAccount?.connectUrl || `https://accounts.dreamymonk.xyz/extension/connect?ext=${chrome.runtime.id}` }));
$("#acct-manage").addEventListener("click", () => openAccounts("/account"));
$("#acct-signout").addEventListener("click", async () => {
  if (!confirm("Sign out of Mira on this browser?")) return;
  await chrome.runtime.sendMessage({ account: "signOut" });
  renderAccount(await chrome.runtime.sendMessage({ account: "get" }));
});

$("#biz-select").addEventListener("change", (e) => {
  if (e.target.value === "__manage") {
    e.target.value = currentAccount?.businessId || "";
    return openAccounts("/account");
  }
  if (e.target.value === "__add") {
    e.target.value = currentAccount?.businessId || "";
    if (running) return;
    const clients = isClientRole(currentAccount?.user?.role);
    const name = prompt(clients ? "Client name:" : "Business name:");
    if (!name?.trim()) return;
    chrome.runtime.sendMessage({ account: "addBusiness", name: name.trim() }).then(async (r) => {
      if (r?.error) return alert(r.error);
      renderAccount(await chrome.runtime.sendMessage({ account: "get" }));
      // Straight to the new workspace's profile, so Mira knows who it's for.
      document.querySelector('.tab[data-view="settings"]').click();
      showSettingsSection("workspace");
      $("#biz-website").focus();
    });
    return;
  }
  if (running) {
    e.target.value = currentAccount?.businessId || "";
    return;
  }
  post({ type: "switchBusiness", id: e.target.value });
});

$("#about-save").addEventListener("click", async () => {
  const fields = {
    name: $("#biz-name").value.trim() || currentAccount?.business?.name || "My business",
    type: $("#biz-type").value,
    website: $("#biz-website").value.trim(),
    about: $("#set-about").value.trim(),
    goals: $("#biz-goals").value.trim(),
    competitors: $("#biz-competitors").value.trim(),
    channels: channelChoice,
  };
  const r = await chrome.runtime.sendMessage({ account: "saveBusiness", fields });
  if (r?.error) return showMsg("#about-msg", r.error, false);
  showMsg("#about-msg", "Saved. Applies to new chats.", true);
  document.activeElement?.blur();
  renderAccount(await chrome.runtime.sendMessage({ account: "get" }));
});

function showMsg(sel, text, ok) {
  const el = $(sel);
  el.textContent = text;
  el.className = `msg ${ok ? "ok" : "err"}`;
}

// ---------- Password vault ----------
const vault = (op, args = {}) => chrome.runtime.sendMessage({ vault: op, ...args });

async function refreshVault() {
  const status = await vault("status");
  $("#vault-setup").classList.toggle("hidden", status.exists);
  $("#vault-locked").classList.toggle("hidden", !status.exists || status.unlocked);
  $("#vault-open").classList.toggle("hidden", !status.unlocked);
  if (status.unlocked) renderVaultList();
}

async function renderVaultList() {
  const res = await vault("list");
  const list = $("#vault-list");
  list.innerHTML = "";
  if (res.error) return showMsg("#vault-msg", res.error, false);
  if (!res.entries.length) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "No logins saved yet.";
    list.appendChild(li);
  }
  for (const e of res.entries) {
    const li = document.createElement("li");
    li.className = "vault-item";
    const site = document.createElement("div");
    site.className = "site";
    site.textContent = e.origin;
    const user = document.createElement("div");
    user.className = "user";
    user.textContent = e.username;
    const row = document.createElement("div");
    row.className = "row";
    const actions = [
      ["Fill on this tab", async () => {
        const win = await chrome.windows.getCurrent();
        const r = await vault("fill", { id: e.id, windowId: win.id });
        showMsg("#vault-msg", r.error || r.message, !r.error);
      }],
      ["Copy password", async () => {
        const r = await vault("reveal", { id: e.id });
        if (r.error) return showMsg("#vault-msg", r.error, false);
        await navigator.clipboard.writeText(r.password);
        showMsg("#vault-msg", "Password copied.", true);
      }],
      ["Delete", async () => {
        if (!confirm(`Delete the saved login for ${e.origin}?`)) return;
        await vault("delete", { id: e.id });
        renderVaultList();
      }],
    ];
    for (const [label, fn] of actions) {
      const b = document.createElement("button");
      b.className = "ghost small";
      b.textContent = label;
      b.addEventListener("click", fn);
      row.appendChild(b);
    }
    li.append(site, user, row);
    list.appendChild(li);
  }
}

$("#vault-create").addEventListener("click", async () => {
  const p1 = $("#vault-new-pass").value;
  const p2 = $("#vault-new-pass2").value;
  if (p1.length < 10) return showMsg("#vault-msg", "Use at least 10 characters.", false);
  if (p1 !== p2) return showMsg("#vault-msg", "Passwords don't match.", false);
  const r = await vault("create", { password: p1 });
  $("#vault-new-pass").value = $("#vault-new-pass2").value = "";
  if (r.error) return showMsg("#vault-msg", r.error, false);
  showMsg("#vault-msg", "Vault created.", true);
  refreshVault();
});

async function unlock() {
  const r = await vault("unlock", { password: $("#vault-pass").value });
  $("#vault-pass").value = "";
  if (r.error) return showMsg("#vault-msg", r.error, false);
  showMsg("#vault-msg", "Unlocked. Locks again automatically after 15 minutes.", true);
  refreshVault();
}
$("#vault-unlock").addEventListener("click", unlock);
$("#vault-pass").addEventListener("keydown", (e) => e.key === "Enter" && unlock());

$("#vault-lock").addEventListener("click", async () => {
  await vault("lock");
  showMsg("#vault-msg", "Vault locked.", true);
  refreshVault();
});

$("#entry-use-tab").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url) $("#entry-site").value = new URL(tab.url).origin;
});

$("#entry-save").addEventListener("click", async () => {
  const r = await vault("add", {
    site: $("#entry-site").value.trim(),
    username: $("#entry-user").value.trim(),
    password: $("#entry-pass").value,
  });
  if (r.error) return showMsg("#vault-msg", r.error, false);
  $("#entry-site").value = $("#entry-user").value = $("#entry-pass").value = "";
  $("#vault-add").open = false;
  showMsg("#vault-msg", "Login saved.", true);
  renderVaultList();
});
