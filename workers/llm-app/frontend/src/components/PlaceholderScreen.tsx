import React from 'react';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../hooks/useI18n';

export function PlaceholderScreen() {
  const { logout } = useAuth();
  const { t } = useI18n();

  return (
    <div className="placeholder-screen">
      <div className="placeholder-card">
        <h1>{t('ui.placeholder_authenticated_title')}</h1>
        <p>
          {t('ui.placeholder_authenticated_body')}
        </p>

        <div className="placeholder-actions">
          <button type="button" onClick={logout}>
            {t('auth.logout')}
          </button>
        </div>
      </div>
    </div>
  );
}


