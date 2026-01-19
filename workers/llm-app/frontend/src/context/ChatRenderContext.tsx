/**
 * ChatRenderContext - Provides rendering context throughout the chat component tree
 *
 * This context enables components to know WHERE they are being rendered (chat vs modal),
 * WHAT container they're in (paragraph, list, table, etc.), and apply appropriate styling.
 *
 * This is the core of the "intelligent rendering" system - instead of CSS selector hacks,
 * components can query their rendering context and make smart decisions.
 */
import React, { createContext, useContext, useMemo } from 'react';

/**
 * RenderLocation: Where is this content being rendered?
 * - 'chat': Inside a chat message bubble
 * - 'modal': Inside a modal (TableModal, ConversationModal, etc.)
 * - 'export': Being rendered for export (PDF, image, etc.)
 */
export type RenderLocation = 'chat' | 'modal' | 'export';

/**
 * ContainerType: What kind of container is this content inside?
 * - 'paragraph': Inside a <p> tag or plain text flow
 * - 'list': Inside a <ul> or <ol>
 * - 'blockquote': Inside a <blockquote>
 * - 'table-cell': Inside a <td> or <th>
 * - 'heading': Inside a heading (h1-h4)
 * - 'code': Inside a code block
 * - 'kv-value': Inside a key-value pair value
 */
export type ContainerType = 'paragraph' | 'list' | 'blockquote' | 'table-cell' | 'heading' | 'code' | 'kv-value' | 'root';

/**
 * BubbleTheme: What theme is the chat bubble using?
 * - 'assistant': Dark text on gradient background (white text)
 * - 'user': Light background with dark text
 */
export type BubbleTheme = 'assistant' | 'user';

/**
 * TableCellPosition: Position information for table cells
 */
export interface TableCellPosition {
  row: number;
  column: number;
  isFirstColumn: boolean;
  isLastColumn: boolean;
  isHeader: boolean;
  columnCount: number;
  rowCount: number;
}

/**
 * TableSemantics: Detected semantics of the table
 */
export interface TableSemantics {
  /** What kind of data is in the first column? */
  firstColumnType: 'date' | 'id' | 'name' | 'mixed' | 'unknown';
  /** Is this a conversation list table? */
  isConversationTable: boolean;
  /** Is this an agent list table? */
  isAgentTable: boolean;
  /** Should dates be displayed in infographic style? */
  useInfographicDates: boolean;
  /** Detected column types for intelligent sizing */
  columnTypes: Array<'date' | 'id' | 'name' | 'number' | 'status' | 'action' | 'text'>;
}

export interface ChatRenderContextValue {
  /** Where is this content being rendered? */
  location: RenderLocation;

  /** What container type is the content inside? */
  container: ContainerType;

  /** Theme of the chat bubble (affects text colors) */
  bubbleTheme: BubbleTheme;

  /** Is dark mode enabled globally? */
  isDarkMode: boolean;

  /** Table cell position (if inside a table) */
  tablePosition?: TableCellPosition;

  /** Table semantics (if inside a table) */
  tableSemantics?: TableSemantics;

  /** User's timezone for date formatting */
  userTimeZone?: string;

  /** Callbacks for interactive elements */
  callbacks: {
    onConversationClick?: (id: string) => void;
    onAgentClick?: (id: string) => void;
    onTimestampClick?: (timestamp: Date, mode: 'utc' | 'local') => void;
  };
}

const defaultContext: ChatRenderContextValue = {
  location: 'chat',
  container: 'root',
  bubbleTheme: 'assistant',
  isDarkMode: false,
  callbacks: {},
};

const ChatRenderContext = createContext<ChatRenderContextValue>(defaultContext);

export function useChatRenderContext(): ChatRenderContextValue {
  return useContext(ChatRenderContext);
}

/**
 * Hook to check if we're in a specific render location
 */
export function useIsInModal(): boolean {
  const ctx = useContext(ChatRenderContext);
  return ctx.location === 'modal';
}

