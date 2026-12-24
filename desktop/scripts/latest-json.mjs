// Writes latest.json, the file installed copies of Bolo read to find updates, from the signed packages attached to
// a GitHub release, and attaches it to that release. The Release workflow runs it; run it again by hand after
// adding packages built elsewhere (each needs its signature file next to it):
//
//   node desktop/scripts/latest-json.mjs v2.3.0
//
// Needs the GitHub CLI, signed in (or GH_TOKEN).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// package -> the updater's names for it: "<os>-<arch>-<installer>"
const TARGETS = [
  [/_x64-setup\.exe$/, "windows-x86_64-nsis"],
  [/_amd64\.AppImage$/, "linux-x86_64-appimage"],
  [/_amd64\.deb$/, "linux-x86_64-deb"],
  [/\.x86_64\.rpm$/, "linux-x86_64-rpm"],
  [/-x86_64\.pkg\.tar\.zst$/, "linux-x86_64-pacman"], // our own name for it, see src-tauri/src/updates.rs
  [/_aarch64\.app\.tar\.gz$/, "darwin-aarch64-app"],
];

const tag = process.argv[2];
if (!/^v\d+\.\d+\.\d+/.test(tag || "")) { console.error("usage: node latest-json.mjs v<version>"); process.exit(1); }
const gh = (...a) => execFileSync("gh", a, { encoding: "utf8" });
const release = JSON.parse(gh("release", "view", tag, "--json", "assets,body"));
const { nameWithOwner } = JSON.parse(gh("repo", "view", "--json", "nameWithOwner"));
const names = release.assets.map(a => a.name);
const dir = mkdtempSync(join(tmpdir(), "bolo-latest-"));

const platforms = {};
for (const [pattern, target] of TARGETS) {
  const name = names.find(n => pattern.test(n));
  if (!name) { console.log(`- ${target}: no package in this release`); continue; }
  const sig = name + (name.endsWith(".pkg.tar.zst") ? ".minisig" : ".sig"); // pacman takes a .sig for a PGP signature
  if (!names.includes(sig)) throw new Error(`${name} has no ${sig}: it was built without the signing key`);
  gh("release", "download", tag, "--dir", dir, "--pattern", sig);
  platforms[target] = {
    signature: readFileSync(join(dir, sig), "utf8").trim(),
    url: `https://github.com/${nameWithOwner}/releases/download/${tag}/${encodeURIComponent(name)}`,
  };
  console.log(`+ ${target}: ${name}`);
}
if (!Object.keys(platforms).length) throw new Error("no signed packages found");

const out = join(dir, "latest.json");
writeFileSync(out, JSON.stringify({
  version: tag.slice(1),
  notes: release.body.split(/\r?\n---\r?\n/)[0].trim(), // the changelog part, without the install instructions
  pub_date: new Date().toISOString(),
  platforms,
}, null, 2));
gh("release", "upload", tag, out, "--clobber");
console.log(`latest.json attached to ${tag}`);
