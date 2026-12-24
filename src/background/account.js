// The signed-in user's account (plan, usage, businesses) and which business
// Mira is currently working for. Cached briefly so the agent and proactive
// checks don't hit the server on every step.

import { api } from "./api.js";
import { CONFIG, connectUrl, currentUser } from "./auth.js";

let cache = null;
const CACHE_MS = 60_000;

export async function get({ fresh = false } = {}) {
  if (!(await currentUser())) {
    cache = null;
    return { signedIn: false, connectUrl: connectUrl(), accountsUrl: CONFIG.accountsUrl };
  }
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const me = await api("/api/me");
  const { currentBusinessId } = await chrome.storage.local.get("currentBusinessId");
  const business = me.businesses.find((b) => b.id === currentBusinessId) || me.businesses[0] || null;
  const value = { signedIn: true, ...me, business, businessId: business?.id || null, accountsUrl: CONFIG.accountsUrl, connectUrl: connectUrl() };
  cache = { value, at: Date.now() };
  return value;
}

export async function setBusiness(id) {
  await chrome.storage.local.set({ currentBusinessId: id });
  cache = null;
}

export async function saveAbout(about) {
  return saveBusiness({ about });
}

// Saves the current business's profile: name, type, website, about, goals, channels, competitors.
export async function saveBusiness(fields) {
  const account = await get();
  if (!account.businessId) throw new Error("No business selected.");
  const allowed = ["name", "type", "website", "about", "goals", "channels", "competitors"];
  const body = Object.fromEntries(Object.entries(fields || {}).filter(([k]) => allowed.includes(k)));
  await api(`/api/businesses/${account.businessId}`, { method: "PATCH", body });
  cache = null;
}

// Adds a business (or client) and switches to it.
export async function addBusiness(name) {
  const { id } = await api("/api/businesses", { method: "POST", body: { name } });
  await setBusiness(id);
  return { id };
}

// How the user works: owner, agency, freelancer or in_house.
export async function setRole(role) {
  await api("/api/me", { method: "PATCH", body: { role } });
  cache = null;
}

export function forget() {
  cache = null;
}
