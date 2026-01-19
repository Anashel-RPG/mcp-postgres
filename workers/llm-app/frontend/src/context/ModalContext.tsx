import React, { createContext, useContext, useCallback, useState, useRef, useEffect } from 'react';

/**
 * Modal Types Registry
 * Add new modal types here as they are created
 */
export type ModalType =
  | 'table'
  | 'agent'
  | 'agent-browser'
  | 'conversation'
  | 'workflow'
  | 'tool-debug'
  | 'agent-report'
  | 'simulation'
  | 'simulation-browser'
  | 'login'
  | 'knowledge-base'
  | 'custom';

/**
 * Modal size presets
 */
export type ModalSize = 'small' | 'medium' | 'large' | 'full';

/**
 * State for a single modal in the stack
 */
export interface ModalState {
  id: string;
  type: ModalType;
  title: string;
  subtitle?: string;
  props: Record<string, any>;
  size?: ModalSize;
  /** Whether this modal can navigate back (has history behind it) */
  canBack?: boolean;
  /** Scroll position to restore when navigating back */
  scrollPosition?: number;
}

/**
 * Context value interface
 */
export interface ModalContextValue {
  /** Current modal stack */
  stack: ModalState[];

  /** Currently active (top) modal */
  current: ModalState | null;

  /** Open a new modal (pushes to stack) */
  open: (modal: Omit<ModalState, 'id'>) => string;

  /** Close current modal (pops from stack) */
  close: () => void;

  /** Close all modals */
  closeAll: (opts?: { force?: boolean }) => void;

  /** Replace current modal without pushing to stack */
  replace: (modal: Omit<ModalState, 'id'>) => string;

  /** Navigate back in stack */
  back: () => void;

  /** Check if can go back */
  canGoBack: boolean;

  /** Get the previous modal title (for back button label) */
  previousTitle: string | null;

  /** Whether any modal is open */
  isOpen: boolean;

  /** Global dark mode state (passed through for convenience) */
  isDarkMode: boolean;
}

const ModalContext = createContext<ModalContextValue | null>(null);

/**
 * Hook to access modal context
 */
export function useModal(): ModalContextValue {
  const context = useContext(ModalContext);
  if (!context) {
    throw new Error('useModal must be used within a ModalProvider');
  }
  return context;
}

/**
 * Hook to open a specific modal type with type-safe props
 */
export function useOpenModal() {
  const { open } = useModal();

  return {
    openAgent: (agentId: string, title?: string) =>
      open({ type: 'agent', title: title || 'Agent Details', props: { agentId }, size: 'large' }),

    openConversation: (conversationId: string, title?: string) =>
      open({ type: 'conversation', title: title || 'Conversation', props: { conversationId }, size: 'large' }),

    openTable: (data: { header: string[]; rows: string[][]; align?: string[] }, title?: string) =>
      open({ type: 'table', title: title || 'Table', props: { block: data }, size: 'large' }),

    openWorkflow: (workflow: any, title?: string) =>
      open({ type: 'workflow', title: title || 'Workflow', props: { workflow }, size: 'large' }),

    openAgentBrowser: () =>
      open({ type: 'agent-browser', title: 'Agent Browser', props: {}, size: 'large' }),

    openSimulation: (simulationData: any, title?: string) =>
      open({ type: 'simulation', title: title || 'Simulation', props: { simulation: simulationData }, size: 'large' }),

    openSimulationBrowser: () =>
      open({ type: 'simulation-browser', title: 'Simulation History', props: {}, size: 'large' }),

    openKnowledgeBase: (knowledgeBaseId: string, title?: string) =>
      open({ type: 'knowledge-base', title: title || 'Knowledge Base', props: { knowledgeBaseId } }),

    openToolDebug: (
      toolDataOrList: any,
      title?: string
    ) => {
      // Backward-compatible:
      // - Old: openToolDebug(toolInvocation)
      // - New: openToolDebug({ tools: ToolInvocation[], selectedToolId?: string })
      const isListPayload =
        toolDataOrList &&
        typeof toolDataOrList === 'object' &&
        Array.isArray((toolDataOrList as any).tools);

      // IMPORTANT: preserve extra fields (e.g. `trace`) when passing tool lists.
      const props = isListPayload
        ? (() => {
            const { tools, selectedToolId, ...rest } = toolDataOrList as any;
            return { tools, selectedToolId, ...rest };
          })()
        : { tool: toolDataOrList };

      return open({ type: 'tool-debug', title: title || 'Tool Debug', props });
    },

    openCustom: (component: React.ReactNode, title: string, props?: Record<string, any>) =>
      open({ type: 'custom', title, props: { component, ...props } }),
  };
}

