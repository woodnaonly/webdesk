#!/usr/bin/env node
/**
 * Synchronizes or verifies `frontend/src/data/bootPresets.ts` against the single source of truth
 * `docs/presets.json`, keeping cold-boot defaults strictly free of the heavy 161-link navigation
 * directory and wallpaper gallery chunks.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..');

const DEFAULT_PRESETS_PATH = path.join(rootDir, 'docs', 'presets.json');
const DEFAULT_TARGET_PATH = path.join(rootDir, 'frontend', 'src', 'data', 'bootPresets.ts');

const BOOT_KEYS = [
  'searchEngines',
  'defaultDesktopPages',
  'defaultDock',
  'defaultSettings',
  'defaultWidgetData',
];

const BOOT_PRESETS_HEADER = `/**
 * Lightweight cold-boot desktop defaults extracted from docs/presets.json.
 * Kept strictly free of the heavy 161-link navigation directory & wallpaper gallery
 * so Vite never emits a blocking <link rel="modulepreload"> for presets-data on first paint.
 * Parity with docs/presets.json is enforced by unit tests in frontend/tests/.
 */
import type { SearchEngine, UserSettings } from '../types/index.ts';

export interface RawBootPresetItem {
  id: string;
  type: string;
  name: string;
  size: string;
  url?: string;
  icon?: string;
  iconText?: string;
  bgColor?: string;
  description?: string;
  children?: RawBootPresetItem[];
  widgetType?: string;
  action?: string;
  config?: unknown;
  shell?: unknown;
}

export interface RawBootPresetPage {
  id: string;
  name: string;
  pinned?: boolean;
  items: RawBootPresetItem[];
}

export interface RawBootDockItem {
  id: string;
  type: string;
  name: string;
  url?: string;
  icon?: string;
  iconText?: string;
  bgColor?: string;
  action?: string;
}

export interface RawBootTodoItem {
  id: string;
  text: string;
  done: boolean;
  priority?: string;
  createdAt: string;
}

export interface RawBootNoteItem {
  id: string;
  title: string;
  content: string;
  color?: string;
  theme?: string;
  updatedAt: string;
}

export interface RawBootWidgetData {
  todos: RawBootTodoItem[];
  notes: RawBootNoteItem[];
  weatherCity: string;
  weatherCoords?: {
    lat: number;
    lon: number;
  };
  pomodoro: {
    focusMinutes: number;
    shortBreakMinutes: number;
    longBreakMinutes: number;
    completedCount: number;
  };
}

export type RawBootSettings = Omit<UserSettings, "wallpaper" | "layout"> & {
  wallpaper: Omit<UserSettings["wallpaper"], "type"> & { type: string };
  layout: Omit<UserSettings["layout"], "mode" | "theme"> & { mode: string; theme: string };
};

export interface BootPresetsSource {
  searchEngines: SearchEngine[];
  defaultDesktopPages: RawBootPresetPage[];
  defaultDock: RawBootDockItem[];
  defaultSettings: RawBootSettings;
  defaultWidgetData: RawBootWidgetData;
}

export const BOOT_PRESETS: BootPresetsSource = `;

function printHelp() {
  console.log(`WebDesk Cold-Boot Presets Synchronizer & Verifier

Usage:
  node scripts/sync-boot-presets.mjs [--check] [--help]

Options:
  --check     Read-only verification mode: exit 0 if frontend/src/data/bootPresets.ts
              matches docs/presets.json, or exit 1 without modifying any files.
  -h, --help  Show this help message and exit.`);
}

export function buildBootPresetsSource(presetsJsonText) {
  const parsed = JSON.parse(presetsJsonText);
  const subset = {};

  for (const key of BOOT_KEYS) {
    if (!(key in parsed)) {
      throw new Error(`Missing required top-level key "${key}" in docs/presets.json`);
    }
    subset[key] = parsed[key];
  }

  return `${BOOT_PRESETS_HEADER}${JSON.stringify(subset, null, 2)};\n`;
}

function findFirstDiffLine(expectedText, actualText) {
  const expLines = expectedText.split('\n');
  const actLines = actualText.split('\n');
  const maxLines = Math.max(expLines.length, actLines.length);
  for (let i = 0; i < maxLines; i += 1) {
    if (expLines[i] !== actLines[i]) {
      return {
        line: i + 1,
        expected: expLines[i] ?? '<EOF>',
        actual: actLines[i] ?? '<EOF>',
      };
    }
  }
  return null;
}

function runMain() {
  const args = new Set(process.argv.slice(2));
  if (args.has('-h') || args.has('--help')) {
    printHelp();
    return;
  }

  for (const arg of args) {
    if (arg !== '--check') {
      console.error(
        `[sync-boot-presets] ERROR: Unknown argument "${arg}" (pass --help for usage).`,
      );
      process.exit(1);
    }
  }

  if (!fs.existsSync(DEFAULT_PRESETS_PATH)) {
    console.error(`[sync-boot-presets] ERROR: Missing ${DEFAULT_PRESETS_PATH}`);
    process.exit(1);
  }

  const presetsRaw = fs.readFileSync(DEFAULT_PRESETS_PATH, 'utf8');
  const expectedTs = buildBootPresetsSource(presetsRaw);

  if (args.has('--check')) {
    if (!fs.existsSync(DEFAULT_TARGET_PATH)) {
      console.error(
        `[sync-boot-presets] FAILED: Target file missing at ${path.relative(rootDir, DEFAULT_TARGET_PATH)}`,
      );
      process.exit(1);
    }

    const actualRaw = fs.readFileSync(DEFAULT_TARGET_PATH, 'utf8').replace(/\r\n/g, '\n');
    if (actualRaw !== expectedTs) {
      const diff = findFirstDiffLine(expectedTs, actualRaw);
      console.error(
        `[sync-boot-presets] FAILED: frontend/src/data/bootPresets.ts is out of sync with docs/presets.json` +
          (diff ? ` (first difference at line ${diff.line})` : '') +
          '.',
      );
      if (diff) {
        console.error(`  Expected: ${diff.expected}`);
        console.error(`  Actual  : ${diff.actual}`);
      }
      console.error('  Run "node scripts/sync-boot-presets.mjs" to regenerate.');
      process.exit(1);
    }

    console.log(
      '[sync-boot-presets] OK — frontend/src/data/bootPresets.ts is strictly in sync with docs/presets.json.',
    );
    return;
  }

  fs.mkdirSync(path.dirname(DEFAULT_TARGET_PATH), { recursive: true });
  fs.writeFileSync(DEFAULT_TARGET_PATH, expectedTs, 'utf8');
  console.log(
    `[sync-boot-presets] OK — Generated ${path.relative(rootDir, DEFAULT_TARGET_PATH)} from docs/presets.json (${Buffer.byteLength(expectedTs, 'utf8')} bytes).`,
  );
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runMain();
}
