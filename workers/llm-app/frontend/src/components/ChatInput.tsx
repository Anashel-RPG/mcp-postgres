import React, { useCallback, useLayoutEffect, useEffect, useRef, useState } from 'react';
import { useI18n } from '../hooks/useI18n';

interface ChatInputProps {
  onSend: (message: string) => void;
  onStop: () => void;
  isLoading: boolean;
  disabled?: boolean;
  isDarkMode?: boolean;
}

export function ChatInput({ onSend, onStop, isLoading, disabled, isDarkMode = false }: ChatInputProps) {
  const { t } = useI18n();
  const [input, setInput] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const resizeScheduledRef = useRef(false);

  const resizeTextarea = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    // Reset height first so scrollHeight is measured from natural content height.
    textarea.style.height = 'auto';

    const maxHeight = 160;
    const nextHeight = Math.min(textarea.scrollHeight, maxHeight);
    textarea.style.height = `${nextHeight}px`;

    // Prevent the single-line "always visible" scrollbar, but allow scrolling once capped.
    textarea.style.overflowY = textarea.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, []);

  const scheduleResize = useCallback(() => {
    if (resizeScheduledRef.current) return;
    resizeScheduledRef.current = true;
    requestAnimationFrame(() => {
      resizeScheduledRef.current = false;
      resizeTextarea();
    });
  }, [resizeTextarea]);

  // Auto-resize textarea.
  //
  // UseLayoutEffect avoids a "bad first paint" where the textarea can render at an
  // incorrect size until a later interaction (focus/click) triggers a reflow.
  useLayoutEffect(() => {
    resizeTextarea();
  }, [input, disabled, resizeTextarea]);

  // Re-check sizing after fonts and layout settle (common right after login modal closes).
  useEffect(() => {
    const raf = requestAnimationFrame(() => resizeTextarea());
    const t = window.setTimeout(() => resizeTextarea(), 250);

    // Fonts can load after first render and change text metrics/scrollHeight.
    const fontsReady = (document as any).fonts?.ready as Promise<void> | undefined;
    fontsReady?.then(() => resizeTextarea()).catch(() => {});

    const onResize = () => resizeTextarea();
    window.addEventListener('resize', onResize);

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t);
      window.removeEventListener('resize', onResize);
    };
  }, [disabled, resizeTextarea]);

  // If layout changes after render (e.g., modal closes, CSS settles), re-run sizing.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (typeof ResizeObserver === 'undefined') return;

    const ro = new ResizeObserver(() => {
      scheduleResize();
    });
    ro.observe(textarea);

    return () => ro.disconnect();
  }, [scheduleResize]);

  const handleSubmit = (e?: React.SyntheticEvent) => {
    e?.preventDefault();
    if (!input.trim() || isLoading || disabled) return;

    onSend(input.trim());
    setInput('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Enter: submit
    // Shift+Enter: newline (default textarea behavior)
    if (e.key === 'Enter' && !e.shiftKey && !(e as any).isComposing) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  return (
    <div className={`w-full max-w-4xl rounded-[32px] p-2 flex items-center gap-3 transition-all duration-300 backdrop-blur-xl border ${isDarkMode ? 'bg-slate-800/90 border-slate-700 shadow-2xl shadow-black/50' : 'bg-white/90 border-white/50 shadow-2xl shadow-indigo-900/20'}`}>

      <div className="flex-1 py-1.5 pl-5">
        <textarea
          ref={textareaRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={scheduleResize}
          placeholder={t('chat.placeholder')}
          disabled={disabled}
          rows={1}
          className={`w-full bg-transparent border-none focus:ring-0 focus:outline-none resize-none max-h-[160px] overflow-y-hidden font-medium text-[17px] leading-relaxed py-2 ${isDarkMode ? 'text-slate-100 placeholder-slate-500' : 'text-slate-800 placeholder-slate-400'}`}
          style={{ minHeight: '24px' }}
        />
      </div>

      {isLoading ? (
        <button
          type="button"
          onClick={onStop}
          aria-label={t('chat.stop_generating')}
          className="w-11 h-11 rounded-full flex items-center justify-center transition-all duration-300 flex-shrink-0 bg-red-500 text-white hover:bg-red-600 shadow-lg shadow-red-500/30"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" stroke="none">
            <rect x="6" y="6" width="12" height="12" rx="2" ry="2" />
          </svg>
        </button>
      ) : (
        <button
          type="button"
          onClick={handleSubmit}
          disabled={!input.trim() || disabled}
          className={`
            w-11 h-11 rounded-full flex items-center justify-center transition-all duration-300 flex-shrink-0
            ${input.trim() && !disabled
              ? 'bg-indigo-600 text-white hover:scale-105 hover:bg-indigo-500 shadow-lg shadow-indigo-500/30'
              : isDarkMode ? 'bg-slate-700 text-slate-500' : 'bg-slate-100 text-slate-400'
            }
          `}
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="12" y1="19" x2="12" y2="5"></line>
            <polyline points="5 12 12 5 19 12"></polyline>
          </svg>
        </button>
      )}
    </div>
  );
}
