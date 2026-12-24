// Executes Claude's browser toolset calls in the user's Chrome window.
// Input and screenshots go through the Chrome DevTools Protocol
// (chrome.debugger), which works on most sites and produces real, trusted
// mouse/keyboard events. When Chrome refuses the debugger on a tab (for
// example because another extension has injected a frame), Mira falls back to
// "compatibility mode": simulated events from page.js and captureVisibleTab
// screenshots. Page reading always runs as an injected script (page.js).

import { miraPage } from "./page.js";

const MAX_IMAGE_SIDE = 1280;
const MIRA_GROUP = { title: "Mira", color: "purple" };
export const AUTO_GROUP = { title: "Mira auto", color: "grey", collapsed: true };
const SCREENSHOT_TIMEOUT_MS = 8000;

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)))]).finally(() => clearTimeout(timer));
}
const GROUP_COLORS = ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEYS = {
  enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", vk: 9 },
  escape: { key: "Escape", code: "Escape", vk: 27 },
  esc: { key: "Escape", code: "Escape", vk: 27 },
  backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  delete: { key: "Delete", code: "Delete", vk: 46 },
  del: { key: "Delete", code: "Delete", vk: 46 },
  space: { key: " ", code: "Space", vk: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  up: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  down: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  left: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  right: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  home: { key: "Home", code: "Home", vk: 36 },
  end: { key: "End", code: "End", vk: 35 },
  pageup: { key: "PageUp", code: "PageUp", vk: 33 },
  page_up: { key: "PageUp", code: "PageUp", vk: 33 },
  pagedown: { key: "PageDown", code: "PageDown", vk: 34 },
  page_down: { key: "PageDown", code: "PageDown", vk: 34 },
  insert: { key: "Insert", code: "Insert", vk: 45 },
};
for (let i = 1; i <= 12; i++) KEYS[`f${i}`] = { key: `F${i}`, code: `F${i}`, vk: 111 + i };

const MODIFIER_BITS = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, super: 4, win: 4, windows: 4, shift: 8 };
const BUTTON_BITS = { left: 1, right: 2, middle: 4 };

// Errors that mean Chrome won't let Mira debug this tab, as opposed to a
// problem with the action itself.
const DEBUGGER_BLOCKED = /chrome-extension:\/\/|different extension|another debugger|cannot attach|not attached|detached while/i;

// Chrome uses this error when part of a page belongs to another extension or a
// built-in viewer (the PDF viewer is an extension too), for scripts and
// screenshots as well as the debugger.
const OTHER_EXTENSION = /chrome-extension:\/\/ URL of different extension|different extension/i;
const BLOCKED_PAGE =
  "Chrome won't let Mira read or click inside this page, because part of it belongs to another extension or a built-in viewer " +
  "(for example a PDF viewer, password manager, or coupon extension). Ask the user to do this step themselves, " +
  "or to turn off the other extension for this site.";

function friendly(err) {
  return OTHER_EXTENSION.test(err?.message || "") ? new Error(BLOCKED_PAGE) : err;
}

const COMPAT_NOTICE =
  "\n[Note: another extension is blocking direct control of this tab, so Mira is using compatibility mode. " +
  "Clicks and typing are simulated; if something doesn't respond, prefer form_input with refs, or ask the user to do that step.]";

function parseModifiers(mods) {
  if (!mods) return 0;
  const list = Array.isArray(mods) ? mods : String(mods).split(/[+\s,]+/);
  return list.reduce((bits, m) => bits | (MODIFIER_BITS[m.toLowerCase()] || 0), 0);
}

function keySpec(name) {
  const known = KEYS[name.toLowerCase()];
  if (known) return known;
  if (name.length === 1) {
    const upper = name.toUpperCase();
    const code = /[a-z]/i.test(name) ? `Key${upper}` : /\d/.test(name) ? `Digit${name}` : "";
    return { key: name, code, vk: /[a-z0-9]/i.test(name) ? upper.charCodeAt(0) : 0, text: name };
  }
  throw new Error(`Unknown key "${name}".`);
}

