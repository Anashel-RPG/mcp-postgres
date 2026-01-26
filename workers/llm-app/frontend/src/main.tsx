import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './tailwind.css';
import './styles.css';
import { StreamingModeProvider } from './context/StreamingModeContext';

// Build stamp (injected at build time when deploying demo; falls back in dev).
try {
  const env = (import.meta as any)?.env || {};
  const version = env.VITE_APP_VERSION || 'dev';
  const buildId = env.VITE_BUILD_ID || env.MODE || 'dev';
  console.info(`[llm-app] version=${version} build=${buildId}`);
} catch {
  // ignore
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <StreamingModeProvider>
      <App />
    </StreamingModeProvider>
  </React.StrictMode>
);
