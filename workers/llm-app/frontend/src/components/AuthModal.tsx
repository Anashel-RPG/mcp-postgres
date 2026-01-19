import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../hooks/useI18n';

type SetupData = {
  qrSvg: string;
  secretB32: string;
  issuer: string;
  account: string;
};

export function AuthModal() {
  const { loading, setupComplete, login, checkAuth } = useAuth();
  const { t } = useI18n();

  // Setup (only used when backend reports setup is not complete)
  const [setupData, setSetupData] = useState<SetupData | null>(null);
  const [setupCode, setSetupCode] = useState('');
  const [setupError, setSetupError] = useState('');
  const [setupLoading, setSetupLoading] = useState(false);

  // Login
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);

  useEffect(() => {
    if (loading) return;
    if (setupComplete) return;
    if (setupData) return;

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/setup/init', { method: 'POST' });
        const data = await res.json();
        if (cancelled) return;
        if (data?.error) {
          setSetupError(data.error);
          return;
        }
        setSetupData({
          qrSvg: data.qrSvg,
          secretB32: data.secretB32,
          issuer: data.issuer,
          account: data.account,
        });
      } catch {
        if (!cancelled) setSetupError('Failed to initialize setup');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loading, setupComplete, setupData]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoginLoading(true);
    const result = await login(code.replace(/\s/g, ''));
    if (!result.success) setError(result.error || 'Login failed');
    setLoginLoading(false);
  };

  const handleSetupVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setSetupError('');
    setSetupLoading(true);

    try {
      const res = await fetch('/api/setup/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: setupCode.replace(/\s/g, '') }),
      });
      const data = await res.json();
      if (data.success) {
        await checkAuth();
      } else {
        setSetupError(data.error || 'Invalid code');
      }
    } catch {
      setSetupError('Verification failed');
    } finally {
      setSetupLoading(false);
    }
  };

  return (
    <div className="auth-modal-backdrop" role="dialog" aria-modal="true">
      <div className="auth-card auth-modal">
        {loading ? (
          <div className="loading-screen">
            <div className="loading-spinner" />
            <p>{t('ui.loading')}</p>
          </div>
        ) : !setupComplete ? (
          <>
            <h1>{t('app.title')} {t('setup.label')}</h1>
            <p className="auth-subtitle">
              {t('setup.instructions')}
            </p>

            {setupData ? (
              <>
                <div
                  className="qr-code"
                  dangerouslySetInnerHTML={{ __html: setupData.qrSvg }}
                />

                <details className="manual-key">
                  <summary>{t('setup.cant_scan_enter_manually')}</summary>
                  <div className="key-display">
                    <code>{setupData.secretB32}</code>
                    <button
                      type="button"
                      onClick={() => navigator.clipboard.writeText(setupData.secretB32)}
                      className="copy-btn"
                    >
                      {t('ui.copy')}
                    </button>
                  </div>
                  <p className="key-hint">
                    {t('setup.account_prefix')}: {setupData.issuer}:{setupData.account}
                  </p>
                </details>
              </>
            ) : (
              <p className="auth-subtitle">{setupError ? setupError : t('setup.initializing')}</p>
            )}

            <form onSubmit={handleSetupVerify} className="auth-form">
              <label htmlFor="setup-code">{t('setup.enter_code_from_app')}</label>
              <input
                id="setup-code"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                value={setupCode}
                onChange={(e) => setSetupCode(e.target.value.replace(/\D/g, ''))}
                placeholder="000000"
                autoComplete="one-time-code"
                autoFocus
              />

              {setupError && <p className="error">{setupError}</p>}

              <button type="submit" disabled={setupCode.length !== 6 || setupLoading}>
                {setupLoading ? t('setup.verifying') : t('setup.complete')}
              </button>
            </form>
          </>
        ) : (
          <>
            <h1>{t('app.title')}</h1>
            <p className="auth-subtitle">{t('auth.enter_6_digit_code')}</p>

            <form onSubmit={handleLoginSubmit} className="auth-form">
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                placeholder="000000"
                autoComplete="one-time-code"
                autoFocus
              />

              {error && <p className="error">{error}</p>}

              <button type="submit" disabled={code.length !== 6 || loginLoading}>
                {loginLoading ? t('auth.signing_in') : t('auth.sign_in_action')}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}


