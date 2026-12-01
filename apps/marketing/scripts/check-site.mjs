import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Static-output regression checks. Browser layout, keyboard and real Provider
// acceptance are deliberately separate; this script does not start the app.
const root = process.argv[2] ? resolve(process.argv[2]) : resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const origin = "https://dovspace.cn";
const routes = ["/", "/get-started/", "/desktop/", "/download/", "/plans/", "/security/"];
const htmlFor = (path) => readFileSync(resolve(root, `.${path}`, "index.html"), "utf8");
const targets = new Map();
for (const route of routes) {
  const html = htmlFor(route);
  const canonical = `${origin}${route}`;
  assert(html.includes(`rel="canonical" href="${canonical}"`), `${route}: canonical`);
  assert(html.includes(`property="og:url" content="${canonical}"`), `${route}: og:url`);
  assert.equal((html.match(/<h1(?:\s|>)/g) ?? []).length, 1, `${route}: one H1`);
  assert(html.includes('href="/get-started/#team-evaluation"'), `${route}: evaluation CTA`);
  assert(!/<form(?:\s|>)/i.test(html), `${route}: no unconfigured lead form`);
  assert(!/<script[^>]*src="https?:/i.test(html), `${route}: no third-party script`);
  for (const match of html.matchAll(/\b(?:href|src)="([^"#][^"]*)"/g)) {
    const value = match[1].replaceAll("&amp;", "&");
    const url = new URL(value, `${origin}${route}`);
    if (url.origin === origin) targets.set(url.href, url);
  }
  for (const match of html.matchAll(/href="#([^"]+)"/g)) {
    assert(html.includes(`id="${match[1]}"`), `${route}: missing #${match[1]}`);
  }
}
for (const url of targets.values()) {
  const file = resolve(root, `.${decodeURIComponent(url.pathname)}`);
  assert(file === root || file.startsWith(`${root}${sep}`), "path must stay in the artifact");
  const target = existsSync(resolve(file, "index.html")) ? resolve(file, "index.html") : file;
  assert(existsSync(target), `missing static target: ${url.pathname}`);
  if (url.hash) assert(readFileSync(target, "utf8").includes(`id="${decodeURIComponent(url.hash.slice(1))}"`), `missing fragment: ${url.href}`);
}
const sitemap = readFileSync(resolve(root, "sitemap.xml"), "utf8");
assert.deepEqual([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).sort(), routes.map((p) => `${origin}${p}`).sort());
assert(readFileSync(resolve(root, "robots.txt"), "utf8").includes(`Sitemap: ${origin}/sitemap.xml`));
for (const file of ["LICENSE", "LICENSE.t3code", "THIRD_PARTY_NOTICES.txt", "legal.html", "screenshots/SOURCE.json"]) assert(existsSync(resolve(root, file)), `missing notice: ${file}`);
const home = htmlFor("/");
assert(home.includes('id="teams"') && home.includes('class="trust-faq"'), "team scenarios and FAQ");
assert(home.includes("单 Agent 操作者") && home.includes("统一设计尚未收口"), "current product boundaries remain visible");
console.log(`Marketing checks passed: ${routes.length} routes, ${targets.size} internal targets, canonical metadata, sitemap, evaluation CTA and notices. Browser and Provider acceptance are not included.`);
