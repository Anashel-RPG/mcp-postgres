/**
 * Language Selector Component
 *
 * A compact language button (EN/FR/...) that opens a menu with flags + full language names.
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../hooks/useI18n';

interface LanguageSelectorProps {
  className?: string;
  buttonClassName?: string;
  menuClassName?: string;
}

function FlagIcon({
  lang,
  className = '',
}: {
  lang: string;
  className?: string;
}) {
  const common = {
    className,
    viewBox: '0 0 24 16',
    xmlns: 'http://www.w3.org/2000/svg',
    'aria-hidden': true as const,
    focusable: false as const,
  };

  // Simple inline SVGs so flags render even when emoji flags don't.
  switch (lang) {
    case 'en': // US
      return (
        <svg {...common}>
          <rect width="24" height="16" fill="#fff" />
          {Array.from({ length: 7 }).map((_, i) => (
            <rect key={i} x="0" y={i * 2} width="24" height="1" fill="#b91c1c" />
          ))}
          <rect x="0" y="0" width="10" height="8" fill="#1d4ed8" />
          {Array.from({ length: 12 }).map((_, i) => (
            <circle
              key={i}
              cx={1.5 + (i % 6) * 1.5}
              cy={1.3 + Math.floor(i / 6) * 2.1}
              r="0.35"
              fill="#fff"
              opacity="0.95"
            />
          ))}
        </svg>
      );
    case 'fr':
      return (
        <svg {...common}>
          <rect width="8" height="16" x="0" fill="#1d4ed8" />
          <rect width="8" height="16" x="8" fill="#fff" />
          <rect width="8" height="16" x="16" fill="#b91c1c" />
        </svg>
      );
    case 'de':
      return (
        <svg {...common}>
          <rect width="24" height="5.3333" y="0" fill="#111827" />
          <rect width="24" height="5.3333" y="5.3333" fill="#b91c1c" />
          <rect width="24" height="5.3333" y="10.6666" fill="#f59e0b" />
        </svg>
      );
    case 'es':
      return (
        <svg {...common}>
          <rect width="24" height="16" fill="#b91c1c" />
          <rect width="24" height="8" y="4" fill="#f59e0b" />
          <rect x="5" y="6" width="2" height="4" rx="0.5" fill="#b91c1c" opacity="0.8" />
        </svg>
      );
    case 'it':
      return (
        <svg {...common}>
          <rect width="8" height="16" x="0" fill="#16a34a" />
          <rect width="8" height="16" x="8" fill="#fff" />
          <rect width="8" height="16" x="16" fill="#b91c1c" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <rect width="24" height="16" fill="#e2e8f0" />
          <path d="M2 14V2l20 4v8l-20-4Z" fill="#94a3b8" />
        </svg>
      );
  }
}

export function LanguageSelector({
  className = '',
  buttonClassName = '',
  menuClassName = '',
}: LanguageSelectorProps) {
  const { language, changeLanguage, languages, languageNames, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [hoveredLang, setHoveredLang] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; right: number; width: number } | null>(null);

  const items = useMemo(() => {
    return languages.map((lang) => ({
      lang,
      code: String(lang).toUpperCase(),
      name: languageNames[lang],
    }));
  }, [languages, languageNames]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      // IMPORTANT: menu is rendered via portal, so it is NOT a descendant of rootRef.
      // Treat clicks in either the anchor area OR the menu as "inside".
      const insideAnchor = Boolean(rootRef.current?.contains(target));
      const insideMenu = Boolean(menuRef.current?.contains(target));
      if (!insideAnchor && !insideMenu) {
        setOpen(false);
        setHoveredLang(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setHoveredLang(null);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown, { passive: true });
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown as any);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const compute = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      setMenuPos({
        top: rect.bottom + 8,
        right: Math.max(8, window.innerWidth - rect.right),
        width: Math.max(210, rect.width),
      });
    };
    compute();
    window.addEventListener('resize', compute);
    window.addEventListener('scroll', compute, { passive: true });
    return () => {
      window.removeEventListener('resize', compute);
      window.removeEventListener('scroll', compute as any);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`language-selector relative ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => {
          const next = !v;
          if (!next) setHoveredLang(null);
          return next;
        })}
        className={`language-button inline-flex items-center justify-center gap-2 ${buttonClassName}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('language.select')}
        title={t('language.select')}
      >
        <FlagIcon lang={language} className="w-5 h-4 rounded-sm overflow-hidden" />
        <span className="tracking-widest font-bold text-xs">{String(language).toUpperCase()}</span>
        <span className="opacity-40" aria-hidden="true">
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
        </span>
      </button>

      {open && menuPos ? createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={t('language.select')}
          className={`language-menu fixed rounded-xl border shadow-2xl overflow-hidden py-1 ${menuClassName}`}
          style={{
            zIndex: 100000,
            top: menuPos.top,
            right: menuPos.right,
            minWidth: menuPos.width,
          }}
        >
          {items.map((it) => {
            const active = it.lang === language;
            const hovered = hoveredLang === it.lang;
            return (
              <button
                key={it.lang}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                data-active={active ? 'true' : 'false'}
                data-hovered={hovered ? 'true' : 'false'}
                onClick={() => {
                  changeLanguage(it.lang);
                  setOpen(false);
                  setHoveredLang(null);
                }}
                className={[
                  'language-menu-item w-full flex items-center gap-3 px-4 py-2.5 text-sm transition-colors duration-150',
                  active ? 'font-bold' : 'font-medium',
                ].join(' ')}
                onMouseEnter={() => setHoveredLang(it.lang)}
                onMouseLeave={() => setHoveredLang((cur) => (cur === it.lang ? null : cur))}
                title={`${it.name} (${it.code})`}
                style={{
                  border: 'none',
                  cursor: 'pointer',
                }}
              >
                <FlagIcon lang={it.lang} className="w-5 h-4 rounded-sm overflow-hidden shrink-0" />
                <span className="flex-1 text-left whitespace-nowrap">{it.name}</span>
              </button>
            );
          })}
        </div>,
        document.body
      ) : null}
    </div>
  );
}

export default LanguageSelector;
