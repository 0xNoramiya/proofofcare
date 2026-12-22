import { icon } from "./icons.ts";
export type Lang = "en" | "id";
export type Translator = (en: string, id: string) => string;
export const translate =
  (lang: Lang): Translator =>
  (en, id) =>
    lang === "id" ? id : en;
export const repository = "https://github.com/0xnoramiya/proofofcare";
export const brand = `<a class="brand" href="#top" aria-label="Proof of Care"><img alt="" width="40" height="40" src="/mark.svg" />Proof of Care</a>`;

export function language(lang: Lang) {
  const t = translate(lang);
  return `<label class="language">${icon("globe", 18)}${lang.toUpperCase()}${icon("expand", 14)}
    <select aria-label="${t("Language", "Bahasa")}" data-lang>
      <option value="en" lang="en" ${lang === "en" ? "selected" : ""}>English</option>
      <option value="id" lang="id" ${lang === "id" ? "selected" : ""}>Bahasa Indonesia</option>
    </select></label>`;
}

export function careCard(t: Translator) {
  return `<span class="care-card">
     <span><img src="/mark.svg" width="32" height="32" alt=""/>Proof of Care${icon("waves", 28)}</span>
     <span>${t("Patient card", "Kartu pasien")} <b>PC &nbsp; 024</b></span>
    </span>`;
}

export const short = (s: string, count = 7) =>
  s.length <= count * 2 + 1 ? s : s.slice(0, count) + "…" + s.slice(-count);
