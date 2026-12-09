import type { BoundUserId } from '../utils/accountStorage.ts';

export interface AiStoreBridgeActions {
  boundUserId: BoundUserId | null;
  bindAccount: (userId: BoundUserId | null) => void;
  loadCloudSettings: () => Promise<unknown>;
  resetOnLogout: (options?: { purgeAccountData?: boolean }) => void;
}

export interface AiStoreBridgeHandle {
  getState: () => AiStoreBridgeActions;
}

let registeredAiStore: AiStoreBridgeHandle | null = null;

export function registerAiStoreInstance(store: AiStoreBridgeHandle): void {
  registeredAiStore = store;
}

export function getRegisteredAiStore(): AiStoreBridgeHandle | null {
  return registeredAiStore;
}
