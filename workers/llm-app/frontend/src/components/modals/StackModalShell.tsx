import { useRef } from 'react';
import type { ReactNode } from 'react';
import type { ModalState } from '../../context/ModalContext';
import { useModal } from '../../context/ModalContext';
import { ModalPanel } from '../ModalShell';

export function StackModalShell({
  modal,
  label,
  title,
  subtitle,
  maxWidthClass,
  headerRight,
  children,
  bodyClassName,
  panelClassName,
  allowOverflow,
  hideCloseButton,
  hideBackButton,
  hideHeader,
  overlayTopLeft,
  overlayTopRight,
}: {
  modal: ModalState;
  label?: ReactNode;
  title?: ReactNode;
  subtitle?: ReactNode;
  maxWidthClass?: string;
  headerRight?: ReactNode;
  children: ReactNode;
  bodyClassName?: string;
  panelClassName?: string;
  allowOverflow?: boolean;
  hideCloseButton?: boolean;
  hideBackButton?: boolean;
  hideHeader?: boolean;
  overlayTopLeft?: ReactNode;
  overlayTopRight?: ReactNode;
}) {
  const { isDarkMode, canGoBack, previousTitle, back, closeAll, stack } = useModal();
  const isTop = stack[stack.length - 1]?.id === modal.id;

  // IMPORTANT:
  // ModalManager keeps all stack modals mounted and toggles `display: none` for non-top modals.
  // If we dynamically add/remove the "enter" animation class based on global stack length,
  // the class gets re-added when you navigate back, which re-triggers the CSS animation and
  // feels like the modal "re-opens".
  //
  // So: decide the "scale-in" enter animation ONCE for this modal (on its first render).
  // Only the first modal opened from the closed state should run the heavy enter animation.
  const shouldScaleInRef = useRef<boolean | null>(null);
  if (shouldScaleInRef.current === null) {
    shouldScaleInRef.current = isTop && stack.length <= 1;
  }

  // Subtle swap animation should only apply to the currently visible modal, otherwise
  // hidden modals will also toggle classes and can create weird animation replays.
  const shouldSwap = isTop && stack.length > 1;

  return (
    <ModalPanel
      isDarkMode={isDarkMode}
      maxWidthClass={maxWidthClass}
      label={label}
      title={title}
      subtitle={subtitle}
      headerRight={headerRight}
      onClose={closeAll}
      onBack={canGoBack ? back : undefined}
      backLabel={previousTitle ? `Back to ${previousTitle}` : 'Back'}
      bodyClassName={bodyClassName}
      panelClassName={[shouldSwap ? 'modal-swap' : '', panelClassName].filter(Boolean).join(' ')}
      animate={shouldScaleInRef.current}
      allowOverflow={allowOverflow}
      hideCloseButton={hideCloseButton}
      hideBackButton={hideBackButton}
      hideHeader={hideHeader}
      overlayTopLeft={overlayTopLeft}
      overlayTopRight={overlayTopRight}
    >
      {children}
    </ModalPanel>
  );
}


