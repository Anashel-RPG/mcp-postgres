import React from 'react';
import type { ModalState } from '../../context/ModalContext';
import { TableModal } from '../TableModal';
import { ToolDebugModal } from '../ToolDebugModal';
import { CustomModal } from '../CustomModal';

// Chat-only app: keep only the Table modal (used for expanding large markdown tables).
export const MODAL_REGISTRY: Partial<Record<string, React.ComponentType<{ modal: ModalState }>>> = {
  table: TableModal,
  'tool-debug': ToolDebugModal,
  custom: CustomModal,
};


