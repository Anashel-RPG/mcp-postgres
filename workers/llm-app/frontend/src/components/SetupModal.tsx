import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../hooks/useI18n';

type SetupData = {
  qrSvg: string;
  secretB32: string;
  issuer: string;
  account: string;
};

export function SetupModal({
  isOpen,
  isDarkMode,
}: {
  isOpen: boolean;
  isDarkMode: boolean;
}) {
  const { checkAuth } = useAuth();
  const { t } = useI18n();
  const [setupData, setSetupData] = useState<SetupData | null>(null);
  const [setupCode, setSetupCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setSetupData(null);
    setSetupCode('');
    setError(null);
    (async () => {
      try {
        const res = await fetch('/api/setup/init', { method: 'POST', credentials: 'include' });
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok || data?.error) {
          setError(data?.error || 'Failed to initialize setup');
          return;
        }
        setSetupData({
          qrSvg: data.qrSvg,
          secretB32: data.secretB32,
          issuer: data.issuer,
          account: data.account,
        });
      } catch {
        if (!cancelled) setError('Failed to initialize setup');
      }
    })();
    return () => { cancelled = true; };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/setup/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ code: setupCode.replace(/\s/g, '') }),
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok || !data?.success) {
        setError(data?.error || 'Invalid code');
      } else {
        await checkAuth();
      }
    } catch {
      setError('Verification failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[6000] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4 modal-overlay">
      <div className={`w-full max-w-[520px] rounded-[32px] shadow-2xl p-8 animate-scale-in ${isDarkMode ? 'bg-slate-900' : 'bg-white'}`}>
        <div className="flex items-start justify-between gap-4 mb-6">
          <div className="min-w-0">
            <div className={`text-[10px] font-bold uppercase tracking-widest ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>
              {t('setup.label')}
            </div>
            <h2 className={`text-2xl font-bold ${isDarkMode ? 'text-white' : 'text-gray-900'}`}>
              {t('setup.title')}
            </h2>
            <p className={`mt-1 text-sm ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>
              {t('setup.instructions')}
            </p>
          </div>
        </div>

        {error && (
          <div className="mb-5 px-4 py-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 text-sm">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
          <div className={`rounded-2xl border p-4 ${isDarkMode ? 'border-slate-700 bg-slate-800/40' : 'border-gray-200 bg-gray-50'}`}>
            <div className={`text-xs font-bold uppercase tracking-widest mb-3 ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>
              {t('setup.qr_code_label')}
            </div>
            <div className={`w-full flex items-center justify-center rounded-xl p-3 ${isDarkMode ? 'bg-white' : 'bg-white'}`}>
              {setupData?.qrSvg ? (
                <div className="[&>svg]:w-[180px] [&>svg]:h-[180px]" dangerouslySetInnerHTML={{ __html: setupData.qrSvg }} />
              ) : (
                <div className={`${isDarkMode ? 'text-slate-700' : 'text-gray-400'} text-sm`}>{t('ui.loading')}</div>
              )}
            </div>
          </div>

          <div className="space-y-4">
            <div className={`rounded-2xl border p-4 ${isDarkMode ? 'border-slate-700 bg-slate-800/40' : 'border-gray-200 bg-gray-50'}`}>
              <div className={`text-xs font-bold uppercase tracking-widest mb-2 ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>
                {t('setup.manual_key_label')}
              </div>
              <div className={`font-mono text-xs break-all ${isDarkMode ? 'text-slate-200' : 'text-gray-800'}`}>
                {setupData?.secretB32 || '—'}
              </div>
              {setupData?.secretB32 ? (
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(setupData.secretB32)}
                  className={`mt-3 px-3 py-2 rounded-xl text-xs font-semibold border ${isDarkMode ? 'bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800' : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'}`}
                >
                  {t('ui.copy')}
                </button>
              ) : null}
              {setupData?.issuer ? (
                <div className={`mt-2 text-xs ${isDarkMode ? 'text-slate-400' : 'text-gray-500'}`}>
                  {t('setup.account_prefix')}: {setupData.issuer}:{setupData.account}
                </div>
              ) : null}
            </div>

            <form onSubmit={handleVerify} className="space-y-3">
              <div>
                <div className={`text-sm font-medium mb-1 ${isDarkMode ? 'text-slate-300' : 'text-gray-700'}`}>
                  {t('setup.code_label')}
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={6}
                  value={setupCode}
                  onChange={(e) => setSetupCode(e.target.value.replace(/\D/g, ''))}
                  className={`w-full rounded-xl px-5 py-3.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 transition-all font-mono text-lg tracking-widest text-center ${isDarkMode ? 'bg-slate-800 border border-slate-700 text-white placeholder-slate-500' : 'bg-white border border-gray-200 text-gray-800 placeholder-gray-400'}`}
                  placeholder="000000"
                  disabled={loading}
                  autoFocus
                  required
                  autoComplete="one-time-code"
                />
              </div>

              <button
                type="submit"
                disabled={loading || setupCode.length !== 6}
                className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-4 rounded-xl shadow-lg shadow-indigo-500/30 transition-all duration-200 active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loading ? (
                  <>
                    <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                    {t('setup.verifying')}
                  </>
                ) : (
                  t('setup.complete')
                )}
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}


