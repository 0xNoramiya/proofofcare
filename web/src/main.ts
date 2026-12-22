import { landing } from "./landing.ts";
import { translate, type Lang } from "./shared.ts";

const site = document.querySelector<HTMLElement>("#site")!;
const workspace = document.querySelector<HTMLElement>("#workspace")!;
let lang: Lang = "en";
try {
  if (localStorage.getItem("poc-language") === "id") lang = "id";
} catch {
  /* Private browsing */
}

function menu(open: boolean) {
  site.querySelector(".menu-toggle")?.setAttribute("aria-expanded", String(open));
  site.querySelector("#menu")?.classList.toggle("open", open);
}

document.addEventListener("click", (e) => {
  if (!(e.target instanceof Element)) return;
  const toggle = e.target.closest(".menu-toggle");
  if (e.target.closest(".language")) return;
  const opening = toggle?.getAttribute("aria-expanded") === "false";
  menu(opening);
  if (opening && e.detail === 0) site.querySelector<HTMLElement>("#menu a")?.focus();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && site.querySelector("nav.open")) {
    menu(false);
    site.querySelector<HTMLButtonElement>(".menu-toggle")?.focus();
  }
});
/**
 * Whether the server has a newer version of the site than this tab. A deploy
 * removes the files an older tab still asks for. A new home page no longer
 * names this script, so a reloaded tab never reloads again.
 */
async function outdated(): Promise<boolean> {
  try {
    const home = await fetch("/", { cache: "no-store" });
    return home.ok && !(await home.text()).includes(new URL(import.meta.url).pathname);
  } catch {
    return false;
  }
}

let controller = new AbortController();
async function route(languageChanged = false) {
  const hash = location.hash;
  const page = hash.slice(2);
  const wasApp = document.documentElement.classList.contains("in-app");
  const isApp = hash.startsWith("#/");
  const t = translate(lang);
  document.documentElement.lang = lang;
  document.documentElement.classList.toggle("in-app", isApp);
  controller.abort();
  controller = new AbortController();
  const { signal } = controller;
  if (!isApp) {
    document.title = t(
      "Proof of Care | A visit made. A worker paid.",
      "Proof of Care | Kader datang. Kader dibayar.",
    );
    workspace.replaceChildren();
    if (site.dataset.rendered !== lang) {
      if (lang !== "en" || site.dataset.rendered) site.innerHTML = landing(lang);
      site.dataset.rendered = lang;
    }
    if (wasApp || languageChanged) {
      (document.getElementById(hash.slice(1)) ?? site).scrollIntoView({ behavior: "instant" });
      if (wasApp) site.querySelector<HTMLElement>("main")?.focus({ preventScroll: true });
    }
    return;
  }
  window.scrollTo({ top: 0, behavior: "instant" });
  try {
    if (page === "demo") {
      const { renderDemo } = await import("./demo.ts");
      if (!signal.aborted) renderDemo(workspace, lang, signal);
    } else {
      const { renderConsole } = await import("./console/index.ts");
      if (!signal.aborted) await renderConsole(workspace, lang, page, signal);
    }
  } catch {
    const reload = await outdated();
    if (signal.aborted) return;
    if (reload) return location.reload();
    // A connection can drop before a route's assets have arrived.
    workspace.innerHTML = `<main class="wrap section">
      <h1 role="alert">${t("Couldn’t load the app", "Aplikasi gagal dimuat")}</h1>
      <p>${t("Check your connection, then reload this page.", "Periksa koneksi lalu muat ulang halaman.")}</p>
      <a class="text-link" href="#top">${t("Back to home", "Kembali ke beranda")}</a></main>`;
  }
}
document.addEventListener("change", (e) => {
  if (e.target instanceof HTMLSelectElement && e.target.matches("[data-lang]")) {
    lang = e.target.value === "id" ? "id" : "en";
    try {
      localStorage.setItem("poc-language", lang);
    } catch {
      /* The setting lasts for this page. */
    }
    void route(true).then(() =>
      document
        .querySelector<HTMLSelectElement>(".in-app #workspace [data-lang], html:not(.in-app) #site [data-lang]")
        ?.focus({ preventScroll: true }),
    );
  }
});
window.addEventListener("hashchange", () => void route());
void route();
