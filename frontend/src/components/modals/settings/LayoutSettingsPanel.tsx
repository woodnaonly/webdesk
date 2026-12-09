import type React from 'react';
import { CheckCircle2 } from 'lucide-react';
import { useDesktopStore } from '@/store/useDesktopStore';
import { MacSwitch } from '../ModalShell';
import { LayoutAdvancedSection } from './LayoutAdvancedSection';
import { CardGroup, Row } from './SettingsShared';

export const LayoutSettingsPanel: React.FC = () => {
  const layout = useDesktopStore((s) => s.settings.layout);
  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const showAdvanced = Boolean(layout.showAdvancedSettings);

  return (
    <div className="space-y-4">
      <CardGroup title="桌面布局模式">
        <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <button
            type="button"
            onClick={() => updateSettings({ layout: { mode: 'widget' } })}
            className={`text-left rounded-xl p-3 border-2 transition-all cursor-pointer ${
              layout.mode === 'widget'
                ? 'border-[#1890ff] bg-[#1890ff]/8'
                : 'border-[var(--mac-card-border)] bg-white/50 dark:bg-white/5 hover:border-[#1890ff]/40'
            }`}
          >
            <div className="h-28 rounded-lg bg-gradient-to-br from-indigo-500/80 via-blue-500/75 to-cyan-400/75 p-3 flex flex-col items-center justify-between mb-2.5 overflow-hidden">
              <div className="text-white/95 text-xs font-semibold tracking-wider">16:42</div>
              <div className="w-24 h-3 rounded-full bg-white/75" />
              <div className="grid grid-cols-5 gap-1.5 w-full max-w-[140px]">
                <div className="col-span-2 h-6 rounded bg-white/45" />
                <div className="h-6 rounded bg-white/60" />
                <div className="h-6 rounded bg-white/60" />
                <div className="h-6 rounded bg-white/60" />
              </div>
              <div className="w-20 h-2.5 rounded-full bg-white/45" />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm font-semibold text-[var(--mac-text-primary)]">组件模式</div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  完整展示多页图标、文件夹与桌面小组件
                </div>
              </div>
              {layout.mode === 'widget' && (
                <CheckCircle2 className="w-5 h-5 text-[#1890ff] shrink-0" />
              )}
            </div>
          </button>

          <button
            type="button"
            onClick={() => updateSettings({ layout: { mode: 'minimal' } })}
            className={`text-left rounded-xl p-3 border-2 transition-all cursor-pointer ${
              layout.mode === 'minimal'
                ? 'border-[#1890ff] bg-[#1890ff]/8'
                : 'border-[var(--mac-card-border)] bg-white/50 dark:bg-white/5 hover:border-[#1890ff]/40'
            }`}
          >
            <div className="h-28 rounded-lg bg-gradient-to-br from-slate-700 via-slate-800 to-indigo-900 p-3 flex flex-col items-center justify-center gap-2 mb-2.5">
              <div className="text-white text-base font-semibold tracking-wider">16:42</div>
              <div className="w-28 h-3.5 rounded-full bg-white/80" />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm font-semibold text-[var(--mac-text-primary)]">极简模式</div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  隐藏图标网格，只保留居中的时间与搜索栏
                </div>
              </div>
              {layout.mode === 'minimal' && (
                <CheckCircle2 className="w-5 h-5 text-[#1890ff] shrink-0" />
              )}
            </div>
          </button>
        </div>
      </CardGroup>

      <CardGroup title="分页与渐进式复杂度">
        <Row label="鼠标滚轮切换桌面分页" desc="在桌面空白区域滚动鼠标滚轮快速翻页">
          <MacSwitch
            checked={layout.scrollSwitchPage}
            onChange={(val) => updateSettings({ layout: { scrollSwitchPage: val } })}
          />
        </Row>
        <Row label="显示底部分页指示器" desc="在 Dock 上方展示多页切换与管理圆点">
          <MacSwitch
            checked={layout.showPageIndicator}
            onChange={(val) => updateSettings({ layout: { showPageIndicator: val } })}
          />
        </Row>
        <Row
          label="显示高级极客设置"
          desc="展开低配流畅降级、本机与 WebFont 字体定制、安全自定义 CSS 编辑器及自托管服务器配置"
        >
          <MacSwitch
            checked={showAdvanced}
            onChange={(val) => updateSettings({ layout: { showAdvancedSettings: val } })}
            ariaLabel="显示高级极客设置"
          />
        </Row>
      </CardGroup>

      <LayoutAdvancedSection />
    </div>
  );
};
