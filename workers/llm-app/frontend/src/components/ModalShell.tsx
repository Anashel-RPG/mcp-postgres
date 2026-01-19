import type { ReactNode } from 'react';
import { useI18n } from '../hooks/useI18n';

export function ModalPanel({
  isDarkMode = false,
  maxWidthClass = 'max-w-6xl',
  label,
  title,
  subtitle,
  headerRight,
  onClose,
  onBack,
  backLabel,
  children,
  bodyClassName = '',
  panelClassName = '',
  animate = true,
  allowOverflow = false,
  hideCloseButton = false,
  hideBackButton = false,
  hideHeader = false,
  overlayTopLeft,
  overlayTopRight,
}: {
  isDarkMode?: boolean;
  maxWidthClass?: string;
  label?: ReactNode;
  title?: ReactNode;
  subtitle?: ReactNode;
  headerRight?: ReactNode;
  onClose: () => void;
  onBack?: () => void;
  backLabel?: ReactNode;
  children: ReactNode;
  bodyClassName?: string;
  panelClassName?: string;
  /** Disable heavy enter animation for in-stack navigation. */
  animate?: boolean;
  /** Allow children (e.g. tooltips) to overflow beyond the rounded panel without being clipped. */
  allowOverflow?: boolean;
  /** Some modals provide their own "Close" in headerRight (to match external designs). */
  hideCloseButton?: boolean;
  /** Some modals provide their own "Back" control (to avoid shifting header layout). */
  hideBackButton?: boolean;
  /** Hide the header completely to maximize vertical space (modal provides its own controls). */
  hideHeader?: boolean;
  overlayTopLeft?: ReactNode;
  overlayTopRight?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div
      className={[
        'w-full',
        maxWidthClass,
        'modal-panel',
        animate ? 'animate-scale-in' : '',
        'relative',
        panelClassName,
      ].join(' ')}
    >
      {overlayTopLeft ? (
        <div className="absolute -top-3 -left-3 z-20">
          {overlayTopLeft}
        </div>
      ) : null}
      {overlayTopRight ? (
        <div className="absolute -top-3 -right-3 z-20">
          {overlayTopRight}
        </div>
      ) : null}

      <div
        className={[
          'max-h-full flex flex-col',
          'rounded-[28px] shadow-2xl border',
          allowOverflow ? 'overflow-visible' : 'overflow-hidden',
          isDarkMode ? 'bg-slate-900 border-slate-800' : 'bg-white border-gray-200',
        ].join(' ')}
      >
        {!hideHeader ? (
          <div
            className={[
              'modal-header',
              'px-6 py-4 border-b flex items-center justify-between gap-4 shadow-[0_6px_18px_rgba(0,0,0,0.06)]',
              isDarkMode ? 'border-slate-800' : 'border-gray-200',
            ].join(' ')}
          >
            <div className="modal-header__left min-w-0 flex items-center gap-3">
              {onBack && !hideBackButton ? (
                <button
                  type="button"
                  onClick={onBack}
                  className={`w-[34px] h-[34px] rounded-xl border flex items-center justify-center ${
                    isDarkMode
                      ? 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
                      : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
                  }`}
                  title={typeof backLabel === 'string' ? backLabel : t('ui.back')}
                  aria-label={typeof backLabel === 'string' ? backLabel : t('ui.back')}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="15 18 9 12 15 6"></polyline>
                  </svg>
                </button>
              ) : null}

              <div className="modal-header__title min-w-0">
                {label ? (
                  <div className={`text-[10px] font-bold uppercase tracking-widest ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>{label}</div>
                ) : null}
                {title ? (
                  <div className={`font-semibold truncate ${isDarkMode ? 'text-white' : 'text-gray-900'}`}>{title}</div>
                ) : null}
                {subtitle ? (
                  <div className={`text-xs ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>{subtitle}</div>
                ) : null}
              </div>
            </div>
            <div className="modal-header__right flex items-center gap-2 flex-shrink-0">
              {headerRight}
              {!hideCloseButton ? (
                <button
                  type="button"
                  onClick={onClose}
                  className={`h-[34px] px-3 rounded-xl text-xs font-semibold border ${isDarkMode ? 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700' : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'}`}
                >
                  Close
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className={`modal-body modal-scroll ${bodyClassName}`}>
          {children}
        </div>
      </div>
    </div>
  );
}
