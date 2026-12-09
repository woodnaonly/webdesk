import type React from 'react';
import { Suspense } from 'react';
import { ModalErrorBoundary, lazyWithRetry } from '@/components/ErrorBoundary';
import { ModalSuspenseFallback } from '@/components/modals/ModalSuspenseFallback';
import { useModalStore } from '@/store/useModalStore';

const AiChatModal = lazyWithRetry(() =>
  import('./AiChatModal').then((m) => ({ default: m.AiChatModal })),
);
const JsonFormatterModal = lazyWithRetry(() =>
  import('./JsonFormatterModal').then((m) => ({ default: m.JsonFormatterModal })),
);
const QrCodeModal = lazyWithRetry(() =>
  import('./QrCodeModal').then((m) => ({ default: m.QrCodeModal })),
);

const TOOL_MODAL_NAMES: Record<'jsonTool' | 'qrTool' | 'aiChat', string> = {
  jsonTool: 'JSON 格式化工具',
  qrTool: '二维码生成工具',
  aiChat: 'AI 助手',
};

export const ToolsHost: React.FC = () => {
  const activeModal = useModalStore((s) => s.activeModal);
  const closeModal = useModalStore((s) => s.closeModal);

  if (activeModal !== 'jsonTool' && activeModal !== 'qrTool' && activeModal !== 'aiChat') {
    return null;
  }

  return (
    <ModalErrorBoundary
      modalKey={activeModal}
      modalName={TOOL_MODAL_NAMES[activeModal]}
      onClose={closeModal}
    >
      <Suspense fallback={<ModalSuspenseFallback />}>
        {activeModal === 'jsonTool' && <JsonFormatterModal onClose={closeModal} />}
        {activeModal === 'qrTool' && <QrCodeModal onClose={closeModal} />}
        {activeModal === 'aiChat' && <AiChatModal onClose={closeModal} />}
      </Suspense>
    </ModalErrorBoundary>
  );
};