const isWeb = (url) => /^https?:/.test(url || "");

// Turns a captured screenshot into an image block that fits Claude's limits.
export async function imageFromDataUrl(dataUrl) {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const fit = Math.min(1, MAX_IMAGE_SIDE / bitmap.width, MAX_IMAGE_SIDE / bitmap.height);
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * fit), Math.round(bitmap.height * fit));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return encodeCanvas(canvas);
}

async function encodeCanvas(canvas) {
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: btoa(binary) } }];
}

export class BrowserExecutor {
  // Mira has a working tab (`focusTabId`): the tab the user was on when they
  // sent their message, or the one Mira last opened or switched to. It stays
  // Mira's for the whole task, so the user can switch to other tabs without
  // Mira following them. New tabs only come to the front while the user is
  // still watching Mira's tabs.
  //
  // In `background` mode (Autopilot) Mira never changes what the user sees:
  // new tabs always open inactive in a collapsed group.
  //
  // In a chat, Mira lives in its own tab in the "Mira" tab group (reused
  // across messages). The user's tabs are private: Mira can't see, read or
  // change them, and they're left out of its tab list.
  constructor(windowId, { background = false, focusTabId = null } = {}) {
    this.windowId = windowId;
    this.background = background;
    this.focusTabId = focusTabId;
    this.shown = false; // has Mira's tab been brought to the front for this task yet?
    this.opened = new Set(focusTabId ? [focusTabId] : []); // tabs this run opened
    this.attached = new Set();
    this.compat = new Set(); // tabs where the debugger is blocked
    this.noticed = new Set(); // tabs where Claude has been told about compatibility mode
    this.cursorTabs = new Set(); // tabs showing Mira's cursor
    this.onDetach = (source) => this.attached.delete(source.tabId);
    chrome.debugger.onDetach.addListener(this.onDetach);
  }

  async dispose() {
    chrome.debugger.onDetach.removeListener(this.onDetach);
    for (const tabId of this.attached) {
      await chrome.debugger.detach({ tabId }).catch(() => {});
    }
    this.attached.clear();
  }

  // ---------- Tabs ----------

  // Is this one of Mira's own tabs (opened this task, or in the Mira group)?
  async isMine(tab) {
    if (this.opened.has(tab.id) || tab.id === this.focusTabId) return true;
    if (this.background || tab.groupId === undefined || tab.groupId === -1) return false;
    const group = await chrome.tabGroups.get(tab.groupId).catch(() => null);
    return group?.title === MIRA_GROUP.title;
  }

  // Mira's own tab: the one in the "Mira" group, created if there isn't one.
  // The first time Mira works in it during a task it comes to the front, so the
  // user can watch; after that Mira never pulls them back.
  async ownTab({ show = true } = {}) {
    let tab = this.focusTabId && (await chrome.tabs.get(this.focusTabId).catch(() => null));
    if (!tab) {
      const [group] = await chrome.tabGroups.query({ windowId: this.windowId, title: MIRA_GROUP.title }).catch(() => []);
      tab = group ? (await chrome.tabs.query({ groupId: group.id }))[0] : null;
      if (!tab) {
        tab = await chrome.tabs.create({ windowId: this.windowId, url: "about:blank", active: show });
        await this.addToMiraGroup(tab.id);
        if (show) this.shown = true;
      }
      this.focusTabId = tab.id;
      this.opened.add(tab.id);
    }
    if (show && !this.shown) {
      this.shown = true;
      if (!tab.active) await chrome.tabs.update(tab.id, { active: true });
    }
    return chrome.tabs.get(tab.id);
  }

