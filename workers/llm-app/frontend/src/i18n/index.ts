/**
 * Ultra-light i18n system
 *
 * Design principles:
 * - No heavy framework, just a simple lookup function
 * - English is the fallback for any missing key
 * - Support for basic interpolation: {{name}}, {{count}}
 * - Language stored in localStorage as 'ui_language'
 */

import en from './en.json';
import fr from './fr.json';
import de from './de.json';
import es from './es.json';
import it from './it.json';

// Supported languages
export type SupportedLanguage = 'en' | 'fr' | 'de' | 'es' | 'it';

export const SUPPORTED_LANGUAGES: SupportedLanguage[] = ['en', 'fr', 'de', 'es', 'it'];

export const LANGUAGE_NAMES: Record<SupportedLanguage, string> = {
  en: 'English',
  fr: 'Français',
  de: 'Deutsch',
  es: 'Español',
  it: 'Italiano',
};

// Language dictionaries
const dictionaries: Record<SupportedLanguage, Record<string, any>> = {
  en,
  fr,
  de,
  es,
  it,
};

// Storage key
const STORAGE_KEY = 'ui_language';

/**
 * Get the nested value from an object by dot-separated key
 */
function getNestedValue(obj: Record<string, any>, path: string): string | undefined {
  const keys = path.split('.');
  let current: any = obj;

  for (const key of keys) {
    if (current === undefined || current === null) return undefined;
    current = current[key];
  }

  return typeof current === 'string' ? current : undefined;
}

/**
 * Interpolate variables in a string
 * Replaces {{name}} with the value from vars.name
 */
function interpolate(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text;

  return text.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    const value = vars[key];
    return value !== undefined ? String(value) : `{{${key}}}`;
  });
}

/**
 * Detect the user's preferred language
 * Priority: localStorage > navigator.language > 'en'
 */
export function detectLanguage(): SupportedLanguage {
  // 1. Check localStorage
  if (typeof window !== 'undefined' && window.localStorage) {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && SUPPORTED_LANGUAGES.includes(stored as SupportedLanguage)) {
      return stored as SupportedLanguage;
    }
  }

  // 2. Check browser language
  if (typeof navigator !== 'undefined' && navigator.language) {
    const browserLang = navigator.language.split('-')[0].toLowerCase();
    if (SUPPORTED_LANGUAGES.includes(browserLang as SupportedLanguage)) {
      return browserLang as SupportedLanguage;
    }
  }

  // 3. Default to English
  return 'en';
}

/**
 * Set the current language (persists to localStorage)
 */
export function setLanguage(lang: SupportedLanguage): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    localStorage.setItem(STORAGE_KEY, lang);
  }
}

/**
 * Get the current language
 */
export function getLanguage(): SupportedLanguage {
  return detectLanguage();
}

/**
 * Translate a key to the current language
 *
 * @param key - Dot-separated key (e.g., 'cta.lockdown_title')
 * @param vars - Optional interpolation variables
 * @param lang - Optional language override (defaults to current language)
 * @returns The translated string, or the key if not found
 *
 * @example
 * t('app.title') // "DataChat"
 * t('chat.exchanges_remaining', { count: 5 }) // "5 questions remaining"
 */
export function t(
  key: string,
  vars?: Record<string, string | number>,
  lang?: SupportedLanguage
): string {
  const currentLang = lang || getLanguage();

  // Try current language
  let value = getNestedValue(dictionaries[currentLang], key);

  // Fallback to English if not found
  if (value === undefined && currentLang !== 'en') {
    value = getNestedValue(dictionaries.en, key);
  }

  // Return key if still not found
  if (value === undefined) {
    console.warn(`i18n: Missing translation for key "${key}"`);
    return key;
  }

  return interpolate(value, vars);
}

/**
 * Map access policy codes to localization keys
 */
export type AccessPolicyCode =
  | 'ACCESS_GRANTED'
  | 'SETUP_REQUIRED'
  | 'AUTH_REQUIRED'
  | 'LOCKDOWN_ACTIVE'
  | 'DAILY_BUDGET_EXHAUSTED'
  | 'PER_USER_BUDGET_EXHAUSTED';

export interface CTAContent {
  title: string;
  message: string;
  primaryAction: string;
  secondaryAction?: string;
}

/**
 * Get CTA content for an access policy code
 */
export function getCTAContent(code: AccessPolicyCode, lang?: SupportedLanguage): CTAContent {
  const keyMap: Record<AccessPolicyCode, { title: string; message: string; primary: string; secondary?: string }> = {
    ACCESS_GRANTED: {
      title: 'app.title',
      message: 'app.tagline',
      primary: 'chat.send',
    },
    SETUP_REQUIRED: {
      title: 'cta.setup_required_title',
      message: 'cta.setup_required_message',
      primary: 'cta.setup_required_action',
    },
    AUTH_REQUIRED: {
      title: 'cta.auth_required_title',
      message: 'cta.auth_required_message',
      primary: 'cta.auth_required_action',
    },
    LOCKDOWN_ACTIVE: {
      title: 'cta.lockdown_title',
      message: 'cta.lockdown_message',
      primary: 'cta.lockdown_action',
      secondary: 'cta.generic_github',
    },
    DAILY_BUDGET_EXHAUSTED: {
      title: 'cta.daily_exhausted_title',
      message: 'cta.daily_exhausted_message',
      primary: 'cta.daily_exhausted_action',
      secondary: 'cta.daily_exhausted_retry',
    },
    PER_USER_BUDGET_EXHAUSTED: {
      title: 'cta.per_user_exhausted_title',
      message: 'cta.per_user_exhausted_message',
      primary: 'cta.per_user_exhausted_action',
      secondary: 'cta.per_user_exhausted_alt_action',
    },
  };

  const keys = keyMap[code] || keyMap.AUTH_REQUIRED;

  return {
    title: t(keys.title, undefined, lang),
    message: t(keys.message, undefined, lang),
    primaryAction: t(keys.primary, undefined, lang),
    secondaryAction: keys.secondary ? t(keys.secondary, undefined, lang) : undefined,
  };
}

// Default export for convenience
export default t;
