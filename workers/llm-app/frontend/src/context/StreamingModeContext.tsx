import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import censorRules from '../streaming-censor-rules.json';
import {
  applyCensorToReactNode,
  applyStreamingHold,
  censorTextToReactNode,
  censorTextToPlainString,
  compileCensorConfig,
  type CompiledCensorConfig,
} from '../utils/censor';

export interface StreamingModeContextValue {
  enabled: boolean;
  setEnabled: (next: boolean) => void;
  rules: CompiledCensorConfig;
  censorText: (text: string) => React.ReactNode;
  censorPlainText: (text: string) => string;
  censorNode: (node: React.ReactNode) => React.ReactNode;
  holdStreamingSuffix: (text: string) => { visibleText: string; withheldText: string };
}

const STORAGE_KEY = 'llm_frontend_streaming_mode_v1';
const compiledRules = compileCensorConfig(censorRules);

const StreamingModeContext = createContext<StreamingModeContextValue | null>(null);

export function StreamingModeProvider({ children }: { children: React.ReactNode }) {
  const [enabled, setEnabled] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // ignore
    }
  }, [enabled]);

  // Global body class so CSS can disable "hover reveal" patterns while streaming.
  useEffect(() => {
    document.body.classList.toggle('streaming-mode', enabled);
  }, [enabled]);

  const value = useMemo<StreamingModeContextValue>(() => {
    return {
      enabled,
      setEnabled,
      rules: compiledRules,
      censorText: (text: string) => (enabled ? censorTextToReactNode(text, compiledRules) : text),
      censorPlainText: (text: string) => (enabled ? censorTextToPlainString(text, compiledRules) : text),
      censorNode: (node: React.ReactNode) => (enabled ? applyCensorToReactNode(node, compiledRules) : node),
      holdStreamingSuffix: (text: string) => (enabled ? applyStreamingHold(text, compiledRules) : { visibleText: text, withheldText: '' }),
    };
  }, [enabled]);

  return (
    <StreamingModeContext.Provider value={value}>
      {children}
    </StreamingModeContext.Provider>
  );
}

export function useStreamingMode(): StreamingModeContextValue {
  const ctx = useContext(StreamingModeContext);
  if (!ctx) {
    throw new Error('useStreamingMode must be used within a StreamingModeProvider');
  }
  return ctx;
}


