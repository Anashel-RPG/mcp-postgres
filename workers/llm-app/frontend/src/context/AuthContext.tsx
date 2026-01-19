import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';

export interface AuthState {
  setupComplete: boolean;
  authenticated: boolean;
  loading: boolean;
}

interface AuthContextValue extends AuthState {
  checkAuth: () => Promise<void>;
  login: (code: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({
    setupComplete: false,
    authenticated: false,
    loading: true,
  });

  const checkAuth = useCallback(async () => {
    try {
      // Setup status
      let setupComplete = false;
      try {
        const setupRes = await fetch('/api/setup/status', { credentials: 'include' });
        const setupData = await setupRes.json().catch(() => ({} as any));
        setupComplete = Boolean(setupData?.setupComplete);
      } catch {
        setupComplete = false;
      }

      // Session status (TOTP cookie)
      let authenticated = false;
      try {
        const sessionRes = await fetch('/api/auth/session', { credentials: 'include' });
        const sessionData = await sessionRes.json().catch(() => ({} as any));
        authenticated = Boolean(sessionData?.authenticated);
      } catch {
        authenticated = false;
      }

      setState({
        setupComplete,
        authenticated,
        loading: false,
      });
    } catch (error) {
      console.error('Auth check failed:', error);
      setState(prev => ({ ...prev, loading: false }));
    }
  }, []);

  const login = useCallback(async (code: string) => {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ code }),
      });

      const data = await res.json();

      if (data.success) {
        await checkAuth();
        return { success: true };
      }

      return { success: false, error: data.error || 'Login failed' };
    } catch (error) {
      return { success: false, error: 'Network error' };
    }
  }, [checkAuth]);

  const logout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } finally {
      await checkAuth();
    }
  }, [checkAuth]);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  return (
    <AuthContext.Provider value={{
      ...state,
      checkAuth,
      login,
      logout,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
}
