import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { zhCN } from "./zh-CN";
import { en } from "./en";

const resources = {
  "zh-CN": zhCN,
  en,
};

export type LanguagePreference = "system" | "zh-CN" | "en";

export function resolveSystemLanguage(): "zh-CN" | "en" {
  if (typeof navigator !== "undefined") {
    const lang = (navigator.language || "").toLowerCase();
    if (lang.startsWith("zh")) return "zh-CN";
  }
  return "en";
}

export function resolveEffectiveLanguage(
  pref: LanguagePreference | undefined,
): "zh-CN" | "en" {
  if (pref === "zh-CN" || pref === "en") return pref;
  return resolveSystemLanguage();
}

i18n.use(initReactI18next).init({
  resources,
  lng: resolveSystemLanguage(),
  fallbackLng: "en",
  interpolation: {
    escapeValue: false,
  },
});

export default i18n;
