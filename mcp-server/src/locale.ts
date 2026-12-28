import { setProfileLanguage } from "./profile.js";
import type { Lang, PersistedState } from "./schemas.js";

/** Language of the text the server writes for people (errors, results); follows WorkbenchStore.lang. */
let serverLang: Lang = "ko";

export function getServerLang(): Lang {
  return serverLang;
}

export function setServerLang(lang: Lang): void {
  serverLang = lang;
  setProfileLanguage(lang);
}

export const t = (ko: string, en: string): string => (serverLang === "ko" ? ko : en);

/** "ko" for a Korean BCP 47 / POSIX locale ("ko-KR", "ko_KR.UTF-8"), else "en". */
export function langOf(locale: string | null | undefined): Lang {
  return (locale ?? "").toLowerCase().startsWith("ko") ? "ko" : "en";
}

/** The server process's locale, for when no UI has reported one yet (agents calling tools directly). */
export function envLocale(): string {
  for (const v of ["LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"]) {
    if (process.env[v]) return process.env[v] as string;
  }
  return Intl.DateTimeFormat().resolvedOptions().locale;
}

/** The language analysis text is written in: the setting, else the UI's locale, else the server's. */
export function effectiveLang(state: Pick<PersistedState, "language" | "uiLocale">): Lang {
  if (state.language !== "auto") return state.language;
  return langOf(state.uiLocale ?? envLocale());
}

const MONTH_LABEL_RE = /^(\d{4})-(\d{2})$/;
export function monthLabel(month: unknown): string {
  const m = typeof month === "string" ? MONTH_LABEL_RE.exec(month) : null;
  if (!m) return String(month ?? "");
  const en = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1];
  return t(`${Number(m[2])}월`, en);
}
