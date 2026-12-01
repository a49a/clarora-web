// The handbook and its links also work without JavaScript.
const spanish = document.documentElement.lang === "es";
const chapters = [...document.querySelectorAll("[data-guide-chapter]")];
const search = document.querySelector("#guide-search");
const clear = document.querySelector("#guide-clear");
const status = document.querySelector("#guide-search-status");
const results = document.querySelector("#guide-search-results");
const empty = document.querySelector("#guide-no-results");
const contents = document.querySelector("#guide-contents");
const links = [...contents.querySelectorAll("nav a")];
const languageSwitch = document.querySelector("[data-language-switch]");
const alternatePage = languageSwitch.getAttribute("href");
const mobile = window.matchMedia("(max-width: 860px)");

function normalize(text) {
  return text.toLocaleLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

const searchable = chapters.map(chapter => {
  const heading = chapter.querySelector("h2").textContent;
  const topics = [...chapter.querySelectorAll("[data-guide-result]")].map(topic => {
    const title = topic.querySelector("h3, summary");
    return { target: title.id, label: title.textContent, heading, text: normalize(topic.textContent + " " + (topic.dataset.keywords ?? "")) };
  });
  return { chapter, heading, topics, text: normalize(chapter.textContent + " " + (chapter.dataset.keywords ?? "")) };
});

document.querySelector(".guide-search-tools").hidden = false;
contents.open = !mobile.matches;
mobile.addEventListener("change", () => { contents.open = !mobile.matches; });

function showResults(matches) {
  results.replaceChildren(...matches.map(match => {
    const row = document.createElement("li");
    const link = document.createElement("a");
    link.href = "#" + match.target;
    link.textContent = match.label;
    row.append(link);
    if (match.heading) {
      const chapter = document.createElement("span");
      chapter.textContent = match.heading;
      row.append(chapter);
    }
    return row;
  }));
  results.hidden = matches.length === 0;
}

function filter() {
  const terms = normalize(search.value).trim().split(/\s+/).filter(Boolean);
  const matches = [];
  const fallback = [];
  for (const { chapter, heading, topics, text } of searchable) {
    const matchingTopics = topics.filter(topic => terms.every(term => topic.text.includes(term)));
    chapter.hidden = !matchingTopics.length && !terms.every(term => text.includes(term));
    if (!terms.length || chapter.hidden) continue;
    // Headings take priority over incidental mentions in other answers.
    matches.push(...matchingTopics);
    if (!matchingTopics.length) fallback.push({ target: chapter.id, label: heading });
  }
  const ordered = matches.sort((a, b) => {
    const inTitle = item => terms.every(term => normalize(item.label).includes(term));
    return Number(inTitle(b)) - Number(inTitle(a));
  }).concat(fallback);
  showResults(ordered);
  const active = terms.length > 0;
  const count = ordered.length;
  clear.disabled = !active;
  empty.hidden = !active || count !== 0;
  status.textContent = active
    ? (spanish ? `${count} ${count === 1 ? "resultado" : "resultados"}` : `找到 ${count} 项结果`)
    : (spanish ? `${chapters.length} temas en total` : `共 ${chapters.length} 个主题`);
}

function resetSearch() {
  search.value = "";
  filter();
}

search.addEventListener("input", filter);
clear.addEventListener("click", () => { resetSearch(); search.focus(); });
search.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  resetSearch();
  event.preventDefault();
});

function revealTarget(target) {
  if (target.closest("[data-guide-chapter]")?.hidden) resetSearch();
  for (let details = target.closest("details"); details; details = details.parentElement.closest("details")) {
    details.open = true;
  }
}

let clickedHash;
function syncHash(event) {
  const target = document.getElementById(location.hash.slice(1));
  const alreadyHandled = event?.type === "hashchange" && event.newURL === clickedHash;
  clickedHash = undefined;
  if (target && !alreadyHandled) {
    const hiddenChapter = target.closest("[data-guide-chapter]")?.hidden;
    const closedDetails = target.closest("details:not([open])");
    revealTarget(target);
    if (hiddenChapter || closedDetails) requestAnimationFrame(() => target.scrollIntoView());
  }
  languageSwitch.setAttribute("href", alternatePage + (target ? location.hash : ""));
}
window.addEventListener("hashchange", syncHash);
window.addEventListener("pageshow", syncHash);

document.addEventListener("click", event => {
  if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = event.target.closest('a[href^="#"]');
  if (!link) return;
  const target = document.getElementById(link.hash.slice(1));
  if (!target) return;
  if (link.hash !== location.hash) clickedHash = link.href;
  const fromResults = results.contains(link);
  if (fromResults) resetSearch();
  revealTarget(target);
  if (mobile.matches && contents.contains(link)) contents.open = false;
  if (fromResults) {
    if (!target.matches("summary")) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
});

if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(entries => {
    const entry = entries.filter(item => item.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (!entry) return;
    for (const link of links) {
      if (link.hash === `#${entry.target.id}`) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
  }, { rootMargin: "-5% 0px -65% 0px" });
  chapters.forEach(chapter => observer.observe(chapter));
}

const feedback = document.querySelector("#guide-copy-status");
for (const button of document.querySelectorAll("[data-copy-code]")) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    const code = document.getElementById(button.dataset.copyCode);
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.textContent = spanish ? "Copiado ✓" : "已复制 ✓";
      feedback.textContent = spanish ? "Ejemplo copiado" : "示例已复制";
    } catch {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(code);
      selection.removeAllRanges();
      selection.addRange(range);
      button.textContent = spanish ? "Copiar manualmente" : "请手动复制";
      feedback.textContent = spanish ? "Ejemplo seleccionado. Cópialo manualmente." : "自动复制不可用，已选中示例，请手动复制";
    }
  });
}
filter();
syncHash();
