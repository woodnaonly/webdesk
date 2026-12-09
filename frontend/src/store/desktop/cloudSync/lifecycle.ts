export interface LifecycleListenerCallbacks {
  onOffline: () => void;
  onOnline: () => void;
  onPageHide: () => void;
  onStorage: (event: StorageEvent) => void;
  onDocumentVisible: () => void;
}

interface BoundLifecycleTargets {
  win: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  doc: Pick<Document, 'addEventListener' | 'removeEventListener'> | null;
  onOffline: () => void;
  onOnline: () => void;
  onPageHide: () => void;
  onStorage: (event: StorageEvent) => void;
  onVisibilityChange: () => void;
}

let lifecycleListenersBound = false;
let boundLifecycleTargets: BoundLifecycleTargets | null = null;

export function bindLifecycleListeners(callbacks: LifecycleListenerCallbacks): void {
  if (typeof window === 'undefined') return;
  if (lifecycleListenersBound) {
    if (boundLifecycleTargets && boundLifecycleTargets.win === window) {
      return;
    }
    unbindLifecycleListeners();
  }
  lifecycleListenersBound = true;

  const onOffline = () => {
    callbacks.onOffline();
  };
  const onOnline = () => {
    callbacks.onOnline();
  };
  const onPageHide = () => {
    callbacks.onPageHide();
  };
  const onStorage = (event: StorageEvent) => {
    callbacks.onStorage(event);
  };
  const onVisibilityChange = () => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      callbacks.onPageHide();
    } else if (document.visibilityState === 'visible') {
      callbacks.onDocumentVisible();
    }
  };

  const win = window;
  const doc = typeof document !== 'undefined' ? document : null;

  win.addEventListener('offline', onOffline);
  win.addEventListener('online', onOnline);
  win.addEventListener('pagehide', onPageHide);
  win.addEventListener('storage', onStorage);
  if (doc) {
    doc.addEventListener('visibilitychange', onVisibilityChange);
  }

  boundLifecycleTargets = {
    win,
    doc,
    onOffline,
    onOnline,
    onPageHide,
    onStorage,
    onVisibilityChange,
  };
}

export function unbindLifecycleListeners(): void {
  if (!lifecycleListenersBound) return;
  lifecycleListenersBound = false;

  if (boundLifecycleTargets) {
    const { win, doc, onOffline, onOnline, onPageHide, onStorage, onVisibilityChange } =
      boundLifecycleTargets;
    win.removeEventListener('offline', onOffline);
    win.removeEventListener('online', onOnline);
    win.removeEventListener('pagehide', onPageHide);
    win.removeEventListener('storage', onStorage);
    if (doc) {
      doc.removeEventListener('visibilitychange', onVisibilityChange);
    }
    boundLifecycleTargets = null;
  }
}
