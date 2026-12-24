// Signs the extension in to the user's Mira account. The accounts site hands
// over a one-time Firebase custom token (see index.js, onMessageExternal);
// Firebase then keeps the session and refreshes ID tokens on its own.

import { initializeApp } from "firebase/app";
import { getAuth, onAuthStateChanged, signInWithCustomToken, signOut as firebaseSignOut } from "firebase/auth/web-extension";

/* global __MIRA_CONFIG__ */
export const CONFIG = __MIRA_CONFIG__;

export class NotSignedInError extends Error {
  constructor() {
    super("Sign in to Mira to continue.");
  }
}

let auth;
function firebaseAuth() {
  auth ??= getAuth(initializeApp(CONFIG.firebase));
  return auth;
}

export async function currentUser() {
  if (!CONFIG.firebase.apiKey) return null;
  await firebaseAuth().authStateReady();
  return firebaseAuth().currentUser;
}

export async function idToken() {
  const user = await currentUser();
  if (!user) throw new NotSignedInError();
  return user.getIdToken();
}

export const signIn = (customToken) => signInWithCustomToken(firebaseAuth(), customToken);
export const signOut = () => firebaseSignOut(firebaseAuth());
export const onChange = (callback) => CONFIG.firebase.apiKey && onAuthStateChanged(firebaseAuth(), callback);

export function connectUrl() {
  return `${CONFIG.accountsUrl}/extension/connect?ext=${chrome.runtime.id}`;
}
