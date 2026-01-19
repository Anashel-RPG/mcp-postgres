/**
 * React hook for i18n
 *
 * Provides reactive language switching and translation function
 */

import { useState, useEffect, useCallback } from 'react';
import {
  t,
  getLanguage,
  setLanguage,
  detectLanguage,
  getCTAContent,
  SUPPORTED_LANGUAGES,
  LANGUAGE_NAMES,
  type SupportedLanguage,
  type AccessPolicyCode,
  type CTAContent,
} from '../i18n';

export interface UseI18nReturn {
  /** Current language */
  language: SupportedLanguage;
  /** Change the current language */
  changeLanguage: (lang: SupportedLanguage) => void;
  /** Translate a key */
  t: (key: string, vars?: Record<string, string | number>) => string;
  /** Get CTA content for an access policy code */
  getCTA: (code: AccessPolicyCode) => CTAContent;
  /** Available languages */
  languages: typeof SUPPORTED_LANGUAGES;
  /** Language names for UI */
  languageNames: typeof LANGUAGE_NAMES;
}

/**
 * Hook for accessing i18n functionality in React components
 *
 * @example
 * const { t, language, changeLanguage } = useI18n();
 *
 * return (
 *   <div>
 *     <h1>{t('app.title')}</h1>
 *     <select value={language} onChange={e => changeLanguage(e.target.value)}>
 *       {languages.map(lang => (
 *         <option key={lang} value={lang}>{languageNames[lang]}</option>
 *       ))}
 *     </select>
 *   </div>
 * );
 */
export function useI18n(): UseI18nReturn {
  const [language, setCurrentLanguage] = useState<SupportedLanguage>(() => detectLanguage());

  // Listen for storage changes (for cross-tab sync)
  useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'ui_language' && e.newValue) {
        const newLang = e.newValue as SupportedLanguage;
        if (SUPPORTED_LANGUAGES.includes(newLang)) {
          setCurrentLanguage(newLang);
        }
      }
    };

    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  // Listen for in-tab language changes (CustomEvent dispatched by changeLanguage()).
  // Without this, each component gets its own hook state and only the component that
  // triggered changeLanguage() re-renders; the rest of the UI appears to require a reload.
  useEffect(() => {
    const handler = (e: Event) => {
      const ce = e as CustomEvent<any>;
      const next = ce?.detail?.language as SupportedLanguage | undefined;
      if (next && SUPPORTED_LANGUAGES.includes(next)) {
        setCurrentLanguage(next);
        return;
      }
      // Fallback: re-detect from storage/browser.
      setCurrentLanguage(detectLanguage());
    };
    window.addEventListener('languagechange', handler as any);
    return () => window.removeEventListener('languagechange', handler as any);
  }, []);

  const changeLanguage = useCallback((lang: SupportedLanguage) => {
    setLanguage(lang);
    setCurrentLanguage(lang);

    // Dispatch a custom event for components that need to react
    window.dispatchEvent(new CustomEvent('languagechange', { detail: { language: lang } }));
  }, []);

  const translate = useCallback(
    (key: string, vars?: Record<string, string | number>) => t(key, vars, language),
    [language]
  );

  const getCTA = useCallback(
    (code: AccessPolicyCode) => getCTAContent(code, language),
    [language]
  );

  return {
    language,
    changeLanguage,
    t: translate,
    getCTA,
    languages: SUPPORTED_LANGUAGES,
    languageNames: LANGUAGE_NAMES,
  };
}

export default useI18n;
