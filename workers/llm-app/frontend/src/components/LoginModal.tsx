import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../hooks/useI18n';

export function LoginModal({
  isOpen,
  isDarkMode,
}: {
  isOpen: boolean;
  isDarkMode: boolean;
}) {
  const { login } = useAuth();
  const { t } = useI18n();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevBody = document.body.style.overflow;
    const prevHtml = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevBody;
      document.documentElement.style.overflow = prevHtml;
      try {
        restoreFocusRef.current?.focus?.({ preventScroll: true } as any);
      } catch {
        restoreFocusRef.current?.focus?.();
      } finally {
        restoreFocusRef.current = null;
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    setCode('');
    setError(null);
    setLoading(false);
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const result = await login(code.replace(/\s/g, ''));
    if (!result.success) setError(result.error || 'Login failed');
    setLoading(false);
  };

  return (
    <div className="fixed inset-0 z-[6000] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4 modal-overlay">
      <div
        className={[
          'rounded-[32px] shadow-2xl animate-scale-in',
          'w-full max-w-[420px] p-8',
          isDarkMode ? 'bg-slate-900' : 'bg-white',
        ].join(' ')}
      >
        <div className="flex flex-col items-center text-center gap-4 mb-8">
          <div className={`w-16 h-16 rounded-2xl flex items-center justify-center shadow-lg transform rotate-3 ${isDarkMode ? 'bg-indigo-900/50 text-indigo-300' : 'bg-indigo-50 text-indigo-600'}`}>
            <svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
              <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
            </svg>
          </div>
          <div>
            <h2 className={`text-3xl font-bold ${isDarkMode ? 'text-white' : 'text-gray-900'}`}>
              {t('auth.sign_in_title')}
            </h2>
            <p className={`mt-1 text-sm ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>
              {t('auth.enter_6_digit_code')}
            </p>
          </div>
        </div>

        {error && (
          <div className="mb-6 px-4 py-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 text-sm">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            className={`w-full rounded-xl px-5 py-3.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all font-mono text-lg tracking-widest text-center ${isDarkMode ? 'bg-slate-800 border border-slate-700 text-white placeholder-slate-500' : 'bg-gray-50 border border-gray-200 text-gray-800 placeholder-gray-400'}`}
            placeholder="000000"
            disabled={loading}
            autoFocus
            required
            autoComplete="one-time-code"
          />

          <button
            type="submit"
            disabled={loading || code.length !== 6}
            className="mt-2 w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-4 rounded-xl shadow-lg shadow-indigo-500/30 transition-all duration-200 active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? (
              <>
                <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                {t('auth.signing_in')}
              </>
            ) : (
              t('auth.sign_in_action')
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
