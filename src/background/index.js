// Background service worker: signs in to the Mira account, opens the side
// panel, connects it to the agent, runs proactive checks, and serves vault,
// memory and account requests from the panel.

import { Agent, MEMORY_DEFAULTS } from "./agent.js";
import { Proactive, PROACTIVE_DEFAULTS } from "./proactive.js";
import { AutoMira, AUTO_DEFAULTS } from "./auto.js";
import { startUpdates, takeUpdateNotice } from "./updates.js";
import * as vault from "./vault.js";
import * as notes from "./notes.js";
import * as history from "./history.js";
import * as account from "./account.js";
import * as auth from "./auth.js";
import { api } from "./api.js";

const agent = new Agent();
const proactive = new Proactive(agent);
proactive.start();
// Autopilot reports show up like proactive insights: a card in the panel, or a badge.
const auto = new AutoMira(agent, (report) => proactive.deliver(report));
auto.start();
// Updates install themselves once Mira isn't in the middle of a task or Autopilot run.
startUpdates({
  isBusy: () => agent.running || !!auto.running,
  notify: (text) => agent.post({ type: "info", text }),
});

const openOnClick = () => chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
chrome.runtime.onInstalled.addListener((details) => {
  openOnClick();
  // First install: send the user to sign in.
  if (details.reason === "install") chrome.tabs.create({ url: auth.connectUrl() });
});
chrome.runtime.onStartup.addListener(openOnClick);

// Tells the panel who's signed in, their plan, usage and businesses.
async function sendAccount({ fresh = false } = {}) {
  try {
    agent.post({ type: "account", account: await account.get({ fresh }) });
  } catch (err) {
    agent.post({ type: "account", account: { signedIn: true, error: err.message, accountsUrl: auth.CONFIG.accountsUrl } });
  }
}

auth.onChange(() => {
  account.forget();
  sendAccount();
});

// The accounts site hands over a sign-in token after the user logs in there.
chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "mira-auth" || typeof msg.token !== "string") return false;
  const expected = new URL(auth.CONFIG.accountsUrl).origin;
  if (sender.origin !== expected) {
    sendResponse({ ok: false, error: `this extension only accepts sign-ins from ${expected}, not ${sender.origin} (rebuild it with the right MIRA_ACCOUNTS_URL)` });
    return false;
  }
  if (!auth.CONFIG.firebase.apiKey) {
    sendResponse({ ok: false, error: "the extension was built without its Firebase settings (fill in .env and run npm run build)" });
    return false;
  }
  auth
    .signIn(msg.token)
    .then(async () => {
      sendResponse({ ok: true });
      await sendAccount({ fresh: true });
    })
    .catch((err) => {
      console.error("[Mira] sign-in from the accounts site failed:", err);
      sendResponse({ ok: false, error: [err.code, err.message].filter(Boolean).join(": ") });
    });
  return true;
});

let seenChats = []; // recent chat message ids, so a resend isn't handled twice

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "mira-panel") return;
  agent.attachPort(port);
  sendAccount({ fresh: true });
  proactive.onPanelOpen();
  takeUpdateNotice().then((text) => text && agent.post({ type: "info", text }));
  port.onDisconnect.addListener(() => {
    agent.detachPort(port);
    proactive.updateBadge();
  });
  port.onMessage.addListener((msg) => {
    switch (msg.type) {
      case "chat":
        // Confirm receipt at once; a resent duplicate is confirmed but not run twice.
        if (msg.id) port.postMessage({ type: "ack", id: msg.id });
        if (msg.id && seenChats.includes(msg.id)) break;
        if (msg.id) seenChats = [...seenChats.slice(-49), msg.id];
        agent.handleChat(msg.text, msg.windowId);
        break;
      case "stop":
        agent.stop();
        break;
      case "newChat":
        agent.reset();
        break;
      case "loadChat":
        agent.loadChat(msg.id);
        break;
      case "switchBusiness":
        agent.switchBusiness(msg.id).then(() => sendAccount());
        break;
      case "approval":
        agent.resolveApproval(msg.id, msg.decision);
        break;
      case "insightDone":
        proactive.done(msg.id);
        break;
      case "checkInDone":
        proactive.checkInDone();
        break;
      case "followUpDone":
        account.get().then((a) => a.businessId && notes.clearDue(a.businessId, msg.id)).catch(() => {});
        break;
      // "ping" only keeps the worker awake.
    }
  });
});