/**
 * Hook to check if we're in a table cell
 */
export function useIsInTableCell(): boolean {
  const ctx = useContext(ChatRenderContext);
  return ctx.container === 'table-cell';
}

/**
 * Hook to check if we're in the first column of a table
 */
export function useIsFirstColumn(): boolean {
  const ctx = useContext(ChatRenderContext);
  return ctx.tablePosition?.isFirstColumn ?? false;
}

/**
 * Hook to get pill styling recommendations based on context
 */
export function usePillStyling(): {
  opacity: 'full' | 'subtle';
  size: 'compact' | 'normal' | 'infographic';
  alignment: 'left' | 'center';
  dateFormat: 'simple' | 'infographic';
} {
  const ctx = useContext(ChatRenderContext);

  // In modals or tables, pills are always full opacity
  const isTableOrModal = ctx.location === 'modal' || ctx.container === 'table-cell';

  // Subtle opacity only for narrative text (paragraph, list, blockquote) in chat
  const opacity: 'full' | 'subtle' =
    isTableOrModal ? 'full' :
    ['paragraph', 'list', 'blockquote'].includes(ctx.container) ? 'subtle' : 'full';

  // Size depends on context
  let size: 'compact' | 'normal' | 'infographic' = 'normal';
  if (ctx.container === 'table-cell') {
    size = 'compact';
    // Use infographic for dates in first column when semantics indicate
    if (ctx.tablePosition?.isFirstColumn && ctx.tableSemantics?.useInfographicDates) {
      size = 'infographic';
    }
  }

  // Alignment: first column left, others center in tables
  const alignment: 'left' | 'center' =
    ctx.container === 'table-cell' && !ctx.tablePosition?.isFirstColumn ? 'center' : 'left';

  // Date format
  const dateFormat: 'simple' | 'infographic' =
    ctx.tablePosition?.isFirstColumn && ctx.tableSemantics?.useInfographicDates ? 'infographic' : 'simple';

  return { opacity, size, alignment, dateFormat };
}

interface ChatRenderProviderProps {
  children: React.ReactNode;
  value: Partial<ChatRenderContextValue>;
}

/**
 * Provider for chat render context
 */
export function ChatRenderProvider({ children, value }: ChatRenderProviderProps) {
  const parent = useContext(ChatRenderContext);

  // Merge with parent context (allows nesting)
  const merged = useMemo((): ChatRenderContextValue => ({
    location: value.location ?? parent.location,
    container: value.container ?? parent.container,
    bubbleTheme: value.bubbleTheme ?? parent.bubbleTheme,
    isDarkMode: value.isDarkMode ?? parent.isDarkMode,
    tablePosition: value.tablePosition ?? parent.tablePosition,
    tableSemantics: value.tableSemantics ?? parent.tableSemantics,
    userTimeZone: value.userTimeZone ?? parent.userTimeZone,
    callbacks: {
      ...parent.callbacks,
      ...value.callbacks,
    },
  }), [value, parent]);

  return (
    <ChatRenderContext.Provider value={merged}>
      {children}
    </ChatRenderContext.Provider>
  );
}

/**
 * Wrapper component for table cells that sets up proper context
 */
export function TableCellContext({
  children,
  position,
  semantics,
}: {
  children: React.ReactNode;
  position: TableCellPosition;
  semantics?: TableSemantics;
}) {
  return (
    <ChatRenderProvider
      value={{
        container: 'table-cell',
        tablePosition: position,
        tableSemantics: semantics,
      }}
    >
      {children}
    </ChatRenderProvider>
  );
}

/**
 * Wrapper component for modal content
 */
export function ModalRenderContext({
  children,
  isDarkMode = false,
}: {
  children: React.ReactNode;
  isDarkMode?: boolean;
}) {
  return (
    <ChatRenderProvider
      value={{
        location: 'modal',
        isDarkMode,
      }}
    >
      {children}
    </ChatRenderProvider>
  );
}

export { ChatRenderContext };
