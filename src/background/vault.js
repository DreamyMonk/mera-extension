// Local-only password vault. Entries are encrypted with AES-GCM using a key
// derived from the master password (PBKDF2-SHA256). The encrypted blob lives in
// chrome.storage.local; the unlocked key lives only in chrome.storage.session
// (memory, not disk) and auto-locks. Nothing here is ever sent to the AI or
// over the network.

const ITERATIONS = 600_000;
const AUTO_LOCK_MS = 15 * 60 * 1000;

const enc = new TextEncoder();
const dec = new TextDecoder();
const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password, salt) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
}

async function encryptEntries(key, entries) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(entries)));
  return { iv: toB64(iv), data: toB64(data) };
}

async function decryptEntries(key, stored) {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(stored.iv) }, key, fromB64(stored.data));
  return JSON.parse(dec.decode(plain));
}

async function loadStored() {
  const { vault } = await chrome.storage.local.get("vault");
  return vault || null;
}

async function sessionKey() {
  const { vaultKey, vaultUnlockedAt } = await chrome.storage.session.get(["vaultKey", "vaultUnlockedAt"]);
  if (!vaultKey) return null;
  if (Date.now() - vaultUnlockedAt > AUTO_LOCK_MS) {
    await lock();
    return null;
  }
  return crypto.subtle.importKey("raw", fromB64(vaultKey), "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function rememberKey(key) {
  const raw = await crypto.subtle.exportKey("raw", key);
  await chrome.storage.session.set({ vaultKey: toB64(raw), vaultUnlockedAt: Date.now() });
}

export async function lock() {
  await chrome.storage.session.remove(["vaultKey", "vaultUnlockedAt"]);
}

async function openEntries() {
  const stored = await loadStored();
  const key = await sessionKey();
  if (!stored || !key) throw new Error("The password vault is locked. Unlock it in the Passwords tab.");
  return { key, stored, entries: await decryptEntries(key, stored) };
}

async function saveEntries(key, stored, entries) {
  const { iv, data } = await encryptEntries(key, entries);
  await chrome.storage.local.set({ vault: { ...stored, iv, data } });
}

function originOf(site) {
  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(site) ? site : `https://${site}`);
  } catch {
    throw new Error("Enter a valid site address, e.g. https://admin.shopify.com");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http(s) sites are supported.");
  return url.origin;
}

export async function status() {
  return { exists: !!(await loadStored()), unlocked: !!(await sessionKey()) };
}

export async function create(password) {
  if (await loadStored()) throw new Error("A vault already exists.");
  if (!password || password.length < 10) throw new Error("Use at least 10 characters.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(password, salt);
  const { iv, data } = await encryptEntries(key, []);
  await chrome.storage.local.set({ vault: { v: 1, salt: toB64(salt), iterations: ITERATIONS, iv, data } });
  await rememberKey(key);
}

export async function unlock(password) {
  const stored = await loadStored();
  if (!stored) throw new Error("No vault yet.");
  const key = await deriveKey(password, fromB64(stored.salt));
  try {
    await decryptEntries(key, stored);
  } catch {
    throw new Error("Wrong master password.");
  }
  await rememberKey(key);
}

export async function list() {
  const { entries } = await openEntries();
  return entries.map(({ id, origin, username }) => ({ id, origin, username }));
}

export async function add(site, username, password) {
  if (!password) throw new Error("Enter a password.");
  const origin = originOf(site);
  const { key, stored, entries } = await openEntries();
  entries.push({ id: crypto.randomUUID(), origin, username: username || "", password });
  await saveEntries(key, stored, entries);
}

export async function remove(id) {
  const { key, stored, entries } = await openEntries();
  await saveEntries(key, stored, entries.filter((e) => e.id !== id));
}

export async function reveal(id) {
  const { entries } = await openEntries();
  const entry = entries.find((e) => e.id === id);
  if (!entry) throw new Error("Login not found.");
  return entry.password;
}

// Fills a saved login into the tab. Only fills frames whose origin exactly
// matches the saved origin, so a look-alike or injected page can't receive it.
export async function fill(tabId, id) {
  const tab = await chrome.tabs.get(tabId);
  const tabOrigin = tab.url ? new URL(tab.url).origin : "";
  const { entries } = await openEntries();
  const entry = id
    ? entries.find((e) => e.id === id)
    : entries.find((e) => e.origin === tabOrigin);
  if (!entry) return { filled: false, message: `No saved login for ${tabOrigin || "this page"}.` };

  const inject = (target) => chrome.scripting.executeScript({ target, func: fillLoginForm, args: [entry.origin, entry.username, entry.password] });
  // Frames owned by other extensions make an all-frames injection fail; fall back to the main page.
  const results = await inject({ tabId, allFrames: true }).catch(() => inject({ tabId, frameIds: [0] }));
  const filled = results.some((r) => r.result === "filled" || r.result === "username-only");
  if (!filled) {
    const wrongSite = entry.origin !== tabOrigin;
    return {
      filled: false,
      message: wrongSite
        ? `This login is for ${entry.origin}, but the tab is on ${tabOrigin}.`
        : "Couldn't find a login form on this page.",
    };
  }
  const usernameOnly = results.every((r) => r.result !== "filled");
  const masked = entry.username ? `${entry.username.slice(0, 2)}***` : "(no username)";
  return {
    filled: true,
    message: usernameOnly
      ? `Filled the username (${masked}) for ${entry.origin}. The password field will appear on the next step; call fill_saved_login again then.`
      : `Filled the saved login (${masked}) for ${entry.origin}. The form was not submitted.`,
  };
}

// Injected into the page. Must be self-contained.
function fillLoginForm(expectedOrigin, username, password) {
  if (location.origin !== expectedOrigin) return "wrong-origin";
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && !el.disabled;
  };
  const setValue = (el, value) => {
    el.focus();
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const textLike = 'input[type="email"], input[type="text"], input[type="tel"], input:not([type]), input[autocomplete="username"]';
  const pass = [...document.querySelectorAll('input[type="password"]')].find(visible);
  const scope = pass?.form || document;
  const userFields = [...scope.querySelectorAll(textLike)].filter(visible);
  let user = userFields.find((el) => /user|email|login|account/i.test(`${el.name} ${el.id} ${el.autocomplete} ${el.placeholder}`));
  if (!user && pass) {
    // The text field closest before the password field.
    user = userFields.filter((el) => el.compareDocumentPosition(pass) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
  }
  if (!pass) {
    if (user && username) {
      setValue(user, username);
      return "username-only";
    }
    return "no-form";
  }
  if (user && username) setValue(user, username);
  setValue(pass, password);
  return "filled";
}
