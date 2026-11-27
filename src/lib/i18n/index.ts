/**
 * A small, dependency-free i18n layer: flat message keys, one JSON file per
 * language, `{name}` interpolation and plural forms chosen by Intl.PluralRules.
 *
 * The site is a static export and its URLs are language-neutral for now: the
 * chosen language lives in the browser (cookie + localStorage), so adding a
 * language never changes a route or a link. English is the default: the
 * pre-rendered HTML (search engines, share previews, first paint) is in
 * English, and a key missing from a language falls back to English.
 */
import en from "./messages/en.json";

export const LOCALES = ["fr", "en", "es", "de", "pt"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

/** Names shown in the language menu, each in its own language. */
export const LOCALE_LABELS: Record<Locale, string> = {
  fr: "Français",
  en: "English",
  es: "Español",
  de: "Deutsch",
  pt: "Português",
};

type Dict = Record<string, string>;
/**
 * English ships with the page (the reference, and every fallback); each other
 * language is fetched only when someone reads it, so a visitor downloads one
 * language, not five.
 */
const DICTS: Partial<Record<Locale, Dict>> = { en };
const LOADERS: Record<Exclude<Locale, "en">, () => Promise<{ default: Dict }>> = {
  fr: () => import("./messages/fr.json"),
  es: () => import("./messages/es.json"),
  de: () => import("./messages/de.json"),
  pt: () => import("./messages/pt.json"),
};

/** Makes sure a language is loaded (resolves at once for English or one already here). */
export async function loadLocale(locale: Locale): Promise<void> {
  if (DICTS[locale]) return;
  DICTS[locale] = (await LOADERS[locale as Exclude<Locale, "en">]()).default;
}
/** Every language at once (tests, checks). */
export const loadAllLocales = () => Promise.all(LOCALES.map(loadLocale));

export const isLocale = (value: unknown): value is Locale => typeof value === "string" && (LOCALES as readonly string[]).includes(value);

/** The raw message of a key, English as the last resort (and the key itself). */
export function rawMessage(locale: Locale, key: string): string {
  return DICTS[locale]?.[key] ?? DICTS[DEFAULT_LOCALE]![key] ?? key;
}

/** Replaces `{name}` by its value; an unknown variable is left untouched. */
export function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

export function translate(locale: Locale, key: string, vars?: Record<string, string | number>): string {
  return interpolate(rawMessage(locale, key), vars);
}

/** The language the page shows now (kept by I18nProvider), for code outside React. */
let active: Locale = DEFAULT_LOCALE;
export const setActiveLocale = (locale: Locale) => {
  active = locale;
};
/** A message in the page's current language, for toasts and errors raised outside a component. */
export const tr = (key: string, vars?: Record<string, string | number>) => translate(active, key, vars);
/** The language shown now, for dates and numbers (Intl) outside React. */
export const activeLocale = (): Locale => active;

/**
 * A counted message: keys are `key_one`, `key_other` (and any other category
 * a language needs); a missing category falls back to `_other`, then to the
 * key itself.
 */
export function translatePlural(locale: Locale, key: string, count: number, vars?: Record<string, string | number>): string {
  const category = new Intl.PluralRules(locale).select(count);
  const template = rawMessage(locale, `${key}_${category}`);
  const message = template === `${key}_${category}` ? rawMessage(locale, `${key}_other`) : template;
  return interpolate(message, { count, ...vars });
}

/** Every key of the reference language (used to check the others are complete). */
export const referenceKeys = (): string[] => Object.keys(DICTS[DEFAULT_LOCALE]!).sort();

/** The keys a language is missing, compared with English. */
export function missingKeys(locale: Locale): string[] {
  const own = new Set(Object.keys(DICTS[locale] ?? {}));
  return referenceKeys().filter((k) => !own.has(k));
}

/** Test hook: every dictionary, to check keys and values. */
export const allDictionaries = (): Record<Locale, Dict> => DICTS as Record<Locale, Dict>;