  // Which tab a tool call acts on. Without a tab_id: Mira's own tab. With one:
  // only Mira's own tabs; the user's tabs are private (not even read).
  async tabFor(tabIdInput) {
    if (tabIdInput !== undefined && tabIdInput !== null && tabIdInput !== "") {
      const tab = await chrome.tabs.get(Number(tabIdInput)).catch(() => null);
      const win = tab && (await chrome.windows.get(tab.windowId).catch(() => null));
      if (!tab || win?.type !== "normal") throw new Error(`Tab ${tabIdInput} not found. Use list_tabs.`);
      if (this.background || (await this.isMine(tab))) return tab;
      throw new Error(`Tab ${tabIdInput} isn't one of your tabs. You can only see and use your own tabs; open the page you need in your own tab.`);
    }
    if (this.background) {
      const tab = this.focusTabId && (await chrome.tabs.get(this.focusTabId).catch(() => null));
      if (!tab) throw new Error("Mira's background tab was closed. Use new_tab.");
      return tab;
    }
    return this.ownTab();
  }

  // Is the user looking at one of Mira's tabs right now (watching it work)?
  async userWatching() {
    if (this.background) return false;
    const [front] = await chrome.tabs.query({ active: true, windowId: this.windowId });
    return !!front && (front.id === this.focusTabId || this.opened.has(front.id));
  }

  // Lists only Mira's own tabs: it never learns the titles or addresses of the user's.
  async browserState(stateChanges) {
    const working = (this.background ? await this.tabFor().catch(() => null) : await this.ownTab({ show: false }).catch(() => null))?.id;
    const all = await chrome.tabs.query({ windowType: "normal" });
    const tabs = [];
    for (const t of all) if (await this.isMine(t)) tabs.push(t);
    const block = {
      type: "browser_state",
      // Exactly one tab is "active": Mira's working tab.
      tabs: tabs.map((t) => ({
        tab_id: String(t.id),
        title: t.title || "",
        url: t.url || "",
        ...(t.id === working ? { active: true } : {}),
      })),
    };
    if (stateChanges?.length) block.state_changes = stateChanges;
    return [block];
  }

