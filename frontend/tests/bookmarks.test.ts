import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_SINGLE_DATA_ICON_BYTES,
  MAX_TOTAL_DATA_ICONS_BYTES,
  exportConfigToJson,
  exportToNetscapeBookmarks,
  parseConfigFromJson,
  parseNetscapeBookmarks,
  sanitizeTodoItems,
} from '../src/utils/bookmarks.ts';
import type { DesktopPage } from '../src/types/index.ts';

const VALID_PNG_ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('bookmarks Netscape HTML & JSON config import/export', () => {
  it('parses Netscape HTML bookmarks, unwraps root toolbar, flattens nested folders, and filters unsafe schemes', () => {
    const sampleHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
    <!-- Comment with <DT><A HREF="https://ignored.example.com">Ignored</A> -->
    <META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
    <TITLE>Bookmarks</TITLE>
    <H1>Bookmarks</H1>
    <DL><p>
      <DT><H3 ADD_DATE="1700000000" PERSONAL_TOOLBAR_FOLDER="true">书签栏</H3>
      <DL><p>
        <DT><A HREF="https://github.com/?tab=repos&amp;sort=stars" ICON="${VALID_PNG_ICON}">GitHub &amp; OpenSource</A>
        <DT><A HREF="javascript:alert('xss')">Bookmarklet XSS</A>
        <DT><H3 ADD_DATE="1700000001">研发 &lt;Rust/FE&gt;</H3>
        <DL><p>
          <DT><A HREF="https://www.rust-lang.org" ICON="data:image/svg+xml;base64,PHN2Zy8+">Rust 官网</A>
          <DT><H3>嵌套前端子目录</H3>
          <DL><p>
            <DT><A HREF="https://react.dev">React Docs</A>
            <DT><A HREF="vbscript:msgbox(1)">Bad VBScript</A>
          </DL><p>
        </DL><p>
      </DL><p>
      <DT><A HREF="https://news.ycombinator.com">Hacker News</A>
    </DL><p>`;

    const items = parseNetscapeBookmarks(sampleHtml);
    assert.equal(items.length, 3);

    // 1. Unwrapped direct link from 书签栏 with entity-decoded URL & title and safe raster data icon
    assert.equal(items[0].type, 'link');
    assert.equal(items[0].name, 'GitHub & OpenSource');
    assert.equal(items[0].url, 'https://github.com/?tab=repos&sort=stars');
    assert.equal(items[0].icon, VALID_PNG_ICON);

    // 2. Folder with flattened nested children & fallback favicon when SVG data icon was blocked
    assert.equal(items[1].type, 'folder');
    assert.equal(items[1].name, '研发 <Rust/FE>');
    assert.equal(items[1].children?.length, 2);
    assert.equal(items[1].children?.[0].name, 'Rust 官网');
    assert.equal(items[1].children?.[0].url, 'https://www.rust-lang.org');
    assert.equal(items[1].children?.[0].icon, 'https://www.rust-lang.org/favicon.ico');
    assert.equal(items[1].children?.[1].name, 'React Docs');
    assert.equal(items[1].children?.[1].url, 'https://react.dev');

    // 3. Top-level link outside 书签栏
    assert.equal(items[2].type, 'link');
    assert.equal(items[2].name, 'Hacker News');
    assert.equal(items[2].url, 'https://news.ycombinator.com');
  });

  it('escapes special HTML characters in exportToNetscapeBookmarks and round-trips cleanly', () => {
    const pages: DesktopPage[] = [
      {
        id: 'page-1',
        name: '工作台 <Main> & "Dev"',
        items: [
          {
            id: 'item-1',
            type: 'link',
            name: 'A & B <Test> "Quote"',
            size: '1x1',
            url: 'https://example.com/search?q=1&lang=zh',
            icon: 'https://example.com/icon.png?v="1"',
          },
          {
            id: 'folder-1',
            type: 'folder',
            name: '前端 & <UI>',
            size: '1x1',
            children: [
              {
                id: 'child-1',
                type: 'link',
                name: 'Vite "Next"',
                size: '1x1',
                url: 'https://vite.dev',
              },
            ],
          },
        ],
      },
    ];

    const html = exportToNetscapeBookmarks(pages);
    assert.ok(html.includes('工作台 &lt;Main&gt; &amp; &quot;Dev&quot;'));
    assert.ok(html.includes('HREF="https://example.com/search?q=1&amp;lang=zh"'));
    assert.ok(html.includes('A &amp; B &lt;Test&gt; &quot;Quote&quot;'));
    assert.ok(!html.includes('<Main>'));

    // Round-trip back through parser (each exported page is a top-level folder)
    const reparsed = parseNetscapeBookmarks(html);
    assert.equal(reparsed.length, 1);
    assert.equal(reparsed[0].type, 'folder');
    assert.equal(reparsed[0].name, '工作台 <Main> & "Dev"');
    assert.equal(reparsed[0].children?.length, 2);
    assert.equal(reparsed[0].children?.[0].name, 'A & B <Test> "Quote"');
    assert.equal(reparsed[0].children?.[0].url, 'https://example.com/search?q=1&lang=zh');
    assert.equal(reparsed[0].children?.[1].url, 'https://vite.dev');
  });

  it('sanitizes dangerous protocols during JSON config import while preserving valid items', () => {
    const maliciousJson = JSON.stringify({
      schema: 'webdesk-config-v1',
      config: {
        pages: [
          {
            id: 'p1',
            name: '主页',
            items: [
              {
                id: 'good-link',
                type: 'link',
                name: 'MDN',
                size: '1x1',
                url: 'https://developer.mozilla.org',
                icon: VALID_PNG_ICON,
              },
              {
                id: 'evil-link',
                type: 'link',
                name: 'XSS',
                size: '1x1',
                url: 'javascript:alert(document.domain)',
              },
              {
                id: 'mixed-folder',
                type: 'folder',
                name: '资料',
                size: '1x1',
                children: [
                  {
                    id: 'bad-child',
                    type: 'link',
                    name: 'Bad Child',
                    size: '1x1',
                    url: 'data:text/html,<script>alert(1)</script>',
                  },
                  {
                    id: 'good-child',
                    type: 'link',
                    name: 'Good Child',
                    size: '1x1',
                    url: 'https://tokio.rs',
                    icon: 'data:image/svg+xml;base64,PHN2Zy8+',
                  },
                ],
              },
            ],
          },
        ],
        dock: [
          {
            id: 'dock-good',
            type: 'link',
            name: 'Cloudflare',
            url: 'https://cloudflare.com',
          },
          {
            id: 'dock-evil',
            type: 'link',
            name: 'Evil Dock',
            url: 'vbscript:Execute("MsgBox 1")',
          },
        ],
        searchEngines: [
          {
            id: 'eng-evil',
            name: 'Evil Search',
            url: 'javascript:alert("{query}")',
            enabled: true,
          },
          {
            id: 'eng-good',
            name: 'DuckDuckGo',
            url: 'https://duckduckgo.com/?q={query}',
            enabled: true,
          },
        ],
        settings: {
          wallpaper: {
            type: 'gradient',
            value: 'linear-gradient(red, blue); background-image: url(javascript:alert(1))',
            blur: 4,
            maskOpacity: 0.2,
            autoRotateBing: false,
          },
        },
        favoriteWallpapers: ['curated-01', '/uploads/wall.webp', 'javascript:alert(1)'],
      },
    });

    const parsed = parseConfigFromJson(maliciousJson);

    // Evil top-level link stripped; good link & folder remain
    assert.equal(parsed.pages[0].items.length, 2);
    assert.equal(parsed.pages[0].items[0].id, 'good-link');
    assert.equal(parsed.pages[0].items[0].icon, VALID_PNG_ICON);

    // Folder bad child stripped; good child kept but its SVG data icon stripped
    const folder = parsed.pages[0].items[1];
    assert.equal(folder.children?.length, 1);
    assert.equal(folder.children?.[0].id, 'good-child');
    assert.equal(folder.children?.[0].icon, undefined);

    // Evil dock link stripped
    assert.equal(parsed.dock.length, 1);
    assert.equal(parsed.dock[0].id, 'dock-good');

    // Evil search engine stripped
    assert.equal(parsed.searchEngines.length, 1);
    assert.equal(parsed.searchEngines[0].id, 'eng-good');

    // Injected CSS url(...) in gradient rejected -> rolled back to safe default wallpaper
    assert.ok(!parsed.settings.wallpaper.value.includes('javascript:'));

    // Malicious favorite wallpaper stripped
    assert.deepEqual(parsed.favoriteWallpapers, ['curated-01', '/uploads/wall.webp']);

    // Verify exportConfigToJson envelope round-trips
    const exported = exportConfigToJson(parsed);
    const roundTripped = parseConfigFromJson(exported);
    assert.equal(roundTripped.pages[0].items.length, 2);
  });

  it('normalizes dirty widgetData.todos elements via sanitizeTodoItems without crashing', () => {
    const dirtyTodos: unknown = [
      null,
      undefined,
      42,
      'raw-string',
      ['array-entry'],
      { id: 'empty-text', text: '   ', done: false },
      { id: 999, text: '  修复待办白屏  ', done: 'true', priority: 'invalid-prio', createdAt: '' },
      {
        id: 'todo-valid',
        text: '正常高优任务',
        done: true,
        priority: 'high',
        createdAt: '2026-12-08T00:00:00Z',
      },
    ];

    const cleaned = sanitizeTodoItems(dirtyTodos);
    assert.equal(cleaned.length, 2);

    assert.equal(typeof cleaned[0].id, 'string');
    assert.ok(cleaned[0].id.length > 0);
    assert.equal(cleaned[0].text, '修复待办白屏');
    assert.equal(cleaned[0].done, false);
    assert.equal(cleaned[0].priority, 'medium');
    assert.equal(typeof cleaned[0].createdAt, 'string');

    assert.equal(cleaned[1].id, 'todo-valid');
    assert.equal(cleaned[1].text, '正常高优任务');
    assert.equal(cleaned[1].done, true);
    assert.equal(cleaned[1].priority, 'high');

    // Non-array falls back cleanly
    const fallback = sanitizeTodoItems({ broken: true }, [cleaned[1]]);
    assert.equal(fallback.length, 1);
    assert.equal(fallback[0].id, 'todo-valid');

    // Also verify parseConfigFromJson applies sanitizeTodoItems end-to-end
    const imported = parseConfigFromJson(
      JSON.stringify({
        widgetData: {
          todos: dirtyTodos,
        },
      }),
    );
    assert.equal(imported.widgetData.todos.length, 2);
    assert.equal(imported.widgetData.todos[0].text, '修复待办白屏');
    assert.equal(imported.widgetData.todos[1].priority, 'high');
  });

  it('downgrades oversized or over-budget data:image/* icons to getFaviconUrl during Netscape HTML import', () => {
    const oversizedIcon = `data:image/png;base64,${'A'.repeat(MAX_SINGLE_DATA_ICON_BYTES + 128)}`;
    const mediumPayloadSize = Math.min(MAX_SINGLE_DATA_ICON_BYTES - 100, 3800);
    const mediumIcon = `data:image/png;base64,${'B'.repeat(mediumPayloadSize)}`;

    // 1. Single icon exceeding 4KB falls back to origin favicon
    const singleOverflowHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
      <DL><p>
        <DT><A HREF="https://small-icon.example.com/app" ICON="${VALID_PNG_ICON}">Small Icon</A>
        <DT><A HREF="https://huge-icon.example.com/app" ICON="${oversizedIcon}">Huge Icon</A>
      </DL><p>`;
    const parsedSingle = parseNetscapeBookmarks(singleOverflowHtml);
    assert.equal(parsedSingle.length, 2);
    assert.equal(parsedSingle[0].icon, VALID_PNG_ICON);
    assert.equal(parsedSingle[1].icon, 'https://huge-icon.example.com/favicon.ico');

    // 2. Cumulative data:image/* icons exceeding total budget fall back for overflow entries
    const countToExceedBudget = Math.ceil(MAX_TOTAL_DATA_ICONS_BYTES / mediumIcon.length) + 5;
    const bulkRows = Array.from(
      { length: countToExceedBudget },
      (_, idx) =>
        `<DT><A HREF="https://site-${idx}.example.com" ICON="${mediumIcon}">Site ${idx}</A>`,
    ).join('\n');
    const parsedBulk = parseNetscapeBookmarks(
      `<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p>${bulkRows}</DL><p>`,
    );
    assert.equal(parsedBulk.length, countToExceedBudget);

    let preservedCount = 0;
    let totalPreservedChars = 0;
    let downgradedCount = 0;
    for (const [idx, item] of parsedBulk.entries()) {
      if (item.icon?.startsWith('data:image/')) {
        preservedCount += 1;
        totalPreservedChars += item.icon.length;
      } else {
        downgradedCount += 1;
        assert.equal(item.icon, `https://site-${idx}.example.com/favicon.ico`);
      }
    }
    assert.ok(preservedCount > 0, 'Earlier icons within cumulative budget should be preserved');
    assert.ok(
      downgradedCount > 0,
      'Icons exceeding cumulative budget must downgrade to favicon URL',
    );
    assert.ok(
      totalPreservedChars <= MAX_TOTAL_DATA_ICONS_BYTES,
      'Total preserved data:image/* size must stay within budget',
    );
  });
});
