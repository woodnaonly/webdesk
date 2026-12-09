export const DEFAULT_DOS_EPOCH_UTC: Date;
export const ZIP32_MAX_ENTRIES: number;
export const ZIP32_MAX_UINT32: number;
export const ZIP32_MAX_NAME_BYTES: number;
export function resolveZipDate(sourceDateEpoch?: string | number | null): Date;
export function toDosDateTime(date: Date): { dosTime: number; dosDate: number };
export function shouldIgnoreDistFile(fileName: string): boolean;
export function shouldStoreUncompressed(filePath: string): boolean;
export function assertZip32Bounds(params: {
  entryCount?: number;
  localOffset?: number;
  centralDirSize?: number;
  nameByteLength?: number;
  compressedSize?: number;
  uncompressedSize?: number;
  entryName?: string;
  maxEntries?: number;
  maxUint32?: number;
  maxNameBytes?: number;
}): void;
export function collectDistFiles(dir: string, acc?: string[]): string[];
export function buildDeterministicZip(
  distDir: string,
  options?: {
    date?: Date;
    sourceDateEpoch?: string | number | null;
    maxEntries?: number;
    maxUint32?: number;
    maxNameBytes?: number;
  },
): {
  buffer: Buffer;
  entryNames: string[];
  dosTime: number;
  dosDate: number;
};
export function packExtension(options?: {
  extensionDir?: string;
  repoRootDir?: string;
  distDir?: string;
  releaseDir?: string;
  outZipPath?: string;
  target?: 'chrome' | 'firefox';
  date?: Date;
  sourceDateEpoch?: string | number | null;
  skipVerify?: boolean;
  expectedOfficialServerUrl?: string;
  maxEntries?: number;
  maxUint32?: number;
  maxNameBytes?: number;
}): {
  buffer: Buffer;
  entryNames: string[];
  dosTime: number;
  dosDate: number;
  outZipPath: string;
  version: string;
};
