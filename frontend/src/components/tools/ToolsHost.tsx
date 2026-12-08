import React, { Suspense, lazy } from 'react';
import { useModalStore } from '@/store/useModalStore';

const AiChatModal = lazy(() =>
  import('./AiChatModal').then((m) => ({ default: m.AiChatModal })),
);
const JsonFormatterModal = lazy(() =>
  import('./JsonFormatterModal').then((m) => ({ default: m.JsonFormatterModal })),
);
const QrCodeModal = lazy(() =>
  import('./QrCodeModal').then((m) => ({ default: m.QrCodeModal })),
);

export const ToolsHost: React.FC = () => {
  const activeModal = useModalStore((s) => s.activeModal);
  const closeModal = useModalStore((s) => s.closeModal);

  if (activeModal !== 'jsonTool' && activeModal !== 'qrTool' && activeModal !== 'aiChat') {
    return null;
  }

  return (
    <Suspense fallback={null}>
      {activeModal === 'jsonTool' && <JsonFormatterModal onClose={closeModal} />}
      {activeModal === 'qrTool' && <QrCodeModal onClose={closeModal} />}
      {activeModal === 'aiChat' && <AiChatModal onClose={closeModal} />}
    </Suspense>
  );
};
