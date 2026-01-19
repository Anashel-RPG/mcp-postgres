/**
 * Modal System Exports
 *
 * This module provides a unified modal system with:
 * - ModalContext & ModalProvider for state management
 * - ModalManager for rendering
 * - Navigation stack with back support
 */

// Context & Provider
export { default as ModalContext, ModalProvider, useModal, useOpenModal } from '../../context/ModalContext';
export type { ModalState, ModalType, ModalSize, ModalContextValue } from '../../context/ModalContext';

// Manager & Shell Components
export { ModalManager } from './ModalManager';
export { StackModalShell } from './StackModalShell';
