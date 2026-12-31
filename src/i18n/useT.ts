import { useAppStore } from "../store/useAppStore";
import { TRANSLATIONS, type TranslationKey } from "./translations";

export function useT() {
  const language = useAppStore((s) => s.appSettings.language);
  const dict = TRANSLATIONS[language] ?? TRANSLATIONS.tr;
  return (key: TranslationKey): string => dict[key] ?? TRANSLATIONS.tr[key];
}
