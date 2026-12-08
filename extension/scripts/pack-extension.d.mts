export const DEFAULT_DOS_EPOCH_UTC: Date;
export function resolveZipDate(sourceDateEpoch?: string | number | null): Date;
export function toDosDateTime(date: Date): { dosTime: number; dosDate: number };
export function shouldIgnoreDistFile(fileName: string): boolean;
export function shouldStoreUncompressed(filePath: string): boolean;
export function collectDistFiles(dir: string, acc?: string[]): string[];
export function buildDeterministicZip(
  distDir: string,
  options?: { date?: Date; sourceDateEpoch?: string | number | null },
): {
  buffer: Buffer;
  entryNames: string[];
  dosTime: number;
  dosDate: number;
};
export function packExtension(options?: {
  extensionDir?: string;
  distDir?: string;
  releaseDir?: string;
  outZipPath?: string;
  date?: Date;
  sourceDateEpoch?: string | number | null;
}): {
  buffer: Buffer;
  entryNames: string[];
  dosTime: number;
  dosDate: number;
  outZipPath: string;
  version: string;
};