  async waitForLoad(tabId, timeoutMs = 20000) {
    const start = Date.now();
    await sleep(300);
    while (Date.now() - start < timeoutMs) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || tab.status === "complete") return tab;
      await sleep(250);
    }
    return chrome.tabs.get(tabId).catch(() => null);
  }

  // Tabs Mira opens go into a "Mira" tab group so the user can see them at a glance.
  async addToMiraGroup(tabId) {
    const props = this.background ? AUTO_GROUP : MIRA_GROUP;
    try {
      const [existing] = await chrome.tabGroups.query({ windowId: this.windowId, title: props.title });
      const groupId = await chrome.tabs.group({ tabIds: [tabId], ...(existing ? { groupId: existing.id } : { createProperties: { windowId: this.windowId } }) });
      if (!existing) await chrome.tabGroups.update(groupId, props);
    } catch {
      // Grouping is cosmetic; never fail the action because of it.
    }
  }

  // ---------- DevTools protocol, with compatibility fallback ----------

  async cdp(tabId, method, params = {}) {
    if (!this.attached.has(tabId)) {
      const tab = await chrome.tabs.get(tabId);
      if (!isWeb(tab.url) && !/^about:blank/.test(tab.url || "")) {
        throw new Error(`Mira can't control this page (${tab.url || "browser page"}). Navigate to a website first.`);
      }
      await chrome.debugger.attach({ tabId }, "1.3");
      this.attached.add(tabId);
    }
    return chrome.debugger.sendCommand({ tabId }, method, params);
  }

  // Runs `viaDebugger`; if Chrome blocks the debugger on this tab, switches the
  // tab to compatibility mode and runs `viaPage` instead.
  async withInput(tabId, viaDebugger, viaPage) {
    if (!this.compat.has(tabId)) {
      try {
        return await viaDebugger();
      } catch (err) {
        if (!DEBUGGER_BLOCKED.test(err.message || "")) throw err;
        await this.useCompat(tabId);
      }
    }
    return viaPage();
  }

  async useCompat(tabId) {
    this.compat.add(tabId);
    this.attached.delete(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => {});
  }

  async page(tabId, op, args) {
    const tab = await chrome.tabs.get(tabId);
    if (!isWeb(tab.url)) throw new Error(`Mira can't read this page (${tab.url || "browser page"}).`);
    const [res] = await chrome.scripting
      .executeScript({ target: { tabId, frameIds: [0] }, func: miraPage, args: [op, args] })
      .catch((err) => {
        throw friendly(err);
      });
    if (!res?.result) throw new Error("The page didn't respond. It may still be loading.");
    if (!res.result.ok) throw new Error(res.result.error);
    return res.result.value;
  }

  // Screenshots are scaled so neither side exceeds MAX_IMAGE_SIDE. Claude's
  // coordinates are in screenshot pixels; `scale` converts them to CSS pixels.
  async viewport(tabId) {
    const tab = await chrome.tabs.get(tabId);
    let vp = isWeb(tab.url) ? await this.page(tabId, "viewport", {}).catch(() => null) : null;
    if (!vp && !this.compat.has(tabId)) {
      try {
        const { result } = await this.cdp(tabId, "Runtime.evaluate", {
          expression: "({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })",
          returnByValue: true,
        });
        vp = result.value;
      } catch (err) {
        if (!DEBUGGER_BLOCKED.test(err.message || "")) throw err;
        await this.useCompat(tabId);
      }
    }
    // Last resort when the page can't be scripted: the tab's own size.
    vp ||= { w: tab.width, h: tab.height, dpr: 1 };
    const shrink = Math.min(1, MAX_IMAGE_SIDE / vp.w, MAX_IMAGE_SIDE / vp.h);
    return { ...vp, scale: 1 / shrink, outW: Math.round(vp.w * shrink), outH: Math.round(vp.h * shrink) };
  }

  async toCss(tabId, target) {
    if (!target) throw new Error("Missing target.");
    if (target.type === "ref") {
      const r = await this.page(tabId, "resolve", { ref: target.ref });
      return { x: r.x, y: r.y };
    }
    const { scale } = await this.viewport(tabId);
    return { x: target.x * scale, y: target.y * scale };
  }

  // ---------- Visible cursor and typing (cosmetic; never fails an action) ----------

  async animated() {
    if (this.showCursor === undefined) {
      const { showCursor = true } = await chrome.storage.local.get("showCursor");
      this.showCursor = showCursor;
    }
    return this.showCursor;
  }

  async moveCursor(tabId, point, click = false, wait = true) {
    if (!(await this.animated())) return;
    try {
      await this.page(tabId, "cursor", { x: point.x, y: point.y, click });
      this.cursorTabs.add(tabId);
      if (wait) await sleep(380); // let the glide finish before acting
    } catch {
      // Pages Mira can't script just don't get the cursor.
    }
  }

  async typeVisibly(tabId, text) {
    const slow = await this.animated();
    await this.withInput(
      tabId,
      async () => {
        if (!slow) return this.cdp(tabId, "Input.insertText", { text });
        const pieces = text.length > 120 ? text.match(/[\s\S]{1,8}/g) : [...text];
        for (const piece of pieces) {
          await this.cdp(tabId, "Input.insertText", { text: piece });
          await sleep(25);
        }
      },
      () => this.page(tabId, slow ? "typeText" : "insertText", { text })
    );
  }

  async capture(tabId) {
    if (this.cursorTabs.has(tabId)) {
      await this.page(tabId, "cursorHide", {}).catch(() => {});
      await sleep(50);
    }
    const vp = await this.viewport(tabId);
    const dataUrl = await this.withInput(
      tabId,
      // Chrome may not draw a hidden tab, so a background screenshot can stall.
      async () =>
        `data:image/png;base64,${
          (
            await withTimeout(
              this.cdp(tabId, "Page.captureScreenshot", { format: "png" }),
              SCREENSHOT_TIMEOUT_MS,
              "Chrome didn't draw this background tab, so no screenshot. Use get_page_text or read_page instead."
            )
          ).data
        }`,
      async () => {
        const tab = await chrome.tabs.get(tabId);
        if (!tab.active) throw new Error("In compatibility mode Mira can only see the active tab. Use switch_tab first.");
        return chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }).catch((err) => {
          throw friendly(err);
        });
      }
    );
    const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
    return { vp, bitmap };
  }

  encode(canvas) {
    return encodeCanvas(canvas);
  }

  async screenshot(tabId) {
    const { vp, bitmap } = await this.capture(tabId);
    const canvas = new OffscreenCanvas(vp.outW, vp.outH);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, vp.outW, vp.outH);
    return this.encode(canvas);
  }

  async zoom(tabId, region) {
    if (!Array.isArray(region) || region.length !== 4) throw new Error("region must be [x0, y0, x1, y1].");
    const { vp, bitmap } = await this.capture(tabId);
    const k = vp.scale * (bitmap.width / vp.w); // screenshot px -> image px
    const [x0, y0, x1, y1] = region.map((v) => v * k);
    const sw = Math.max(1, x1 - x0);
    const sh = Math.max(1, y1 - y0);
    const fit = Math.min(1, MAX_IMAGE_SIDE / sw, MAX_IMAGE_SIDE / sh);
    const canvas = new OffscreenCanvas(Math.round(sw * fit), Math.round(sh * fit));
    canvas.getContext("2d").drawImage(bitmap, x0, y0, sw, sh, 0, 0, canvas.width, canvas.height);
    return this.encode(canvas);
  }

  async mouse(tabId, type, { x, y }, extra = {}) {
    await this.cdp(tabId, "Input.dispatchMouseEvent", { type, x, y, ...extra });
  }

  async click(tabId, point, button, count, modifiers) {
    const bits = parseModifiers(modifiers);
    await this.moveCursor(tabId, point, true);
    await this.withInput(
      tabId,
      async () => {
        await this.mouse(tabId, "mouseMoved", point, { modifiers: bits });
        for (let i = 1; i <= count; i++) {
          const common = { button, clickCount: i, modifiers: bits };
          await this.mouse(tabId, "mousePressed", point, { ...common, buttons: BUTTON_BITS[button] });
          await this.mouse(tabId, "mouseReleased", point, { ...common, buttons: 0 });
        }
      },
      () => this.page(tabId, "pointer", { kind: "click", ...point, button, count, mods: bits })
    );
    // A click may start a navigation; give it a moment to settle.
    await sleep(400);
    await this.waitForLoad(tabId, 10000);
  }

  async pressKey(tabId, combo) {
    const parts = combo.split("+").filter(Boolean);
    const mods = parts.slice(0, -1);
    const spec = keySpec(parts[parts.length - 1] || "+");
    const bits = parseModifiers(mods);
    await this.withInput(
      tabId,
      async () => {
        const withText = spec.text && !(bits & (1 | 2 | 4)); // no text when alt/ctrl/meta is held
        const base = { modifiers: bits, key: spec.key, code: spec.code, windowsVirtualKeyCode: spec.vk, nativeVirtualKeyCode: spec.vk };
        await this.cdp(tabId, "Input.dispatchKeyEvent", { type: withText ? "keyDown" : "rawKeyDown", ...base, ...(withText ? { text: spec.text, unmodifiedText: spec.text } : {}) });
        await this.cdp(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
      },
      () => this.page(tabId, "key", { key: spec.key, code: spec.code, text: spec.text, mods: bits })
    );
  }

  // ---------- Tab groups (Mira's own tool) ----------

  async tabGroups(input) {
    const ids = (list) => (list || []).map(Number).filter(Number.isInteger);
    const check = async (tabIds) => {
      for (const id of tabIds) await this.tabFor(id);
      return tabIds;
    };
    switch (input.action) {
      case "list": {
        const tabs = await chrome.tabs.query({ windowId: this.windowId });
        const groups = await chrome.tabGroups.query({ windowId: this.windowId });
        const fmt = (t) => `  tab ${t.id}${t.active ? " (active)" : ""}: "${t.title || ""}" ${t.url || ""}`;
        const lines = groups.map((g) =>
          [`Group ${g.id} "${g.title || ""}" color=${g.color}${g.collapsed ? " collapsed" : ""}`, ...tabs.filter((t) => t.groupId === g.id).map(fmt)].join("\n")
        );
        const loose = tabs.filter((t) => t.groupId === -1);
        if (loose.length) lines.push(["Not in a group:", ...loose.map(fmt)].join("\n"));
        return lines.join("\n\n") || "No tabs.";
      }
      case "create": {
        let tabIds = await check(ids(input.tab_ids));
        if (!tabIds.length) tabIds = [(await this.tabFor()).id];
        const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId: this.windowId } });
        await chrome.tabGroups.update(groupId, this.groupProps(input));
        return `Created group ${groupId} with ${tabIds.length} tab(s).`;
      }
      case "update": {
        if (!Number.isInteger(input.group_id)) throw new Error("update needs group_id.");
        await chrome.tabGroups.update(input.group_id, this.groupProps(input));
        return `Updated group ${input.group_id}.`;
      }
      case "add_tabs": {
        if (!Number.isInteger(input.group_id)) throw new Error("add_tabs needs group_id.");
        const tabIds = await check(ids(input.tab_ids));
        if (!tabIds.length) throw new Error("add_tabs needs tab_ids.");
        await chrome.tabs.group({ groupId: input.group_id, tabIds });
        return `Moved ${tabIds.length} tab(s) into group ${input.group_id}.`;
      }
      case "ungroup": {
        const tabIds = await check(ids(input.tab_ids));
        if (!tabIds.length) throw new Error("ungroup needs tab_ids.");
        await chrome.tabs.ungroup(tabIds);
        return `Removed ${tabIds.length} tab(s) from their groups.`;
      }
      default:
        throw new Error(`Unknown tab_groups action "${input.action}".`);
    }
  }

  groupProps({ title, color, collapsed }) {
    const props = {};
    if (typeof title === "string") props.title = title;
    if (color !== undefined) {
      if (!GROUP_COLORS.includes(color)) throw new Error(`color must be one of: ${GROUP_COLORS.join(", ")}.`);
      props.color = color;
    }
    if (typeof collapsed === "boolean") props.collapsed = collapsed;
    return props;
  }

  // ---------- Human-readable descriptions (for approvals and the activity log) ----------

  async describe(name, input) {
    const tab = await this.tabFor(input.tab_id).catch(() => null);
    const where = async (target) => {
      if (!tab || !target) return { label: "element", isPassword: false };
      try {
        if (target.type === "ref") return await this.page(tab.id, "describeRef", { ref: target.ref });
        const { scale } = await this.viewport(tab.id);
        return await this.page(tab.id, "describeAt", { x: target.x * scale, y: target.y * scale });
      } catch {
        return { label: target.type === "ref" ? target.ref : `point (${target.x}, ${target.y})`, isPassword: false };
      }
    };
    const short = (s, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
    switch (name) {
      case "left_click":
      case "right_click":
      case "middle_click":
      case "double_click":
      case "triple_click": {
        const w = await where(input.target);
        const verb = { left_click: "Click", right_click: "Right-click", middle_click: "Middle-click", double_click: "Double-click", triple_click: "Triple-click" }[name];
        return { text: `${verb} ${w.label}`, label: w.label };
      }
      case "left_click_drag": {
        const w = await where(input.from);
        return { text: `Drag ${w.label}`, label: w.label };
      }
      case "form_input": {
        const w = await where(input.target);
        return { text: `Set ${w.label} to "${short(String(input.value))}"`, label: w.label };
      }
      case "type":
        return { text: `Type "${short(input.text || "")}"`, label: "" };
      case "key":
        return { text: `Press ${input.text}${input.repeat > 1 ? ` ×${input.repeat}` : ""}`, label: "" };
      case "navigate":
        return { text: `Go to ${input.url}`, label: "" };
      case "close_tab":
        return { text: `Close tab ${input.tab_id}`, label: "" };
      case "tab_groups": {
        const what = { list: "Check tab groups", create: "Group tabs", update: "Update a tab group", add_tabs: "Move tabs into a group", ungroup: "Ungroup tabs" }[input.action] || "Organize tabs";
        return { text: input.title ? `${what} as "${short(input.title, 30)}"` : what, label: "" };
      }
      default:
        return { text: name.replace(/_/g, " "), label: "" };
    }
  }

  // ---------- Toolset members ----------

  async run(name, input) {
    if (name === "new_tab") {
      // It comes to the front when Mira first starts working, or if the user is
      // watching Mira's tabs; otherwise it never pulls them away from their own.
      const show = !this.background && (!this.shown || (await this.userWatching()));
      const tab = await chrome.tabs.create({ windowId: this.windowId, url: "about:blank", active: show });
      if (show) this.shown = true;
      this.opened.add(tab.id);
      this.focusTabId = tab.id;
      await this.addToMiraGroup(tab.id);
      return this.browserState([{ type: "tab_opened", tab_id: String(tab.id) }]);
    }
    if (name === "list_tabs") return this.browserState();
    if (name === "switch_tab" || name === "close_tab") {
      const tab = await this.tabFor(input.tab_id);
      if (name === "switch_tab") {
        const show = await this.userWatching();
        this.focusTabId = tab.id;
        if (show) {
          await chrome.tabs.update(tab.id, { active: true });
          if (tab.windowId !== this.windowId) await chrome.windows.update(tab.windowId, { focused: true });
        }
        this.windowId = tab.windowId;
      } else {
        await chrome.tabs.remove(tab.id);
        if (tab.id === this.focusTabId) this.focusTabId = null;
      }
      return this.browserState();
    }

    const tab = await this.tabFor(input.tab_id);
    const result = await this.runOnTab(name, input, tab.id).catch((err) => {
      throw friendly(err);
    });
    if (typeof result === "string" && this.compat.has(tab.id) && !this.noticed.has(tab.id)) {
      this.noticed.add(tab.id);
      return result + COMPAT_NOTICE;
    }
    return result;
  }

  async runOnTab(name, input, tabId) {
    switch (name) {
      case "navigate": {
        const url = String(input.url || "").trim();
        if (url === "back") await chrome.tabs.goBack(tabId);
        else if (url === "forward") await chrome.tabs.goForward(tabId);
        else if (url === "reload") await chrome.tabs.reload(tabId);
        else {
          let parsed;
          try {
            parsed = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`);
          } catch {
            throw new Error(`Invalid URL: ${url}`);
          }
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("Only http and https URLs are allowed.");
          await chrome.tabs.update(tabId, { url: parsed.href });
        }
        const done = await this.waitForLoad(tabId);
        return `Navigated. Now on "${done?.title || ""}" ${done?.url || ""}`;
      }
      case "screenshot":
        return this.screenshot(tabId);
      case "zoom":
        return this.zoom(tabId, input.region);
      case "left_click":
      case "right_click":
      case "middle_click":
      case "double_click":
      case "triple_click": {
        const point = await this.toCss(tabId, input.target);
        const button = name === "right_click" ? "right" : name === "middle_click" ? "middle" : "left";
        const count = name === "double_click" ? 2 : name === "triple_click" ? 3 : 1;
        await this.click(tabId, point, button, count, input.modifiers);
        return `Done: ${name.replace("_", " ")}.`;
      }
      case "hover":
      case "mouse_move": {
        const point = await this.toCss(tabId, input.target);
        await this.moveCursor(tabId, point);
        await this.withInput(
          tabId,
          () => this.mouse(tabId, "mouseMoved", point),
          () => this.page(tabId, "pointer", { kind: "move", ...point })
        );
        return "Moved the mouse.";
      }
      case "left_click_drag": {
        const from = await this.toCss(tabId, input.from);
        const to = await this.toCss(tabId, input.target);
        await this.moveCursor(tabId, from);
        this.moveCursor(tabId, to, false, false); // glides along while the drag runs
        await this.withInput(
          tabId,
          async () => {
            await this.mouse(tabId, "mouseMoved", from);
            await this.mouse(tabId, "mousePressed", from, { button: "left", buttons: 1, clickCount: 1 });
            for (let i = 1; i <= 10; i++) {
              const p = { x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 };
              await this.mouse(tabId, "mouseMoved", p, { button: "left", buttons: 1 });
            }
            await this.mouse(tabId, "mouseReleased", to, { button: "left", buttons: 0, clickCount: 1 });
          },
          async () => {
            await this.page(tabId, "pointer", { kind: "down", ...from });
            await this.page(tabId, "pointer", { kind: "move", ...to });
            await this.page(tabId, "pointer", { kind: "up", ...to });
          }
        );
        return "Dragged.";
      }
      case "scroll": {
        const point = await this.toCss(tabId, input.target);
        const amount = Math.min(10, Math.max(1, input.scroll_amount || 3)) * 100;
        const dir = input.scroll_direction;
        const dx = dir === "left" ? -amount : dir === "right" ? amount : 0;
        const dy = dir === "up" ? -amount : dir === "down" ? amount : 0;
        await this.moveCursor(tabId, point);
        await this.withInput(
          tabId,
          () => this.mouse(tabId, "mouseWheel", point, { deltaX: dx, deltaY: dy }),
          () => this.page(tabId, "wheel", { ...point, dx, dy })
        );
        await sleep(300);
        return `Scrolled ${dir}.`;
      }
      case "scroll_to":
        if (input.target?.type !== "ref") throw new Error("scroll_to needs a ref target.");
        return this.page(tabId, "scrollTo", { ref: input.target.ref });
      case "type": {
        const lines = String(input.text ?? "").split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (i > 0) await this.pressKey(tabId, "Enter");
          if (lines[i]) await this.typeVisibly(tabId, lines[i]);
        }
        return "Typed the text.";
      }
      case "key": {
        const repeat = Math.min(100, Math.max(1, input.repeat || 1));
        const combos = String(input.text || "").trim().split(/\s+/);
        for (let r = 0; r < repeat; r++) for (const combo of combos) await this.pressKey(tabId, combo);
        await sleep(200);
        return `Pressed ${input.text}.`;
      }
      case "wait":
        await sleep(Math.min(30, Math.max(0, input.duration || 1)) * 1000);
        return "Waited.";
      case "read_page":
        return this.page(tabId, "readPage", { filter: input.filter, depth: input.depth, ref: input.ref });
      case "find":
        return this.page(tabId, "find", { query: input.query });
      case "get_page_text":
        return this.page(tabId, "pageText", {});
      case "form_input":
        if (input.target?.type !== "ref") throw new Error("form_input needs a ref target from read_page or find.");
        await this.moveCursor(tabId, await this.page(tabId, "resolve", { ref: input.target.ref }), true);
        return this.page(tabId, "formInput", { ref: input.target.ref, value: input.value });
      default:
        throw new Error(`${name} is not supported by Mira.`);
    }
  }
}
