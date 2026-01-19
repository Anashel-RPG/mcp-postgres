import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './tailwind.css';
import './styles.css';
import { StreamingModeProvider } from './context/StreamingModeContext';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <StreamingModeProvider>
      <App />
    </StreamingModeProvider>
  </React.StrictMode>
);
