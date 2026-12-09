export function readDefaultOfficialServerUrl(repoRootDir?: string): string | null;
export function verifyManifestVersionSync(
  manifest: { version?: unknown; version_name?: unknown } | null | undefined,
  rawPkgVersion: unknown,
): string[];
export function scanHtmlForForbiddenScripts(
  html: string,
  label: string,
): { errors: string[]; localScriptSrcs: string[] };
export function scanHtmlForInlineEventHandlers(html: string, label: string): string[];
export function scanHtmlForLinkAssets(
  html: string,
  label: string,
): { errors: string[]; localLinkHrefs: Array<{ rel: string; href: string }> };
export function verifyExtensionManifest(options?: {
  extensionDir?: string;
  repoRootDir?: string;
  distDir?: string;
  verifyDist?: boolean;
  target?: 'chrome' | 'firefox';
  expectedOfficialServerUrl?: string;
}): {
  ok: boolean;
  errors: string[];
  targetManifestPath: string;
  manifest: Record<string, unknown> | null;
  permissions?: string[];
  optionalPermissions?: string[];
  verifiedDistFilesCount: number;
};
