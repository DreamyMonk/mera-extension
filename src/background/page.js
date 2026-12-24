// Runs inside the web page (extension isolated world) via
// chrome.scripting.executeScript. It must be fully self-contained: no imports
// and no references to anything outside the function body.
//
// Element references (ref_N) are kept in the isolated world's memory, so they
// survive between calls and reset automatically when the page navigates.

export function miraPage(op, args) {
  const state = (window.__mira ||= { next: 1, byRef: new Map(), byEl: new WeakMap() });
  const MAX_CHARS = 50000;

  const INTERACTIVE =
    'a[href], button, input:not([type="hidden"]), select, textarea, summary, [contenteditable=""], [contenteditable="true"],' +
    '[role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [role="option"],' +
    '[role="switch"], [role="combobox"], [role="textbox"], [role="searchbox"], [role="slider"], [role="spinbutton"], [onclick]';
  const LANDMARK = { NAV: "navigation", MAIN: "main", FORM: "form", DIALOG: "dialog", TABLE: "table", HEADER: "banner", FOOTER: "contentinfo", ASIDE: "complementary" };
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "HEAD", "META", "LINK"]);

  const refFor = (el) => {
    let ref = state.byEl.get(el);
    if (!ref) {
      ref = `ref_${state.next++}`;
      state.byEl.set(el, ref);
      state.byRef.set(ref, new WeakRef(el));
    }
    return ref;
  };
  const lookup = (ref) => {
    const el = state.byRef.get(ref)?.deref();
    if (!el || !el.isConnected) throw new Error(`${ref} is no longer on the page. Call read_page or find again.`);
    return el;
  };
  const clean = (s, max = 100) => {
    s = (s || "").replace(/\s+/g, " ").trim();
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  };
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0";
  };
  const isInteractive = (el) => el.matches(INTERACTIVE);

  const roleOf = (el) => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.split(" ")[0];
    const tag = el.tagName;
    if (tag === "A") return "link";
    if (tag === "BUTTON" || tag === "SUMMARY") return "button";
    if (tag === "SELECT") return "combobox";
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "IMG") return "img";
    if (/^H[1-6]$/.test(tag)) return "heading";
    if (tag === "INPUT") {
      const t = (el.type || "text").toLowerCase();
      return { checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button", image: "button", range: "slider", number: "spinbutton", search: "searchbox", file: "file-upload" }[t] || "textbox";
    }
    if (el.isContentEditable) return "textbox";
    return LANDMARK[tag] || "generic";
  };

  const nameOf = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria) return clean(aria);
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.innerText || "").join(" ");
      if (text.trim()) return clean(text);
    }
    if (el.labels?.length) return clean([...el.labels].map((l) => l.innerText).join(" "));
    if (el.tagName === "IMG") return clean(el.alt || el.title);
    if (el.tagName === "INPUT" && ["button", "submit", "reset"].includes(el.type)) return clean(el.value);
    // Containers would otherwise repeat all of their children's text.
    if (LANDMARK[el.tagName] && !isInteractive(el)) return "";
    const text = clean(el.innerText);
    if (text) return text;
    return clean(el.placeholder || el.title || el.getAttribute("name") || "");
  };

  const extrasOf = (el) => {
    const parts = [];
    if (el.tagName === "INPUT") {
      const t = (el.type || "text").toLowerCase();
      if (t === "password") parts.push(el.value ? 'value="(hidden)"' : 'value=""', "password");
      else if (t === "checkbox" || t === "radio") parts.push(el.checked ? "checked" : "unchecked");
      else if (t !== "button" && t !== "submit") parts.push(`value="${clean(el.value, 80)}"`);
      if (el.placeholder && t !== "password") parts.push(`placeholder="${clean(el.placeholder, 60)}"`);
    } else if (el.tagName === "TEXTAREA") {
      parts.push(`value="${clean(el.value, 200)}"`);
    } else if (el.tagName === "SELECT") {
      parts.push(`selected="${clean(el.selectedOptions[0]?.text || "", 60)}"`);
      parts.push(`options=[${[...el.options].slice(0, 15).map((o) => `"${clean(o.text, 30)}"`).join(", ")}${el.options.length > 15 ? ", …" : ""}]`);
    } else if (el.tagName === "A") {
      const href = el.getAttribute("href") || "";
      if (href && !href.startsWith("javascript:")) parts.push(`href="${clean(href, 80)}"`);
    }
    const checked = el.getAttribute("aria-checked") || el.getAttribute("aria-selected") || el.getAttribute("aria-pressed");
    if (checked) parts.push(`state=${checked}`);
    if (el.getAttribute("aria-expanded")) parts.push(`expanded=${el.getAttribute("aria-expanded")}`);
    if (el.disabled || el.getAttribute("aria-disabled") === "true") parts.push("disabled");
    if (/^H[1-6]$/.test(el.tagName)) parts.push(`level=${el.tagName[1]}`);
    return parts.length ? ` ${parts.join(" ")}` : "";
  };

  const line = (el, indent) => `${"  ".repeat(indent)}${roleOf(el)} "${nameOf(el)}"${extrasOf(el)} [${refFor(el)}]`;

  const children = (el) => {
    const kids = [...el.children];
    if (el.shadowRoot) kids.push(...el.shadowRoot.children);
    return kids;
  };

  function readPage({ filter = "all", depth = 15, ref } = {}) {
    const root = ref ? lookup(ref) : document.body;
    const out = [];
    let size = 0;
    let truncated = false;
    const emit = (text) => {
      if (size + text.length > MAX_CHARS) {
        truncated = true;
        return false;
      }
      out.push(text);
      size += text.length + 1;
      return true;
    };
    const walk = (el, indent) => {
      if (truncated || SKIP.has(el.tagName.toUpperCase())) return;
      if (el.getAttribute("aria-hidden") === "true" || !isVisible(el)) {
        // Hidden containers can still hold a visible fixed/absolute child; keep walking only if it has size.
        if (getComputedStyle(el).display === "none") return;
      }
      let emitted = false;
      const visible = isVisible(el);
      if (visible && isInteractive(el)) {
        emitted = emit(line(el, indent));
        // Interactive elements describe their own text; don't repeat their children
        // unless they contain other controls.
        if (!el.querySelector(INTERACTIVE)) return;
      } else if (visible && filter === "all") {
        const role = roleOf(el);
        if (role === "heading" || (role === "img" && el.alt) || LANDMARK[el.tagName] || el.getAttribute("role")) {
          emitted = emit(line(el, indent));
        } else {
          const own = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join(" ");
          const text = clean(own, 300);
          if (text.length > 1) emit(`${"  ".repeat(indent)}text "${text}"`);
        }
      }
      const nextIndent = emitted ? Math.min(indent + 1, depth) : indent;
      for (const child of children(el)) walk(child, nextIndent);
    };
    walk(root, 0);
    const header = `Page: ${document.title}\nURL: ${location.href}\nScroll: ${Math.round(scrollY)} of ${Math.max(0, document.documentElement.scrollHeight - innerHeight)}px\n`;
    const frames = document.querySelectorAll("iframe").length;
    return header + out.join("\n") + (truncated ? "\n[Output truncated at 50,000 characters. Pass a ref to read a smaller part.]" : "") +
      (frames ? `\n[Note: ${frames} iframe(s) are not included. Use a screenshot to see them.]` : "");
  }

  function find({ query }) {
    const tokens = clean(query, 200).toLowerCase().split(" ").filter(Boolean);
    const candidates = [...document.querySelectorAll(`${INTERACTIVE}, h1, h2, h3, h4, h5, h6, label, img[alt], [aria-label]`)].filter(isVisible);
    const scored = [];
    for (const el of candidates) {
      const hay = `${roleOf(el)} ${nameOf(el)} ${el.placeholder || ""} ${el.getAttribute("name") || ""} ${el.id}`.toLowerCase();
      const score = tokens.filter((t) => hay.includes(t)).length;
      if (score) scored.push({ el, score });
    }
    scored.sort((a, b) => b.score - a.score);
    const top = scored.slice(0, 20);
    if (!top.length) return `No elements match "${query}". Try read_page or a screenshot.`;
    return top.map(({ el }) => line(el, 0)).join("\n");
  }

  function pageText() {
    const text = document.body?.innerText || "";
    const body = text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}\n[Truncated]` : text;
    return `Page: ${document.title}\nURL: ${location.href}\n\n${body}`;
  }

  function resolve({ ref }) {
    const el = lookup(ref);
    let r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) {
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      r = el.getBoundingClientRect();
    }
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, label: `${roleOf(el)} "${nameOf(el)}"`, isPassword: el.type === "password" };
  }

  function deepElementAt(x, y) {
    let el = document.elementFromPoint(x, y);
    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }

  function describeAt({ x, y }) {
    const el = deepElementAt(x, y);
    if (!el) return { label: "empty area", isPassword: false };
    const target = el.closest(INTERACTIVE) || el;
    return { label: `${roleOf(target)} "${clean(nameOf(target), 60)}"`, isPassword: target.type === "password" };
  }

  function formInput({ ref, value }) {
    const el = lookup(ref);
    const fire = () => {
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };
    if (el.tagName === "INPUT" && el.type === "password") {
      throw new Error("Mira never types passwords. Use fill_saved_login, or ask the user to sign in.");
    }
    if (el.tagName === "INPUT" && el.type === "file") throw new Error("File uploads are not supported.");
    if (el.tagName === "SELECT") {
      const wanted = String(value).toLowerCase();
      const option = [...el.options].find((o) => o.value.toLowerCase() === wanted || o.text.trim().toLowerCase() === wanted);
      if (!option) throw new Error(`No option "${value}". Options: ${[...el.options].map((o) => o.text.trim()).join(", ")}`);
      el.value = option.value;
      fire();
      return `Selected "${option.text.trim()}" in ${nameOf(el) || ref}.`;
    }
    if (el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")) {
      const want = value === true || value === "true" || value === 1;
      if (el.checked !== want) el.click();
      return `${nameOf(el) || ref} is now ${el.checked ? "checked" : "unchecked"}.`;
    }
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      el.focus();
      el.value = String(value);
      fire();
      return `Set ${nameOf(el) || ref} to "${clean(String(value), 80)}".`;
    }
    if (el.isContentEditable) {
      el.focus();
      el.textContent = String(value);
      el.dispatchEvent(new InputEvent("input", { bubbles: true }));
      return `Set ${nameOf(el) || ref} text.`;
    }
    throw new Error(`${ref} (${roleOf(el)}) is not a form field. Click it instead.`);
  }

  function scrollTo({ ref }) {
    const el = lookup(ref);
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    return `Scrolled ${roleOf(el)} "${nameOf(el)}" into view.`;
  }

  function viewport() {
    return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio };
  }

  // ---------- Compatibility input ----------
  // Used when Chrome won't let Mira attach its debugger to a tab (for example
  // when another extension has injected a frame). These events are simulated,
  // so a few sites may ignore them.

  const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable=""], [contenteditable="true"]';

  const activeElement = () => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el && el !== document.body ? el : null;
  };

  const modifierFlags = (mods) => ({ altKey: !!(mods & 1), ctrlKey: !!(mods & 2), metaKey: !!(mods & 4), shiftKey: !!(mods & 8) });

  function pointer({ kind, x, y, button = "left", count = 1, mods = 0 }) {
    const el = deepElementAt(x, y);
    if (!el) throw new Error(`Nothing at (${Math.round(x)}, ${Math.round(y)}).`);
    const btn = { left: 0, middle: 1, right: 2 }[button] ?? 0;
    const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: btn, ...modifierFlags(mods) };
    const fire = (Type, type, extra = {}) => el.dispatchEvent(new Type(type, { ...base, ...extra }));
    const pointerOpts = { pointerId: 1, pointerType: "mouse", isPrimary: true };

    if (kind === "move") {
      fire(PointerEvent, "pointerover", pointerOpts);
      fire(MouseEvent, "mouseover");
      fire(PointerEvent, "pointermove", pointerOpts);
      fire(MouseEvent, "mousemove");
      return `Moved to ${roleOf(el)} "${clean(nameOf(el), 60)}".`;
    }
    if (kind === "down") {
      fire(PointerEvent, "pointerdown", { ...pointerOpts, buttons: 1 });
      fire(MouseEvent, "mousedown", { buttons: 1 });
      return "Pressed.";
    }
    if (kind === "up") {
      fire(PointerEvent, "pointerup", pointerOpts);
      fire(MouseEvent, "mouseup");
      return "Released.";
    }
    for (let i = 1; i <= count; i++) {
      fire(PointerEvent, "pointerdown", { ...pointerOpts, buttons: 1 << btn, detail: i });
      fire(MouseEvent, "mousedown", { buttons: 1 << btn, detail: i });
      if (i === 1) el.closest(FOCUSABLE)?.focus();
      fire(PointerEvent, "pointerup", { ...pointerOpts, detail: i });
      fire(MouseEvent, "mouseup", { detail: i });
      if (btn === 2) fire(MouseEvent, "contextmenu", { detail: i });
      else fire(MouseEvent, "click", { detail: i });
    }
    if (count === 2) fire(MouseEvent, "dblclick", { detail: 2 });
    if (count === 3) {
      const field = el.closest("input, textarea");
      if (field?.select) field.select();
      else getSelection()?.selectAllChildren(el.closest("p, li, td, div") || el);
    }
    return `Clicked ${roleOf(el)} "${clean(nameOf(el), 60)}".`;
  }

  function wheel({ x, y, dx, dy }) {
    let el = deepElementAt(x, y);
    el?.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: x, clientY: y, deltaX: dx, deltaY: dy }));
    while (el && el !== document.body && el !== document.documentElement) {
      const s = getComputedStyle(el);
      const canY = dy && /(auto|scroll|overlay)/.test(s.overflowY) && el.scrollHeight > el.clientHeight;
      const canX = dx && /(auto|scroll|overlay)/.test(s.overflowX) && el.scrollWidth > el.clientWidth;
      if (canY || canX) {
        el.scrollBy({ left: dx, top: dy, behavior: "instant" });
        return "Scrolled.";
      }
      el = el.parentElement;
    }
    window.scrollBy({ left: dx, top: dy, behavior: "instant" });
    return "Scrolled.";
  }

  function insertText({ text }) {
    const el = activeElement();
    if (!el) throw new Error("No text field is focused. Click the field first.");
    if (el.type === "password") throw new Error("Mira never types passwords. Use fill_saved_login, or ask the user to sign in.");
    if (document.execCommand("insertText", false, text)) return "Typed the text.";
    if ("value" in el && typeof el.setRangeText === "function") {
      el.setRangeText(text, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, "end");
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      return "Typed the text.";
    }
    throw new Error("The focused element doesn't accept text.");
  }

  function key({ key: name, code, text, mods = 0 }) {
    const target = activeElement() || document.body;
    const opts = { key: name, code, bubbles: true, cancelable: true, composed: true, ...modifierFlags(mods) };
    const proceed = target.dispatchEvent(new KeyboardEvent("keydown", opts));
    const command = mods & (2 | 4);
    if (proceed) {
      const isField = target.matches?.("input, textarea") || target.isContentEditable;
      if (name === "Enter") {
        if (target.tagName === "TEXTAREA" || target.isContentEditable) document.execCommand("insertLineBreak");
        else if (target.form) target.form.requestSubmit();
        else if (target.matches?.("a[href], button, [role=button]")) target.click();
      } else if (name === "Tab") {
        const all = [...document.querySelectorAll(FOCUSABLE)].filter((el) => isVisible(el) && !el.disabled);
        const i = all.indexOf(target);
        all[(i + (mods & 8 ? -1 : 1) + all.length) % all.length]?.focus();
      } else if (name === "Backspace" && isField) {
        document.execCommand("delete");
      } else if (name === "Delete" && isField) {
        document.execCommand("forwardDelete");
      } else if (command && name.toLowerCase() === "a") {
        if (target.select) target.select();
        else document.execCommand("selectAll");
      } else if (text && text !== "\r" && !command && !(mods & 1) && isField) {
        document.execCommand("insertText", false, text);
      }
    }
    target.dispatchEvent(new KeyboardEvent("keyup", opts));
    return `Pressed ${name}.`;
  }

  // ---------- Mira's visible cursor ----------
  // A purely visual pointer that glides to where Mira is about to act, so the
  // user can follow along. It ignores the mouse (pointer-events: none), so it
  // never gets in the way of real clicks or elementFromPoint.

  const CURSOR_CSS = `
    :host { all: initial; }
    .c { position: fixed; left: 0; top: 0; transition: transform .35s cubic-bezier(.3,.7,.3,1), opacity .3s; will-change: transform; }
    .c svg { display: block; filter: drop-shadow(0 2px 4px rgba(0,0,0,.35)); }
    .tag { position: absolute; left: 18px; top: 18px; padding: 2px 8px; border-radius: 999px; font: 600 11px/1.5 system-ui, sans-serif;
      color: #fff; background: linear-gradient(135deg, #6d5dfc, #c056f2); white-space: nowrap; box-shadow: 0 2px 8px rgba(109,93,252,.4); }
    .r { position: fixed; left: 0; top: 0; width: 36px; height: 36px; margin: -18px 0 0 -18px; border-radius: 50%;
      border: 2px solid #8b7dff; opacity: 0; pointer-events: none; }
    .r.go { animation: ripple .5s ease-out; }
    @keyframes ripple { from { opacity: .9; transform: scale(.3); } to { opacity: 0; transform: scale(1.4); } }
    .hl { position: fixed; border: 2px solid #8b7dff; border-radius: 6px; background: rgba(139,125,255,.08); opacity: 0; transition: all .25s; pointer-events: none; }`;

  function cursorRoot() {
    if (state.cursor?.host.isConnected) return state.cursor;
    const host = document.createElement("mira-cursor");
    host.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${CURSOR_CSS}</style><div class="hl"></div><div class="r"></div>
      <div class="c"><svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l15 11-6.5 1.2L16 21l-2.6 1.2-3.5-6.8L4 20z" fill="#6d5dfc" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="tag">Mira</span></div>`;
    document.documentElement.appendChild(host);
    const c = root.querySelector(".c");
    const start = state.cursorAt || { x: innerWidth / 2, y: innerHeight / 2 };
    c.style.transition = "none";
    c.style.transform = `translate(${start.x}px, ${start.y}px)`;
    c.getBoundingClientRect(); // apply the start position before animating
    c.style.transition = "";
    state.cursor = { host, c, r: root.querySelector(".r"), hl: root.querySelector(".hl") };
    return state.cursor;
  }

  function cursor({ x, y, click }) {
    const { c, r, hl } = cursorRoot();
    c.style.opacity = "1";
    c.style.transform = `translate(${x}px, ${y}px)`;
    state.cursorAt = { x, y };
    // Outline the element under the cursor.
    const el = deepElementAt(x, y)?.closest(INTERACTIVE);
    const rect = el?.getBoundingClientRect();
    if (rect && rect.width < innerWidth * 0.9 && rect.height < innerHeight * 0.6) {
      Object.assign(hl.style, { left: `${rect.left - 3}px`, top: `${rect.top - 3}px`, width: `${rect.width + 6}px`, height: `${rect.height + 6}px`, opacity: "1" });
    } else {
      hl.style.opacity = "0";
    }
    if (click) {
      setTimeout(() => {
        r.style.left = `${x}px`;
        r.style.top = `${y}px`;
        r.classList.remove("go");
        r.getBoundingClientRect();
        r.classList.add("go");
      }, 330);
    }
    clearTimeout(state.cursorTimer);
    state.cursorTimer = setTimeout(() => {
      c.style.opacity = "0";
      hl.style.opacity = "0";
    }, 2500);
    return "ok";
  }

  // Hide instantly (e.g. right before a screenshot) so it never covers content.
  function cursorHide() {
    if (!state.cursor) return "ok";
    for (const el of [state.cursor.c, state.cursor.hl]) {
      el.style.transition = "none";
      el.style.opacity = "0";
      el.getBoundingClientRect();
      el.style.transition = "";
    }
    return "ok";
  }

  // Types into the focused field one piece at a time so the user sees it happen
  // (compatibility mode; the debugger path types from browser.js).
  async function typeText({ text, delayMs = 25 }) {
    const el = activeElement();
    if (!el) throw new Error("No text field is focused. Click the field first.");
    if (el.type === "password") throw new Error("Mira never types passwords. Use fill_saved_login, or ask the user to sign in.");
    const pieces = text.length > 120 ? text.match(/[\s\S]{1,8}/g) : [...text];
    for (const piece of pieces) {
      insertText({ text: piece });
      await new Promise((r) => setTimeout(r, delayMs));
    }
    return "Typed the text.";
  }

  // A cheap summary of the page for proactive checks.
  function glance() {
    const hasPassword = [...document.querySelectorAll('input[type="password"]')].some(isVisible);
    const text = (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").slice(0, 15000);
    return { title: document.title, url: location.href, text, hasPassword };
  }

  const ops = {
    readPage, find, pageText, resolve, describeAt, formInput, scrollTo, viewport, glance,
    pointer, wheel, insertText, key, cursor, cursorHide, typeText,
    describeRef: ({ ref }) => resolve({ ref }),
  };
  try {
    const value = ops[op](args || {});
    // Async ops resolve to the same shape (executeScript waits for promises).
    if (value instanceof Promise) return value.then((v) => ({ ok: true, value: v }), (err) => ({ ok: false, error: err.message }));
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
