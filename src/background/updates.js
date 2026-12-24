// Keeping Mira up to date without removing and re-adding it (which would wipe
// the password vault, chats and settings).
//
// - Chrome Web Store installs: Chrome downloads updates on its own; we ask it
//   to check often and apply an update as soon as Mira isn't busy.
// - Development (`npm run watch`): the unpacked extension reloads itself
//   whenever a rebuild finishes.

/* global __MIRA_DEV_RELOAD__ */
const DEV_RELOAD = __MIRA_DEV_RELOAD__;
const CHECK_ALARM = "mira-update-check";
const CHECK_EVERY_MINUTES = 180;

export function startUpdates({ isBusy, notify }) {
  // Apply a reload once nothing is running, so a task or Autopilot check is never cut off.
  let pending = null;
  const applyWhenIdle = () => {
    if (!pending) return;
    if (isBusy()) return setTimeout(applyWhenIdle, 5000);
    notify(pending);
    setTimeout(() => chrome.runtime.reload(), 300);
  };

  // ---- Chrome Web Store updates ----
  chrome.runtime.onUpdateAvailable.addListener((details) => {
    pending = `Updating Mira to version ${details.version}…`;
    applyWhenIdle();
  });
  const check = () => chrome.runtime.requestUpdateCheck?.().catch(() => {}); // a no-op for unpacked installs
  chrome.alarms.onAlarm.addListener((a) => a.name === CHECK_ALARM && check());
  chrome.alarms.get(CHECK_ALARM).then((a) => a || chrome.alarms.create(CHECK_ALARM, { delayInMinutes: 1, periodInMinutes: CHECK_EVERY_MINUTES }));

  // Tell the user once after an update.
  chrome.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
    const version = chrome.runtime.getManifest().version;
    if (reason === "update" && previousVersion !== version) chrome.storage.local.set({ updatedTo: version });
  });

  // ---- Development: reload when `npm run watch` rebuilds ----
  if (DEV_RELOAD) {
    const url = chrome.runtime.getURL("dist/build-info.json");
    const read = () => fetch(url, { cache: "no-store" }).then((r) => r.json()).then((j) => j.builtAt).catch(() => null);
    let current;
    read().then((v) => (current = v));
    setInterval(async () => {
      const latest = await read();
      if (current && latest && latest !== current) {
        current = latest;
        pending = "Mira was rebuilt; reloading…";
        applyWhenIdle();
      }
    }, 1000);
    // Keep the worker awake in development so changes are picked up right away.
    setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
    console.log("[Mira] development mode: reloads itself after each rebuild");
  }
}

// Shown in the panel the first time it opens after an update.
export async function takeUpdateNotice() {
  const { updatedTo } = await chrome.storage.local.get("updatedTo");
  if (!updatedTo) return null;
  await chrome.storage.local.remove("updatedTo");
  return `Mira was updated to version ${updatedTo}.`;
}
