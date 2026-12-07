import React from 'react';
import { useModalStore } from '@/store/useModalStore';
import { AiChatModal } from './AiChatModal';
import { JsonFormatterModal } from './JsonFormatterModal';
import { QrCodeModal } from './QrCodeModal';

export const ToolsHost: React.FC = () => {
  const activeModal = useModalStore((s) => s.activeModal);
  const closeModal = useModalStore((s) => s.closeModal);

  if (activeModal === 'jsonTool') {
    return <JsonFormatterModal onClose={closeModal} />;
  }

  if (activeModal === 'qrTool') {
    return <QrCodeModal onClose={closeModal} />;
  }

  if (activeModal === 'aiChat') {
    return <AiChatModal onClose={closeModal} />;
  }

  return null;
};
