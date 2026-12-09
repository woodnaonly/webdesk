export const DEFAULT_FIREFOX_GECKO_ID: string;
export const DEFAULT_FIREFOX_MIN_VERSION: string;
export function transformManifestForFirefox(
  chromeManifest: Record<string, unknown>,
  options?: { geckoId?: string; strictMinVersion?: string },
): Record<string, unknown>;
export function buildFirefoxExtension(options?: {
  extensionDir?: string;
  distDir?: string;
  outDir?: string;
  geckoId?: string;
  strictMinVersion?: string;
}): {
  outDir: string;
  manifestPath: string;
  manifest: Record<string, unknown>;
};
