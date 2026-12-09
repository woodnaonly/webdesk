export const DEFAULT_FIREFOX_GECKO_ID: string;
export const DEFAULT_FIREFOX_MIN_VERSION: string;
export const DEFAULT_FIREFOX_DATA_COLLECTION_PERMISSIONS: Readonly<{
  required: readonly string[];
  optional: readonly string[];
}>;
export function transformManifestForFirefox(
  chromeManifest: Record<string, unknown>,
  options?: {
    geckoId?: string;
    strictMinVersion?: string;
    dataCollectionPermissions?: {
      required: string[];
      optional?: string[];
    };
  },
): Record<string, unknown>;
export function buildFirefoxExtension(options?: {
  extensionDir?: string;
  distDir?: string;
  outDir?: string;
  geckoId?: string;
  strictMinVersion?: string;
  dataCollectionPermissions?: {
    required: string[];
    optional?: string[];
  };
}): {
  outDir: string;
  manifestPath: string;
  manifest: Record<string, unknown>;
};
