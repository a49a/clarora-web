// Deterministic browser properties for the handbook search/navigation fixes.
// Runs against the real built dist served by the real preview server, with the
// real guide.js. Requires `npm run build` first (check:browser does this in CI).
//
// Reproducible seed: CLARORA_PROPERTY_SEED (default 20261202). A failing case
// prints the exact language, target and query pair needed to replay it.
import { chromium } from "playwright";
import { staticSiteServer } from "./serve.mjs";
import { access } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..", "dist");
const prefix = "/preview/clarora-web";
const seed = Number(process.env.CLARORA_PROPERTY_SEED ?? 20261202);

let failures = 0;
let passed = 0;
const fail = (name, detail) => { failures += 1; console.error(`✗ ${name}${detail ? `: ${detail}` : ""}`); };
const pass = name => { passed += 1; console.log(`✓ ${name}`); };
const sameSet = (a, b) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");

function mulberry32(a) {
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = mulberry32(seed);
function sample(list, count) {
  const copy = [...list];
  const chosen = [];
  while (copy.length && chosen.length < count) chosen.push(copy.splice(Math.floor(random() * copy.length), 1)[0]);
  return chosen;
}

const languages = [
  { lang: "zh", guide: "guide.html", home: "index.html" },
  { lang: "es", guide: "guide.es.html", home: "index.es.html" },
];

let distReady = true;
try {
  await access(path.join(root, "guide.html"));
} catch {
  distReady = false;
  console.error("✗ dist 尚未构建,请先 npm run build");
}

const server = staticSiteServer({ prefix });
let browser;
let base;
let site;
let currentFamily = "setup";
const pageErrors = [];
const startServer = () => new Promise((resolve, reject) => {
  const onError = error => { server.off("error", onError); reject(error); };
  server.once("error", onError);
  server.listen(0, "127.0.0.1", () => { server.off("error", onError); resolve(); });
});
const closeServer = () => new Promise(resolve => server.close(resolve));

async function newPage(options = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", ...options });
  await page.context().route("**/*", route => {
    if (new URL(route.request().url()).origin === base) return route.continue();
    return route.abort("blockedbyclient");
  });
  page.on("pageerror", error => pageErrors.push(`${currentFamily}: ${error.message}`));
  return page;
}

async function run() {
  // ── search filtering is exact for generated, empty, no-result and
  //    diacritic-insensitive queries ──────────────────────────────────────
  async function searchFilterProperties() {
    for (const { lang, guide } of languages) {
      currentFamily = `search-filter:${lang}`;
      const errorStart = pageErrors.length;
      const page = await newPage();
      try {
        await page.goto(`${site}/${guide}`, { waitUntil: "load" });
        const terms = await page.evaluate(() => {
          const chapters = [...document.querySelectorAll("[data-guide-chapter]")];
          return [...new Set(chapters.flatMap(chapter =>
            (chapter.dataset.keywords ?? "").split(/\s+/).filter(term => term.length >= 2)))];
        });
        if (!terms.length) throw new Error("no searchable keywords found");
        const sampledTerms = sample(terms, 14);
        for (const term of sampledTerms) {
          const result = await page.evaluate(term => {
            const normalize = text => text.toLocaleLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
            const chapters = [...document.querySelectorAll("[data-guide-chapter]")];
            const needle = normalize(term);
            const expected = chapters
              .filter(chapter => normalize(chapter.textContent + " " + (chapter.dataset.keywords ?? "")).includes(needle))
              .map(chapter => chapter.id);
            const input = document.querySelector("#guide-search");
            input.value = term;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            const visible = chapters.filter(chapter => !chapter.hidden).map(chapter => chapter.id);
            const links = [...document.querySelectorAll("#guide-search-results a")].map(link => link.getAttribute("href"));
            const stray = links.filter(href => {
              const target = document.getElementById(href.slice(1));
              return !expected.includes(target?.closest("[data-guide-chapter]")?.id);
            });
            const empty = !document.querySelector("#guide-no-results").hidden;
            return { expected, visible, links, stray, empty };
          }, term);
          if (!sameSet(result.expected, result.visible)) {
            throw new Error(`${lang} "${term}" visible ${JSON.stringify(result.visible)} != expected ${JSON.stringify(result.expected)}`);
          }
          if (result.stray.length) throw new Error(`${lang} "${term}" returned out-of-scope results ${JSON.stringify(result.stray)}`);
          if (result.empty !== (result.expected.length === 0)) {
            throw new Error(`${lang} "${term}" empty-result state disagrees with matches`);
          }
        }

        // Empty query restores every chapter and disables clear.
        const empty = await page.evaluate(() => {
          const chapters = [...document.querySelectorAll("[data-guide-chapter]")];
          const input = document.querySelector("#guide-search");
          input.value = "";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return {
            all: chapters.map(chapter => chapter.id),
            visible: chapters.filter(chapter => !chapter.hidden).map(chapter => chapter.id),
            resultsHidden: document.querySelector("#guide-search-results").hidden,
            noResultsHidden: document.querySelector("#guide-no-results").hidden,
            clearDisabled: document.querySelector("#guide-clear").disabled,
          };
        });
        if (!sameSet(empty.all, empty.visible) || !empty.resultsHidden || !empty.noResultsHidden || !empty.clearDisabled) {
          throw new Error(`${lang} empty query did not restore the full handbook`);
        }

        // A query with no matches reports it instead of leaving stale state.
        const noMatch = await page.evaluate(() => {
          const chapters = [...document.querySelectorAll("[data-guide-chapter]")];
          const input = document.querySelector("#guide-search");
          input.value = "zzz_no_such_operation_zzz";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          return {
            visible: chapters.filter(chapter => !chapter.hidden).length,
            resultsHidden: document.querySelector("#guide-search-results").hidden,
            noResultsHidden: document.querySelector("#guide-no-results").hidden,
            clearDisabled: document.querySelector("#guide-clear").disabled,
          };
        });
        if (noMatch.visible !== 0 || !noMatch.resultsHidden || noMatch.noResultsHidden || noMatch.clearDisabled) {
          throw new Error(`${lang} no-match query did not clear the handbook and show feedback`);
        }

        // Diacritics are ignored: "más" and "mas" select the same chapters.
        const accented = terms.filter(term => /[áéíóúüñ]/i.test(term));
        if (lang === "es" && !accented.length) throw new Error("no accented Spanish keyword found to exercise diacritics");
        for (const term of sample(accented, Math.min(2, accented.length))) {
          const stripped = term.normalize("NFD").replace(/\p{Diacritic}/gu, "");
          const withAccent = await page.evaluate(term => {
            const chapters = [...document.querySelectorAll("[data-guide-chapter]")];
            const input = document.querySelector("#guide-search");
            input.value = term;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            return chapters.filter(chapter => !chapter.hidden).map(chapter => chapter.id);
          }, term);
          const withoutAccent = await page.evaluate(term => {
            const chapters = [...document.querySelectorAll("[data-guide-chapter]")];
            const input = document.querySelector("#guide-search");
            input.value = term;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            return chapters.filter(chapter => !chapter.hidden).map(chapter => chapter.id);
          }, stripped);
          if (!withAccent.length || !sameSet(withAccent, withoutAccent)) {
            throw new Error(`${lang} "${term}" and "${stripped}" select different chapters`);
          }
        }

        if (pageErrors.length > errorStart) throw new Error(pageErrors.slice(errorStart).join("; "));
        pass(`search filter: ${lang} generated/empty/no-result/diacritic queries`);
      } catch (error) {
        fail(`search filter: ${lang}`, error.message);
      } finally { await page.close(); }
    }
  }

  // ── 571f92b: a delayed hashchange must not clear a search typed after
  //           opening a hidden chapter from the contents. ─────────────────
  async function searchRaceProperties() {
    for (const { lang, guide } of languages) {
      currentFamily = `search-race:${lang}`;
      const errorStart = pageErrors.length;
      const page = await newPage();
      try {
        await page.goto(`${site}/${guide}`, { waitUntil: "load" });
        const chapterIds = await page.evaluate(() =>
          [...document.querySelectorAll("[data-guide-chapter]")].map(chapter => chapter.id));
        const targets = sample(chapterIds, 4);
        for (const targetId of targets) {
          const candidates = await page.evaluate(targetId => {
            const normalize = text => text.toLocaleLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
            const chapters = [...document.querySelectorAll("[data-guide-chapter]")];
            const info = chapters.map(chapter => ({
              id: chapter.id,
              text: normalize(chapter.textContent + " " + (chapter.dataset.keywords ?? "")),
            }));
            const target = info.find(chapter => chapter.id === targetId);
            const seen = new Set();
            const out = [];
            for (const chapter of chapters) {
              if (chapter.id === targetId) continue;
              for (const term of (chapter.dataset.keywords ?? "").split(/\s+/)) {
                const needle = normalize(term);
                if (needle.length < 2 || seen.has(needle)) continue;
                seen.add(needle);
                if (target.text.includes(needle)) continue;
                if (!info.some(other => other.id !== targetId && other.text.includes(needle))) continue;
                out.push({ term, otherId: chapter.id });
              }
            }
            return out;
          }, targetId);
          if (candidates.length < 2) throw new Error(`not enough queries hiding ${targetId}`);
          const first = candidates[Math.floor(random() * candidates.length)];
          let second = candidates[Math.floor(random() * candidates.length)];
          if (second.term === first.term) second = candidates.find(candidate => candidate.term !== first.term);
          const a = first.term;
          const b = second.term;

          await page.goto(`${site}/${guide}?race=${encodeURIComponent(targetId + ":" + a + ":" + b)}`, { waitUntil: "load" });
          const result = await page.evaluate(async ({ targetId, a, b }) => {
            const input = document.querySelector("#guide-search");
            const target = document.getElementById(targetId);
            const link = [...document.querySelectorAll("#guide-contents nav a")]
              .find(candidate => candidate.getAttribute("href") === "#" + targetId);
            if (!input || !target || !link) throw new Error("search/contents fixtures missing");
            const events = [];
            const onHash = event => events.push(event.newURL);
            window.addEventListener("hashchange", onHash);
            input.value = a;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            const hiddenBefore = target.hidden;
            link.click();
            input.value = b;
            input.dispatchEvent(new Event("input", { bubbles: true }));
            const valueSet = input.value;
            await new Promise(resolve => {
              const start = performance.now();
              const tick = () => {
                if (events.length || performance.now() - start > 1500) resolve();
                else setTimeout(tick, 10);
              };
              tick();
            });
            window.removeEventListener("hashchange", onHash);
            return {
              hiddenBefore,
              valueSet,
              valueAfter: input.value,
              events,
              hash: location.hash,
              targetHidden: target.hidden,
              visible: [...document.querySelectorAll("[data-guide-chapter]")].filter(chapter => !chapter.hidden).map(chapter => chapter.id),
            };
          }, { targetId, a, b });

          if (!result.hiddenBefore) throw new Error(`${lang} query "${a}" did not hide ${targetId}`);
          if (!result.events.length) throw new Error(`${lang} no hashchange fired for ${targetId}`);
          if (result.hash !== "#" + targetId) throw new Error(`${lang} hash ${result.hash} != #${targetId}`);
          if (result.valueSet !== b) throw new Error(`${lang} query did not apply synchronously`);
          if (result.valueAfter !== b) {
            throw new Error(`${lang} delayed hashchange cleared "${b}" after opening ${targetId} (kept: "${result.valueAfter}")`);
          }
          if (!result.targetHidden) throw new Error(`${lang} "${b}" should keep ${targetId} hidden`);
          if (!result.visible.includes(second.otherId)) {
            throw new Error(`${lang} "${b}" did not reveal its matching chapter ${second.otherId}`);
          }
        }

        // Complementary guard: opening a hidden chapter from the contents
        // with no new search still clears the old query.
        const clearTarget = chapterIds[0];
        await page.goto(`${site}/${guide}`, { waitUntil: "load" });
        const cleared = await page.evaluate(async ({ targetId }) => {
          const normalize = text => text.toLocaleLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
          const target = document.getElementById(targetId);
          const hidden = [...document.querySelectorAll("[data-guide-chapter]")].find(chapter => chapter.id !== targetId);
          const term = (hidden.dataset.keywords ?? "").split(/\s+/).find(word =>
            normalize(word).length >= 2 && !normalize(target.textContent + " " + (target.dataset.keywords ?? "")).includes(normalize(word)));
          if (!term) throw new Error("no query hides the control target");
          const input = document.querySelector("#guide-search");
          input.value = term;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          const hiddenBefore = target.hidden;
          [...document.querySelectorAll("#guide-contents nav a")]
            .find(candidate => candidate.getAttribute("href") === "#" + targetId).click();
          await new Promise(resolve => {
            const start = performance.now();
            const tick = () => {
              if (location.hash === "#" + targetId || performance.now() - start > 1500) resolve();
              else setTimeout(tick, 10);
            };
            tick();
          });
          await new Promise(resolve => setTimeout(resolve, 50));
          return { hiddenBefore, value: input.value, targetHidden: target.hidden };
        }, { targetId: clearTarget });
        if (!cleared.hiddenBefore || cleared.value !== "" || cleared.targetHidden) {
          throw new Error(`${lang} contents navigation must clear the previous search`);
        }
        if (pageErrors.length > errorStart) throw new Error(pageErrors.slice(errorStart).join("; "));
        pass(`search race: ${lang} ${targets.length} generated sequences + contents clear`);
      } catch (error) {
        fail(`search race: ${lang}`, error.message);
      } finally { await page.close(); }
    }
  }

  // ── language switch and deep links keep the exact nested-path fragment ─
  async function languageNavigationProperties() {
    for (const { lang, guide, home } of languages) {
      currentFamily = `language-navigation:${lang}`;
      const errorStart = pageErrors.length;
      const page = await newPage();
      try {
        const other = languages.find(item => item.lang !== lang);
        await page.goto(`${site}/${guide}`, { waitUntil: "load" });
        const chapterIds = await page.evaluate(() =>
          [...document.querySelectorAll("[data-guide-chapter]")].map(chapter => chapter.id));
        const installIds = ["install-macos", "install-windows", "install-android", "install-ios"];
        const anchors = [...chapterIds, ...installIds];
        const sampledAnchors = sample(anchors, Math.min(9, anchors.length));
        const targetVisible = (page, id) => page.evaluate(id => {
          const target = document.getElementById(id);
          return Boolean(target) && target.closest("[data-guide-chapter]")?.hidden !== true;
        }, id);
        for (const anchor of sampledAnchors) {
          await page.goto(`${site}/${guide}#${anchor}`, { waitUntil: "load" });
          if (!(await targetVisible(page, anchor))) throw new Error(`${lang} deep link #${anchor} is not revealed`);
          await page.locator("[data-language-switch]").click();
          await page.waitForURL(url => url.href === `${site}/${other.guide}#${anchor}`);
          if (page.url() !== `${site}/${other.guide}#${anchor}`) throw new Error(`${lang} switch left the nested path: ${page.url()}`);
          if (!(await targetVisible(page, anchor))) throw new Error(`${lang} language switch lost #${anchor}`);
        }
        pass(`language navigation: ${lang} ${sampledAnchors.length} generated guide fragments`);

        await page.goto(`${site}/${home}`, { waitUntil: "load" });
        const homeIds = await page.evaluate(() => [...document.querySelectorAll("[id]")].map(element => element.id));
        const homeAnchors = sample(homeIds, Math.min(6, homeIds.length));
        for (const anchor of homeAnchors) {
          await page.goto(`${site}/${home}#${anchor}`, { waitUntil: "load" });
          if (!(await page.evaluate(id => Boolean(document.getElementById(id)), anchor))) {
            throw new Error(`${lang} home anchor #${anchor} missing`);
          }
          await page.locator("[data-language-switch]").click();
          await page.waitForURL(url => url.href === `${site}/${other.home}#${anchor}`);
          if (page.url() !== `${site}/${other.home}#${anchor}`) throw new Error(`${lang} home switch left the nested path: ${page.url()}`);
          if (!(await page.evaluate(id => Boolean(document.getElementById(id)), anchor))) {
            throw new Error(`${lang} home switch lost #${anchor}`);
          }
        }
        if (pageErrors.length > errorStart) throw new Error(pageErrors.slice(errorStart).join("; "));
        pass(`language navigation: ${lang} ${homeAnchors.length} generated home fragments`);
      } catch (error) {
        fail(`language navigation: ${lang}`, error.message);
      } finally { await page.close(); }
    }
  }

  console.log(`Browser property matrix: seed=${seed}`);
  await searchFilterProperties();
  await searchRaceProperties();
  await languageNavigationProperties();
  console.log(`\n${passed} browser properties passed, ${failures} failed`);
}

if (distReady) {
  try {
    await startServer();
    base = `http://127.0.0.1:${server.address().port}`;
    site = `${base}${prefix}`;
    browser = await chromium.launch();
    await run();
  } catch (error) {
    fail("browser property harness", error.message);
  } finally {
    try { if (browser) await browser.close(); }
    finally { await closeServer(); }
  }
}
process.exitCode = failures > 0 || !distReady ? 1 : 0;
