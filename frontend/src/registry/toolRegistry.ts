import { type ModalId, useModalStore } from '@/store/useModalStore';
import type { DesktopItem, DockItem, ItemSize, SettingsTabId, SystemAction } from '@/types';
import { createId } from '@/utils/layout';

export type ToolId =
  | 'settings'
  | 'wallpaper'
  | 'bookmarks'
  | 'extensions'
  | 'guide'
  | 'ai'
  | 'json'
  | 'qrcode'
  | 'translate';

export type ToolTriggerDescriptor =
  | {
      kind: 'modal';
      modalId: Exclude<ModalId, null>;
      settingsTab?: SettingsTabId;
    }
  | {
      kind: 'customEvent';
      eventName: string;
    };

export interface ToolRegistryEntry {
  id: ToolId;
  name: string;
  description: string;
  category: 'system' | 'utility';
  /** Search keywords, aliases & abbreviations for Omni-Search */
  keywords: readonly string[];
  /** Lucide icon identifier (decoupled from static .tsx component imports) */
  iconName: string;
  gradient: string;
  bgColor: string;
  iconText: string;
  itemType: 'system' | 'tool';
  /** Mapped `SystemAction` when backed by built-in `SYSTEM_ICON_MAP` */
  action?: SystemAction;
  trigger: ToolTriggerDescriptor;
  triggerAction: () => void;
  createDesktopItem: (size?: ItemSize) => DesktopItem;
  createDockItem: () => DockItem;
}

function invokeTrigger(trigger: ToolTriggerDescriptor): void {
  if (trigger.kind === 'modal') {
    useModalStore
      .getState()
      .openModal(
        trigger.modalId,
        trigger.settingsTab ? { settingsTab: trigger.settingsTab } : undefined,
      );
    return;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(trigger.eventName));
  }
}

function makeToolEntry(
  spec: Omit<ToolRegistryEntry, 'triggerAction' | 'createDesktopItem' | 'createDockItem'>,
): ToolRegistryEntry {
  const triggerAction = () => invokeTrigger(spec.trigger);

  return {
    ...spec,
    triggerAction,
    createDesktopItem: (size: ItemSize = '1x1'): DesktopItem => ({
      id: createId(`${spec.itemType}-${spec.id}`),
      type: spec.itemType,
      name: spec.name,
      size,
      description: spec.description,
      action: spec.action,
      iconText: spec.iconText,
      bgColor: spec.bgColor,
      config: { toolId: spec.id },
    }),
    createDockItem: (): DockItem => ({
      id: createId(`dock-${spec.id}`),
      type: spec.itemType,
      name: spec.name,
      action: spec.action,
      iconText: spec.iconText,
      bgColor: spec.bgColor,
    }),
  };
}

