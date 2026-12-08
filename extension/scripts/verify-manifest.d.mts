export function readDefaultOfficialServerUrl(repoRootDir?: string): string | null;
export function scanHtmlForForbiddenScripts(
  html: string,
  label: string,
): { errors: string[]; localScriptSrcs: string[] };
export function verifyExtensionManifest(options?: {
  extensionDir?: string;
  repoRootDir?: string;
  distDir?: string;
  verifyDist?: boolean;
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
