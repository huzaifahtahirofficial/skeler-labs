// Assembles the enterprise console into dist/ by combining enterprise-only
// pages and scripts with the shared assets from web/ (single source of truth).
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const shared = join(here, "..", "web");
const src = join(here, "src");
const dist = join(here, "dist");

const ownFiles = [
  "index.html",
  "login.html",
  "university.html",
  "corporate.html",
  "auth-callback.html",
  "config.js",
  "assets/css/enterprise.css",
  "assets/js/enterprise-shell.js",
  "assets/js/enterprise-console.js",
  "assets/js/enterprise-login.js",
];

const sharedFiles = [
  "assets/css/app.css",
  "assets/js/core.js",
  "assets/js/university-launcher.js",
  "assets/js/auth-callback.js",
  "assets/img/plush-mark.png",
  "assets/img/lab-completed.webp",
  "assets/img/emojis",
  "favicon-32.png",
  "favicon-192.png",
  "favicon.svg",
  "apple-touch-icon.png",
];

async function copy(from, to) {
  await mkdir(dirname(to), { recursive: true });
  await cp(from, to, { recursive: true });
}

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

for (const file of ownFiles) await copy(join(src, file), join(dist, file));
for (const file of sharedFiles) await copy(join(shared, file), join(dist, file));

await writeFile(join(dist, "robots.txt"), "User-agent: *\nDisallow: /\n");
console.log("Built enterprise console into " + dist);
