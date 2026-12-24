// Builds the zip to upload to the Chrome Web Store: releases/mira-<version>.zip
//
//   npm run package           package the current version
//   npm run package -- --bump  bump the patch version first (each upload needs a higher version)
//
// The packaged manifest drops the localhost entry used for local development,
// and source maps and dev files are left out.
import AdmZip from "adm-zip";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const manifestPath = "extension/manifest.json";
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

if (process.argv.includes("--bump")) {
  const parts = manifest.version.split(".").map(Number);
  while (parts.length < 3) parts.push(0);
  parts[2] += 1;
  manifest.version = parts.join(".");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  pkg.version = manifest.version;
  writeFileSync("package.json", `${JSON.stringify(pkg, null, 2)}\n`);
  console.log(`Version bumped to ${manifest.version}`);
}

const store = structuredClone(manifest);
if (store.externally_connectable?.matches) {
  store.externally_connectable.matches = store.externally_connectable.matches.filter((m) => !/localhost|127\.0\.0\.1/.test(m));
}

const skip = (path) => /\.map$/.test(path) || /build-info\.json$/.test(path) || /(^|\/)\./.test(path);
const zip = new AdmZip();
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = relative("extension", full).replace(/\\/g, "/");
    if (statSync(full).isDirectory()) walk(full);
    else if (rel !== "manifest.json" && !skip(rel)) zip.addFile(rel, readFileSync(full));
  }
};
walk("extension");
zip.addFile("manifest.json", Buffer.from(`${JSON.stringify(store, null, 2)}\n`));
zip.addFile("LICENSE", readFileSync("LICENSE"));

mkdirSync("releases", { recursive: true });
const out = `releases/mira-${manifest.version}.zip`;
zip.writeZip(out);
console.log(`Packaged ${out} (${zip.getEntries().length} files). Upload it at https://chrome.google.com/webstore/devconsole`);
