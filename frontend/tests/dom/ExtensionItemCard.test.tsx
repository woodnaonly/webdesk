import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ExtensionItemCard } from '@/components/modals/extension-manager/ExtensionItemCard';
import { type ChromeExtensionInfo, isSafeExtensionIconUrl } from '@/utils/extensionOptionalApis';

function createMockExt(overrides: Partial<ChromeExtensionInfo> = {}): ChromeExtensionInfo {
  return {
    id: 'bpoadfkcbjbfhfodiogcnhhhpibjhbnh',
    name: '沉浸式翻译',
    description: '双语对照网页翻译插件',
    version: '1.35.4',
    enabled: true,
    mayDisable: true,
    iconUrl: 'chrome://extension-icon/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/128/0',
    isSelf: false,
    ...overrides,
  };
}

describe('ExtensionItemCard icon rendering & fallback', () => {
  it('renders chrome://extension-icon URLs, falls back cleanly on image error, and retries on URL change', () => {
    const baseProps = {
      isToggling: false,
      isUninstalling: false,
      confirmingUninstall: false,
      onRequestConfirmUninstall: vi.fn(),
      onCancelConfirmUninstall: vi.fn(),
      onConfirmUninstall: vi.fn(),
      onToggleEnabled: vi.fn(),
    };

    const { rerender, container } = render(
      <ExtensionItemCard ext={createMockExt()} {...baseProps} />,
    );

    const img = screen.getByRole('img', { name: '沉浸式翻译' }) as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(
      'chrome://extension-icon/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/128/0',
    );

    // If image fails to load, card removes the broken <img> and renders the Puzzle fallback SVG
    fireEvent.error(img);
    expect(screen.queryByRole('img', { name: '沉浸式翻译' })).toBeNull();
    expect(container.querySelector('svg[aria-hidden="true"]')).toBeTruthy();

    // Updating iconUrl to a new URL automatically retries rendering <img>
    rerender(
      <ExtensionItemCard
        ext={createMockExt({
          iconUrl: 'chrome://extension-icon/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/48/0',
        })}
        {...baseProps}
      />,
    );
    const retriedImg = screen.getByRole('img', { name: '沉浸式翻译' }) as HTMLImageElement;
    expect(retriedImg.getAttribute('src')).toBe(
      'chrome://extension-icon/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/48/0',
    );
  });

  it('rejects unsafe icon URLs and renders fallback icon instead', () => {
    expect(
      isSafeExtensionIconUrl('chrome://extension-icon/bpoadfkcbjbfhfodiogcnhhhpibjhbnh/128/0'),
    ).toBe(true);
    expect(isSafeExtensionIconUrl('moz-extension://1234-5678/icons/icon.png')).toBe(true);
    expect(isSafeExtensionIconUrl('chrome-extension://abcdefghijklmnop/icon.png')).toBe(true);
    expect(isSafeExtensionIconUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isSafeExtensionIconUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExtensionIconUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isSafeExtensionIconUrl('chrome://settings/icon.png')).toBe(false);

    render(
      <ExtensionItemCard
        ext={createMockExt({ iconUrl: 'javascript:alert(1)' })}
        isToggling={false}
        isUninstalling={false}
        confirmingUninstall={false}
        onRequestConfirmUninstall={vi.fn()}
        onCancelConfirmUninstall={vi.fn()}
        onConfirmUninstall={vi.fn()}
        onToggleEnabled={vi.fn()}
      />,
    );

    expect(screen.queryByRole('img', { name: '沉浸式翻译' })).toBeNull();
  });
});
