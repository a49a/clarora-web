const audioAndVideo = [...document.querySelectorAll("[data-demo]")];

function activateDemo(selected) {
  for (const tab of audioAndVideo) {
    const active = tab === selected;
    const panel = document.getElementById(tab.getAttribute("aria-controls"));
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    if (!active) panel.querySelector("video").pause();
    panel.hidden = !active;
  }
}

for (const tab of audioAndVideo) {
  tab.addEventListener("click", () => activateDemo(tab));
}

document.querySelector("#demo [role=tablist]").addEventListener("keydown", event => {
  const index = audioAndVideo.indexOf(document.activeElement);
  const count = audioAndVideo.length;
  const next = {
    ArrowLeft: (index + count - 1) % count,
    ArrowRight: (index + 1) % count,
    Home: 0,
    End: count - 1,
  }[event.key];
  if (index < 0 || next === undefined) return;
  event.preventDefault();
  audioAndVideo[next].click();
  audioAndVideo[next].focus();
});

const year = document.querySelector("#year");
year.textContent = new Date().getFullYear();

const headerMore = document.querySelector(".header-more");
if (headerMore) {
  const summary = headerMore.querySelector("summary");
  const closeHeaderMore = ({ focusSummary = false } = {}) => {
    if (!headerMore.open) return;
    headerMore.open = false;
    if (focusSummary) summary?.focus();
  };
  document.addEventListener("pointerdown", event => {
    if (!headerMore.contains(event.target)) closeHeaderMore();
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeHeaderMore({ focusSummary: true });
  });
  headerMore.addEventListener("click", event => {
    if (event.target.closest("a")) closeHeaderMore();
  });
  window.addEventListener("hashchange", () => closeHeaderMore());
  window.addEventListener("pageshow", () => closeHeaderMore());
}

const languageSwitch = document.querySelector("[data-language-switch]");
const alternatePage = languageSwitch?.getAttribute("href");

function syncSection() {
  const target = document.getElementById(location.hash.slice(1));
  if (alternatePage) languageSwitch.setAttribute("href", alternatePage + (target ? location.hash : ""));
  const section = target?.closest(".developer-guide details");
  if (section) section.open = true;
}
window.addEventListener("hashchange", syncSection);
window.addEventListener("pageshow", syncSection);
syncSection();

const spanish = document.documentElement.lang === "es";
const copyStatus = document.querySelector("#copy-status");
for (const button of document.querySelectorAll("[data-copy-code]")) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    const code = document.getElementById(button.dataset.copyCode);
    try {
      await navigator.clipboard.writeText(code.textContent);
      copyStatus.textContent = spanish ? "Comandos copiados" : "构建命令已复制";
      button.textContent = spanish ? "Copiado ✓" : "已复制 ✓";
    } catch {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(code);
      selection.removeAllRanges();
      selection.addRange(range);
      copyStatus.textContent = spanish ? "Comandos seleccionados para copiar" : "自动复制不可用，已选中命令，请手动复制";
      button.textContent = spanish ? "Copiar manualmente" : "请手动复制";
    }
  });
}
