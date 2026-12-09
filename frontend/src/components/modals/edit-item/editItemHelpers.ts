import type { DesktopItem, TileShellStyle } from '@/types';

export const DEFAULT_SHELL_VALUES: Record<string, unknown> = {
  glass: true,
  frameless: false,
  opacity: 0.9,
  borderRadius: 18,
  bgTint: '',
};

export function shellToFormValues(shell?: TileShellStyle): Record<string, unknown> {
  return {
    glass: shell?.glass ?? DEFAULT_SHELL_VALUES.glass,
    frameless: shell?.frameless ?? DEFAULT_SHELL_VALUES.frameless,
    opacity: shell?.opacity ?? DEFAULT_SHELL_VALUES.opacity,
    borderRadius: shell?.borderRadius ?? DEFAULT_SHELL_VALUES.borderRadius,
    bgTint: shell?.bgTint ?? DEFAULT_SHELL_VALUES.bgTint,
  };
}

export function buildTileShellPatch(
  enabled: boolean,
  values: Record<string, unknown>,
): TileShellStyle | undefined {
  if (!enabled) return undefined;
  const opacity =
    typeof values.opacity === 'number' && Number.isFinite(values.opacity)
      ? Math.max(0.05, Math.min(1, Number(values.opacity.toFixed(2))))
      : 0.9;
  const borderRadius =
    typeof values.borderRadius === 'number' && Number.isFinite(values.borderRadius)
      ? Math.max(0, Math.min(64, Math.round(values.borderRadius)))
      : 18;
  const glass = Boolean(values.glass);
  const frameless = Boolean(values.frameless);
  const bgTint =
    typeof values.bgTint === 'string' && values.bgTint.trim() ? values.bgTint.trim() : undefined;

  return {
    opacity,
    borderRadius,
    glass,
    frameless,
    ...(bgTint ? { bgTint } : {}),
  };
}

export function findLatestItem(
  pages: ReadonlyArray<{ items: DesktopItem[] }>,
  targetId: string,
  fallback: DesktopItem,
): DesktopItem {
  for (const page of pages) {
    for (const item of page.items) {
      if (item.id === targetId) return item;
      if (item.type === 'folder' && item.children) {
        const child = item.children.find((c) => c.id === targetId);
        if (child) return child;
      }
    }
  }
  return fallback;
}
