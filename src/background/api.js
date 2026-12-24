// Talking to the Mira backend: account data, and Claude through the server's
// proxy. The server holds the Anthropic API key and picks the model; the
// extension only sends the user's sign-in token.

import Anthropic from "@anthropic-ai/sdk";
import { CONFIG, idToken } from "./auth.js";

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || `Request failed (${status}).`);
    this.status = status;
    this.code = code;
  }
}

export async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`${CONFIG.accountsUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${await idToken()}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data?.error?.type, data?.error?.message);
  return data;
}

// The model is chosen by the server; this placeholder is replaced there.
export const SERVER_MODEL = "mira-default";

// A fresh client per request, so it always carries a current ID token.
export async function claude() {
  return new Anthropic({
    baseURL: `${CONFIG.accountsUrl}/api/claude`,
    apiKey: null,
    authToken: await idToken(),
    dangerouslyAllowBrowser: true,
  });
}
