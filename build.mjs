// Bundles the background service worker into extension/dist/. The side panel is
// plain JS and needs no build step.
//
// Server and Firebase settings come from a .env file next to this one (see
// .env.example) or from environment variables, and are compiled in as
// __MIRA_CONFIG__.
//
// `npm run watch` rebuilds on every change and the unpacked extension reloads
// itself (see src/background/updates.js): no clicking reload in Chrome.
import * as esbuild from "esbuild";
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from "node:fs";

const WATCH = process.argv.includes("--watch");

function loadEnv(file) {
  if (!existsSync(file)) return {};
  return Object.fromEntries(
    readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
      .filter(Boolean)
      .map(([, key, value]) => [key, value.replace(/^["']|["']$/g, "")])
  );
}

const env = { ...loadEnv(".env"), ...process.env };
const config = {
  accountsUrl: (env.MIRA_ACCOUNTS_URL || "https://accounts.dreamymonk.xyz").replace(/\/$/, ""),
  firebase: {
    apiKey: env.FIREBASE_API_KEY || "",
    authDomain: env.FIREBASE_AUTH_DOMAIN || "",
    projectId: env.FIREBASE_PROJECT_ID || "",
    appId: env.FIREBASE_APP_ID || "",
  },
};
if (!config.firebase.apiKey) console.warn("⚠ FIREBASE_API_KEY is not set: sign-in won't work. Copy .env.example to .env and fill it in.");

// Sign-in only works from sites the manifest lists. Add this build's accounts
// site when it runs on another address; the others stay (index.js only accepts
// tokens from MIRA_ACCOUNTS_URL anyway).
function allowAccountsSite() {
  const file = "extension/manifest.json";
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  const pattern = `${new URL(config.accountsUrl).origin}/*`;
  if (manifest.externally_connectable.matches.includes(pattern)) return;
  manifest.externally_connectable.matches.push(pattern);
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Added ${pattern} to externally_connectable in ${file}`);
}
allowAccountsSite();

const options = {
  entryPoints: ["src/background/index.js"],
  outfile: "extension/dist/background.js",
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "chrome116",
  sourcemap: true,
  logLevel: "info",
  define: { __MIRA_CONFIG__: JSON.stringify(config), __MIRA_DEV_RELOAD__: JSON.stringify(WATCH) },
};

// The extension polls this file in watch mode and reloads when it changes.
function stamp(reason) {
  mkdirSync("extension/dist", { recursive: true });
  writeFileSync("extension/dist/build-info.json", JSON.stringify({ builtAt: Date.now(), reason }));
}

if (WATCH) {
  const ctx = await esbuild.context({
    ...options,
    plugins: [{ name: "stamp", setup: (b) => b.onEnd((r) => !r.errors.length && stamp("background")) }],
  });
  await ctx.watch();
  // The side panel, manifest and icons aren't bundled; reload for them too.
  let timer;
  watch("extension", { recursive: true }, (_event, file) => {
    if (!file || file.startsWith("dist")) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      stamp(file);
      console.log(`↻ ${file} changed: Mira will reload`);
    }, 150);
  });
  console.log("Watching for changes. Load the extension once; it reloads itself after each change.");
} else {
  await esbuild.build(options);
  stamp("build");
}
