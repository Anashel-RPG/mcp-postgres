import type { ModalState } from '../context/ModalContext';
import { StackModalShell } from './modals/StackModalShell';

export function CustomModal({ modal }: { modal: ModalState }) {
  const component = modal?.props?.component;
  const allowOverflow = Boolean(modal?.props?.allowOverflow);
  const hideCloseButton = Boolean(modal?.props?.hideCloseButton);
  const hideBackButton = Boolean(modal?.props?.hideBackButton);
  const hideHeader = Boolean(modal?.props?.hideHeader);
  return (
    <StackModalShell
      modal={modal}
      title={modal.title}
      subtitle={modal.subtitle}
      maxWidthClass="max-w-[720px]"
      bodyClassName="p-6"
      panelClassName="h-auto self-center"
      allowOverflow={allowOverflow}
      hideCloseButton={hideCloseButton}
      hideBackButton={hideBackButton}
      hideHeader={hideHeader}
    >
      {component}
    </StackModalShell>
  );
}

export default CustomModal;

