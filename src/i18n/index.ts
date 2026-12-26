import { useMemo } from "react";
import type { AppLanguage } from "../types/ipc";
import type { I18nStrings, LanguageOption } from "./types";
import { zhTW } from "./zhTW";
import { zhCN } from "./zhCN";
import { en } from "./en";
import { ja } from "./ja";

export type { I18nStrings, LanguageOption };

export const LANGUAGE_OPTIONS: LanguageOption[] = [
  { id: "zh-TW", label: "繁體中文" },
  { id: "zh-CN", label: "简体中文" },
  { id: "en", label: "English" },
  { id: "ja", label: "日本語" },
];

const LOCALES: Record<AppLanguage, I18nStrings> = {
  "zh-TW": zhTW,
  "zh-CN": zhCN,
  en,
  ja,
};

export function getStrings(lang?: AppLanguage): I18nStrings {
  if (lang && lang in LOCALES) {
    return LOCALES[lang];
  }
  return zhTW;
}

export function useI18n(lang?: AppLanguage): I18nStrings {
  return useMemo(() => getStrings(lang), [lang]);
}