export const TOOL_REGISTRY: Record<ToolId, ToolRegistryEntry> = {
  settings: makeToolEntry({
    id: 'settings',
    name: '系统设置',
    description: '管理打开方式、搜索栏、图标网格、时钟、壁纸、布局、云备份与高级个性化',
    category: 'system',
    keywords: [
      '设置',
      '偏好',
      '配置',
      '系统设置',
      '备份',
      '主题',
      'settings',
      'preferences',
      'config',
    ],
    iconName: 'Settings',
    gradient: 'linear-gradient(145deg, #94a3b8 0%, #475569 100%)',
    bgColor: '#475569',
    iconText: '设置',
    itemType: 'system',
    action: 'settings',
    trigger: { kind: 'modal', modalId: 'settings' },
  }),

  wallpaper: makeToolEntry({
    id: 'wallpaper',
    name: '壁纸画廊',
    description: '切换必应每日 4K、精选壁纸、纯色渐变或上传本地高清壁纸',
    category: 'system',
    keywords: ['壁纸', '背景', '主题背景', '必应', '高清图', 'wallpaper', 'background', 'bing'],
    iconName: 'Image',
    gradient: 'linear-gradient(145deg, #f472b6 0%, #db2777 100%)',
    bgColor: '#db2777',
    iconText: '壁纸',
    itemType: 'system',
    action: 'wallpaper',
    trigger: { kind: 'modal', modalId: 'wallpaper' },
  }),

  bookmarks: makeToolEntry({
    id: 'bookmarks',
    name: '书签管理',
    description: '一键直读 Chrome 书签树、导入导出 HTML 书签与桌面配置 JSON',
    category: 'system',
    keywords: ['书签', '收藏夹', '导入', '导出', '备份', 'bookmarks', 'import', 'export'],
    iconName: 'Bookmark',
    gradient: 'linear-gradient(145deg, #fbbf24 0%, #ea580c 100%)',
    bgColor: '#ea580c',
    iconText: '书签',
    itemType: 'system',
    action: 'bookmarks',
    trigger: { kind: 'modal', modalId: 'bookmarks' },
  }),

  extensions: makeToolEntry({
    id: 'extensions',
    name: '扩展管理',
    description: '快速启停、搜索与管理当前浏览器已安装的 Chrome 扩展程序',
    category: 'system',
    keywords: ['扩展', '插件', '浏览器插件', 'Chrome扩展', 'extensions', 'plugins', 'addons'],
    iconName: 'Puzzle',
    gradient: 'linear-gradient(145deg, #a855f7 0%, #6d28d9 100%)',
    bgColor: '#7c3aed',
    iconText: '扩展',
    itemType: 'system',
    action: 'extensions',
    trigger: { kind: 'modal', modalId: 'extensions' },
  }),

  guide: makeToolEntry({
    id: 'guide',
    name: '使用指南',
    description: '查看快捷键速查表、手势技巧、云同步与伴侣扩展使用说明',
    category: 'system',
    keywords: ['指南', '帮助', '文档', '教程', '快捷键', 'guide', 'help', 'manual', 'shortcuts'],
    iconName: 'BookOpen',
    gradient: 'linear-gradient(145deg, #38bdf8 0%, #0284c7 100%)',
    bgColor: '#0284c7',
    iconText: '指南',
    itemType: 'system',
    action: 'guide',
    trigger: { kind: 'modal', modalId: 'guide' },
  }),

  ai: makeToolEntry({
    id: 'ai',
    name: 'AI 助手',
    description: '支持多会话流式对话与云端加密密钥同步的 AI 工作台',
    category: 'utility',
    keywords: ['AI', '助手', '对话', '大模型', 'ChatGPT', 'DeepSeek', 'Ollama', 'chat', 'llm'],
    iconName: 'Sparkles',
    gradient: 'linear-gradient(145deg, #8b5cf6 0%, #4f46e5 55%, #2563eb 100%)',
    bgColor: '#4f46e5',
    iconText: 'AI',
    itemType: 'tool',
    action: 'ai-chat',
    trigger: { kind: 'modal', modalId: 'aiChat' },
  }),

  json: makeToolEntry({
    id: 'json',
    name: 'JSON 工具',
    description: '本地零上传 JSON 格式化、语法高亮、树形折叠、压缩与转义校验',
    category: 'utility',
    keywords: ['JSON', '格式化', '解析', '压缩', '校验', '代码工具', 'formatter', 'minify'],
    iconName: 'Braces',
    gradient: 'linear-gradient(145deg, #34d399 0%, #059669 100%)',
    bgColor: '#059669',
    iconText: 'JSON',
    itemType: 'tool',
    action: 'json-tool',
    trigger: { kind: 'modal', modalId: 'jsonTool' },
  }),

  qrcode: makeToolEntry({
    id: 'qrcode',
    name: '二维码工具',
    description: '离线生成高清自定义配色与容错等级二维码，一键复制或下载 PNG',
    category: 'utility',
    keywords: ['二维码', '扫码', '生成二维码', 'QR', 'qrcode', 'barcode'],
    iconName: 'QrCode',
    gradient: 'linear-gradient(145deg, #818cf8 0%, #4f46e5 100%)',
    bgColor: '#4f46e5',
    iconText: '扫码',
    itemType: 'tool',
    action: 'qrcode-tool',
    trigger: { kind: 'modal', modalId: 'qrTool' },
  }),

  translate: makeToolEntry({
    id: 'translate',
    name: '多语翻译',
    description: '唤起搜索栏快捷翻译模式，支持多引擎实时对照翻译',
    category: 'utility',
    keywords: ['翻译', '词典', '中英互译', '多语种', 'translate', 'dictionary'],
    iconName: 'Languages',
    gradient: 'linear-gradient(145deg, #22d3ee 0%, #0284c7 100%)',
    bgColor: '#0284c7',
    iconText: '翻译',
    itemType: 'tool',
    action: 'translate-tool',
    trigger: { kind: 'customEvent', eventName: 'webdesk:open-translate' },
  }),
};

export const TOOL_LIST: readonly ToolRegistryEntry[] = Object.values(TOOL_REGISTRY);

const ACTION_TO_TOOL_MAP = new Map<string, ToolRegistryEntry>();
for (const entry of TOOL_LIST) {
  ACTION_TO_TOOL_MAP.set(entry.id, entry);
  if (entry.action) {
    ACTION_TO_TOOL_MAP.set(entry.action, entry);
  }
}

export function getToolRegistryEntry(idOrAction?: string | null): ToolRegistryEntry | undefined {
  if (!idOrAction) return undefined;
  return ACTION_TO_TOOL_MAP.get(idOrAction);
}

export function executeRegisteredTool(idOrAction?: string | null): boolean {
  const entry = getToolRegistryEntry(idOrAction);
  if (!entry) return false;
  entry.triggerAction();
  return true;
}
