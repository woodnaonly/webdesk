import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { enUS } from '../src/i18n/en-US.ts';
import { zhCN } from '../src/i18n/zh-CN.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_SRC_DIR = path.resolve(__dirname, '../src');

function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(fullPath, acc);
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !fullPath.endsWith(`${path.sep}zh-CN.ts`) &&
      !fullPath.endsWith(`${path.sep}en-US.ts`)
    ) {
      acc.push(fullPath);
    }
  }
  return acc;
}

function extractPlaceholders(template: string): string[] {
  return Array.from(new Set([...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))).sort();
}

describe('i18n dictionary integrity & dead-key guard', () => {
  it('keeps zh-CN.ts and en-US.ts keys 100% aligned with non-empty strings', () => {
    const zhKeys = Object.keys(zhCN).sort();
    const enKeys = Object.keys(enUS).sort();

    assert.deepEqual(enKeys, zhKeys, 'zh-CN.ts and en-US.ts must have identical key sets');
    assert.ok(zhKeys.length > 0, 'i18n dictionary must not be empty');

    for (const key of zhKeys as Array<keyof typeof zhCN>) {
      assert.ok(zhCN[key].trim().length > 0, `zh-CN key "${key}" must be non-empty`);
      assert.ok(enUS[key].trim().length > 0, `en-US key "${key}" must be non-empty`);
    }
  });

  it('keeps {var} interpolation placeholders 100% consistent between zh-CN.ts and en-US.ts', () => {
    for (const key of Object.keys(zhCN) as Array<keyof typeof zhCN>) {
      const zhVars = extractPlaceholders(zhCN[key]);
      const enVars = extractPlaceholders(enUS[key]);
      assert.deepEqual(
        enVars,
        zhVars,
        `Placeholder mismatch for i18n key "${key}": zh=[${zhVars.join(', ')}], en=[${enVars.join(', ')}]`,
      );
    }
  });

  it('contains zero unused dead keys across frontend/src', () => {
    const sourceFiles = collectSourceFiles(FRONTEND_SRC_DIR);
    const combinedSource = sourceFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');

    const deadKeys = Object.keys(zhCN).filter(
      (key) => !combinedSource.includes(`'${key}'`) && !combinedSource.includes(`"${key}"`),
    );

    assert.deepEqual(
      deadKeys,
      [],
      `Found unused i18n dead keys in zh-CN.ts / en-US.ts: ${deadKeys.join(', ')}`,
    );
  });

  it('routes interactive accent Tailwind classes through var(--p-c) instead of hardcoded #1890ff', () => {
    const componentsDir = path.join(FRONTEND_SRC_DIR, 'components');
    const componentFiles = collectSourceFiles(componentsDir);
    const offenders: string[] = [];

    for (const file of componentFiles) {
      const content = fs.readFileSync(file, 'utf8');
      if (content.includes('[#1890ff]') || content.includes('hover:bg-[#1677ff]')) {
        offenders.push(path.relative(FRONTEND_SRC_DIR, file));
      }
    }

    assert.deepEqual(
      offenders,
      [],
      `Interactive accent classes must use var(--p-c): ${offenders.join(', ')}`,
    );
  });
});
