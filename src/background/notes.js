// Mira's long-term memory: short notes about each business (goals, facts,
// decisions, follow-ups), stored on the Mira server per business and shown to
// Claude at the start of every new chat.

import { api } from "./api.js";

const base = (businessId) => `/api/businesses/${businessId}/notes`;

export async function list(businessId) {
  if (!businessId) return [];
  return (await api(base(businessId))).notes;
}

export async function add(businessId, text, category = "fact", due = "") {
  text = String(text || "").trim();
  if (!text) throw new Error("The note is empty.");
  await api(base(businessId), { method: "POST", body: { text, category, due } });
}

export const remove = (businessId, id) => api(`${base(businessId)}/${id}`, { method: "DELETE" });

export const clear = (businessId) => api(base(businessId), { method: "DELETE" });

// Called once a follow-up has been acted on, so it stops coming back.
export const clearDue = (businessId, id) => api(`${base(businessId)}/${id}`, { method: "PATCH", body: { clearDue: true } });

// The notes as a block of text for the system prompt.
export async function asPrompt(businessId) {
  const notes = await list(businessId).catch(() => []);
  if (!notes.length) return "";
  const today = new Date().toISOString().slice(0, 10);
  return notes
    .map((n) => {
      const due = n.due ? ` (follow up ${n.due}${n.due <= today ? ", DUE NOW" : ""})` : "";
      return `- [${n.date}] ${n.category}: ${n.text}${due}`;
    })
    .join("\n");
}
