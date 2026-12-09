export const ICON_SIZES: number[];
export const PNG_SIGNATURE: Buffer;
export function validatePngBuffer(
  buffer: Buffer | Uint8Array,
  expectedSize?: number,
):
  | { ok: true; width: number; height: number; bitDepth: number; colorType: number }
  | { ok: false; error: string };
export function validatePngFile(
  filePath: string,
  expectedSize?: number,
):
  | { ok: true; width: number; height: number; bitDepth: number; colorType: number }
  | { ok: false; error: string };
export function encodePng(width: number, height: number, rgba: Buffer): Buffer;
export function renderIcon(size: number): Buffer;
export function allTargetIconsExist(outputDir?: string, sizes?: number[]): boolean;
export function generateIcons(options?: {
  outputDir?: string;
  sizes?: number[];
  force?: boolean;
  silent?: boolean;
}): { skipped: boolean; files: string[] };