let modalIdCounter = 0;
function generateModalId(): string {
  return `modal_${++modalIdCounter}_${Date.now()}`;
}

interface ModalProviderProps {
  children: React.ReactNode;
  isDarkMode?: boolean;
}

/**
 * Modal Provider Component
 * Wraps the app and provides modal state management
 */
export function ModalProvider({ children, isDarkMode = false }: ModalProviderProps) {
  const [stack, setStack] = useState<ModalState[]>([]);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());

  const current = stack.length > 0 ? stack[stack.length - 1] : null;
  const canGoBack = stack.length > 1;
  const previousTitle = stack.length > 1 ? stack[stack.length - 2].title : null;
  const isOpen = stack.length > 0;
  const hasLockedModal = stack.some((m) => Boolean((m as any)?.props?.lock === true));
  const currentLocked = Boolean((current as any)?.props?.lock === true);

  const open = useCallback((modal: Omit<ModalState, 'id'>): string => {
    const id = generateModalId();
    const newModal: ModalState = {
      ...modal,
      id,
      canBack: true,
    };
    setStack((prev) => [...prev, newModal]);
    return id;
  }, []);

  const close = useCallback(() => {
    if (currentLocked) return;
    setStack((prev) => {
      if (prev.length === 0) return prev;
      const popped = prev[prev.length - 1];
      scrollPositionsRef.current.delete(popped.id);
      return prev.slice(0, -1);
    });
  }, [currentLocked]);

  const closeAll = useCallback((opts?: { force?: boolean }) => {
    const force = Boolean(opts?.force);
    if (force || !hasLockedModal) {
      scrollPositionsRef.current.clear();
      setStack([]);
      return;
    }

    // If there's a locked modal anywhere in the stack, close only down to the topmost locked modal.
    setStack((prev) => {
      const lastLockedIdx = (() => {
        for (let i = prev.length - 1; i >= 0; i--) {
          if (Boolean((prev[i] as any)?.props?.lock === true)) return i;
        }
        return -1;
      })();
      if (lastLockedIdx < 0) return [];
      const keep = prev.slice(0, lastLockedIdx + 1);
      // Clear stored scroll positions for popped modals.
      for (const m of prev.slice(lastLockedIdx + 1)) {
        scrollPositionsRef.current.delete(m.id);
      }
      return keep;
    });
  }, [hasLockedModal]);

  // Prevent body scroll when modal is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen]);

  // Handle ESC key to close all modals
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        closeAll();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, closeAll]);

  const replace = useCallback((modal: Omit<ModalState, 'id'>): string => {
    const id = generateModalId();
    const newModal: ModalState = {
      ...modal,
      id,
      canBack: stack.length > 1,
    };
    setStack((prev) => {
      if (prev.length === 0) return [newModal];
      const popped = prev[prev.length - 1];
      scrollPositionsRef.current.delete(popped.id);
      return [...prev.slice(0, -1), newModal];
    });
    return id;
  }, [stack.length]);

  const back = useCallback(() => {
    if (!canGoBack) return;
    if (currentLocked) return;
    setStack((prev) => {
      if (prev.length <= 1) return prev;
      const popped = prev[prev.length - 1];
      scrollPositionsRef.current.delete(popped.id);
      return prev.slice(0, -1);
    });
  }, [canGoBack, currentLocked]);

  const value: ModalContextValue = {
    stack,
    current,
    open,
    close,
    closeAll,
    replace,
    back,
    canGoBack,
    previousTitle,
    isOpen,
    isDarkMode,
  };

  return (
    <ModalContext.Provider value={value}>
      {children}
    </ModalContext.Provider>
  );
}

export default ModalContext;
