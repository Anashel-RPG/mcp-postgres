import React from 'react';
import { useModal, ModalState } from '../../context/ModalContext';

/**
 * NOTE: Modal shell/styling is handled by each modal content component via `StackModalShell`.
 * This manager only provides the shared backdrop and renders the stacked modals.
 */

/**
 * Modal content renderer - maps modal types to components
 * This is where you register modal content components
 */
interface ModalContentRendererProps {
  modal: ModalState;
  /** Registry of modal type to component */
  registry: Partial<Record<string, React.ComponentType<{ modal: ModalState }>>>;
}

function ModalContentRenderer({ modal, registry }: ModalContentRendererProps) {
  const Component = registry[modal.type];

  if (!Component) {
    return (
      <div className="p-6 text-center text-gray-500">
        Unknown modal type: {modal.type}
      </div>
    );
  }

  return <Component modal={modal} />;
}

/**
 * Modal Manager Component
 * Renders the modal stack with backdrop and animations
 */
interface ModalManagerProps {
  /** Registry mapping modal types to their content components */
  registry: Partial<Record<string, React.ComponentType<{ modal: ModalState }>>>;
}

export function ModalManager({ registry }: ModalManagerProps) {
  const { stack, current, isOpen, closeAll, isDarkMode } = useModal();

  if (!isOpen || !current) return null;

  return (
    <div className="fixed inset-0 z-[5000] flex items-center justify-center modal-overlay p-[15px]">
      {/* Backdrop */}
      <div
        className={`
          absolute inset-0 animate-fade-in
          ${isDarkMode
            ? 'bg-black/70 backdrop-blur-sm'
            : 'bg-black/50 backdrop-blur-sm'
          }
        `}
        onClick={() => closeAll()}
      />

      {/* Modal Content */}
      <div className="relative z-10 w-full flex items-center justify-center">
        {stack.map((m, idx) => {
          const isTop = idx === stack.length - 1;
          return (
            <div
              key={m.id}
              className="w-full flex justify-center items-center"
              style={{ display: isTop ? 'flex' : 'none' }}
            >
              <ModalContentRenderer modal={m} registry={registry} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * CSS for modal animations - add to styles.css
 *
 * @keyframes modal-enter {
 *   from {
 *     opacity: 0;
 *     transform: scale(0.95) translateY(-10px);
 *   }
 *   to {
 *     opacity: 1;
 *     transform: scale(1) translateY(0);
 *   }
 * }
 *
 * .animate-modal-enter {
 *   animation: modal-enter 200ms ease-out;
 * }
 */

export default ModalManager;