const vaultOps = {
  status: () => vault.status(),
  create: ({ password }) => vault.create(password),
  unlock: ({ password }) => vault.unlock(password),
  lock: () => vault.lock(),
  list: async () => ({ entries: await vault.list() }),
  add: ({ site, username, password }) => vault.add(site, username, password),
  delete: ({ id }) => vault.remove(id),
  reveal: async ({ id }) => ({ password: await vault.reveal(id) }),
  fill: async ({ id, windowId }) => {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (!tab) throw new Error("No active tab.");
    const r = await vault.fill(tab.id, id);
    if (!r.filled) throw new Error(r.message);
    return { message: r.message };
  },
};

// Memory notes belong to the business Mira is currently working for.
const businessId = async () => {
  const a = await account.get();
  if (!a.signedIn || !a.businessId) throw new Error("Sign in to Mira first.");
  return a.businessId;
};

const notesOps = {
  list: async () => ({ notes: await notes.list(await businessId()) }),
  add: async ({ text, category }) => notes.add(await businessId(), text, category),
  delete: async ({ id }) => notes.remove(await businessId(), id),
  clear: async () => notes.clear(await businessId()),
};

const historyOps = {
  list: async () => {
    const a = await account.get().catch(() => ({}));
    return { chats: await history.list(a.businessId), currentId: agent.chatId };
  },
  delete: async ({ id }) => {
    if (id === agent.chatId) await agent.reset();
    await history.remove(id);
    await api(`/api/chats/${id}`, { method: "DELETE" }).catch(() => {});
  },
  clear: async () => {
    await agent.reset();
    const chats = await history.list();
    await history.clear();
    await Promise.all(chats.map((c) => api(`/api/chats/${c.id}`, { method: "DELETE" }).catch(() => {})));
  },
  prune: ({ days }) => history.prune(days),
};

const accountOps = {
  get: () => account.get({ fresh: true }),
  saveAbout: ({ about }) => account.saveAbout(about),
  saveBusiness: ({ fields }) => account.saveBusiness(fields),
  setRole: ({ role }) => account.setRole(role),
  // A new business or client starts with a fresh chat.
  addBusiness: async ({ name }) => {
    const r = await account.addBusiness(name);
    await agent.switchBusiness(r.id);
    return r;
  },
  signOut: async () => {
    await agent.reset();
    await auth.signOut();
    account.forget();
  },
};

const autoOps = {
  status: () => auto.status(),
  // A new routine works for the business (or client) selected when it's created.
  save: async ({ watch }) => auto.saveWatch({ ...watch, businessId: watch.businessId || (await account.get().catch(() => ({}))).businessId || "" }),
  delete: ({ id }) => auto.deleteWatch(id),
  // Starts a routine now; the report arrives as a card when it's done.
  runNow: async ({ id }) => {
    auto.run(id, "manual").then((r) => !r.ok && r.reason && agent.post({ type: "error", text: `Autopilot: ${r.reason}` }));
    await new Promise((r) => setTimeout(r, 150));
    return auto.status();
  },
};

const defaults = { ...PROACTIVE_DEFAULTS, ...MEMORY_DEFAULTS, ...AUTO_DEFAULTS };

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const op = msg?.vault
    ? vaultOps[msg.vault]
    : msg?.notes
      ? notesOps[msg.notes]
      : msg?.history
        ? historyOps[msg.history]
        : msg?.account
          ? accountOps[msg.account]
          : msg?.auto
            ? autoOps[msg.auto]
            : msg?.defaults
            ? () => defaults
            : null;
  // Only Mira's own pages (the side panel) may use these, never web pages.
  if (!op || sender.id !== chrome.runtime.id || sender.tab) return false;
  Promise.resolve(op(msg))
    .then((res) => sendResponse(res || {}))
    .catch((err) => sendResponse({ error: err.message }));
  return true;
});
