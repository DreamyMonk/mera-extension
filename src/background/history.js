// Chat history, saved on this device in IndexedDB. Two stores:
//   chats: the full conversation as sent to Claude (system, tools, messages
//          with screenshots), so a chat can be resumed exactly as it was;
//   meta:  title, dates and a light transcript of what the user saw, for
//          listing, re-rendering the panel and searching past chats.

const DB_NAME = "mira";
let dbPromise;

function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("chats", { keyPath: "id" });
      req.result.createObjectStore("meta", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function run(stores, mode, fn) {
  return db().then(
    (d) =>
      new Promise((resolve, reject) => {
        const tx = d.transaction(stores, mode);
        const result = fn(tx);
        tx.oncomplete = () => resolve(result?.result ?? result);
        tx.onerror = () => reject(tx.error);
      })
  );
}

export function save(chat, meta) {
  return run(["chats", "meta"], "readwrite", (tx) => {
    tx.objectStore("chats").put(chat);
    tx.objectStore("meta").put(meta);
  });
}

export async function get(id) {
  const [chat, meta] = await Promise.all([
    run(["chats"], "readonly", (tx) => tx.objectStore("chats").get(id)),
    run(["meta"], "readonly", (tx) => tx.objectStore("meta").get(id)),
  ]);
  return chat && meta ? { chat, meta } : null;
}

async function allMeta() {
  const metas = await run(["meta"], "readonly", (tx) => tx.objectStore("meta").getAll());
  return metas.sort((a, b) => b.updatedAt - a.updatedAt);
}

// Chats for one business (chats saved before businesses existed show everywhere).
const forBusiness = (m, businessId) => !businessId || !m.businessId || m.businessId === businessId;

export async function list(businessId) {
  return (await allMeta()).filter((m) => forBusiness(m, businessId)).map(({ id, title, createdAt, updatedAt, transcript }) => ({
    id,
    title,
    createdAt,
    updatedAt,
    preview: [...transcript].reverse().find((t) => t.kind === "assistant")?.text.slice(0, 120) || "",
  }));
}

export function remove(id) {
  return run(["chats", "meta"], "readwrite", (tx) => {
    tx.objectStore("chats").delete(id);
    tx.objectStore("meta").delete(id);
  });
}

export function clear() {
  return run(["chats", "meta"], "readwrite", (tx) => {
    tx.objectStore("chats").clear();
    tx.objectStore("meta").clear();
  });
}

// Deletes chats not touched for `days` days (0 = keep forever).
export async function prune(days) {
  if (!days) return;
  const cutoff = Date.now() - days * 86400000;
  for (const m of await allMeta()) if (m.updatedAt < cutoff) await remove(m.id);
}

// Simple keyword search over what was said in past chats.
export async function search(query, excludeId, businessId) {
  const tokens = String(query || "").toLowerCase().split(/\W+/).filter((t) => t.length > 2);
  if (!tokens.length) return [];
  const hits = [];
  for (const m of await allMeta()) {
    if (m.id === excludeId || !forBusiness(m, businessId)) continue;
    for (const item of m.transcript) {
      if (!["user", "assistant", "step"].includes(item.kind)) continue;
      const text = item.text.toLowerCase();
      const score = tokens.filter((t) => text.includes(t)).length;
      if (score) hits.push({ score, date: new Date(item.at || m.updatedAt).toISOString().slice(0, 10), title: m.title, kind: item.kind, text: item.text });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 8);
}
