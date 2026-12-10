import type React from 'react';
import { useEffect, useState } from 'react';
import { ClockZonesEditor } from '@/components/widgets/clock/ClockZonesEditor';
import {
  WEATHER_EXTERNAL_PROVIDER_OPTIONS,
  isWeatherExternalTemplateValid,
  normalizeWeatherExternalProvider,
} from '@/components/widgets/weather/weatherHelpers';
import { TEXT_COLOR_SWATCHES } from '@/data/constants';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import { MAX_CLOCK_ZONES, type TranslateEngine, type WeatherExternalProvider } from '@/types';
import {
  isChromeExtension,
  readExtensionContextMenuEnabled,
  setExtensionContextMenuEnabled,
  subscribeExtensionContextMenuEnabled,
} from '@/utils/extensionBridge';
import { toast } from '@/utils/toastBus';
import { MacColorPicker, MacSwitch } from '../ModalShell';
import {
  CardGroup,
  Row,
  SliderRow,
  TRANSLATE_ENGINES,
  TRANSLATE_ENGINE_STORAGE_KEY,
  readLegacyTranslateEngine,
} from './SettingsShared';

export const OpenModePanel: React.FC = () => {
  const { t } = useI18n();
  const openMode = useDesktopStore((s) => s.settings.openMode);
  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const inExtension = isChromeExtension();
  const [contextMenuEnabled, setContextMenuEnabledState] = useState(true);
  const [savingContextMenu, setSavingContextMenu] = useState(false);

  useEffect(() => {
    if (!inExtension) return;
    let mounted = true;
    void readExtensionContextMenuEnabled()
      .then((enabled) => {
        if (mounted) {
          setContextMenuEnabledState(enabled);
        }
      })
      .catch(() => {
        // Fallback to default enabled state on storage read failure
      });
    const unsubscribe = subscribeExtensionContextMenuEnabled((nextEnabled) => {
      if (mounted) {
        setContextMenuEnabledState(nextEnabled);
      }
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [inExtension]);

  const handleToggleContextMenu = (nextEnabled: boolean) => {
    if (savingContextMenu) return;
    const prevEnabled = contextMenuEnabled;
    setSavingContextMenu(true);
    setContextMenuEnabledState(nextEnabled);
    void setExtensionContextMenuEnabled(nextEnabled)
      .then((persisted) => {
        setContextMenuEnabledState(persisted);
      })
      .catch(() => {
        setContextMenuEnabledState(prevEnabled);
        toast.error(t('settings.extension.contextMenuSaveFailed'));
      })
      .finally(() => {
        setSavingContextMenu(false);
      });
  };

  return (
    <div className="space-y-4">
      <CardGroup title="链接打开行为">
        <Row label="新标签页打开桌面图标" desc="点击桌面网站图标或 Dock 快捷方式时在新标签页打开">
          <MacSwitch
            checked={openMode.iconOpenInNewTab}
            onChange={(val) => updateSettings({ openMode: { iconOpenInNewTab: val } })}
            ariaLabel="新标签页打开桌面图标"
          />
        </Row>
        <Row label="新标签页打开搜索结果" desc="在主搜索框按下回车搜索时在新标签页展示搜索结果">
          <MacSwitch
            checked={openMode.searchOpenInNewTab}
            onChange={(val) => updateSettings({ openMode: { searchOpenInNewTab: val } })}
            ariaLabel="新标签页打开搜索结果"
          />
        </Row>
      </CardGroup>

      {inExtension && (
        <CardGroup title={t('settings.extension.contextMenuGroup')}>
          <Row
            label={t('settings.extension.contextMenuLabel')}
            desc={t('settings.extension.contextMenuDesc')}
          >
            <MacSwitch
              checked={contextMenuEnabled}
              disabled={savingContextMenu}
              onChange={handleToggleContextMenu}
              ariaLabel={t('settings.extension.contextMenuLabel')}
            />
          </Row>
        </CardGroup>
      )}
    </div>
  );
};

export const SearchBarPanel: React.FC = () => {
  const { t } = useI18n();
  const searchBar = useDesktopStore((s) => s.settings.searchBar);
  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const openModal = useModalStore((s) => s.openModal);

  const activeTranslateEngine: TranslateEngine =
    searchBar.preferredTranslateEngine ?? readLegacyTranslateEngine();

  const handleTranslateEngineChange = (engineId: TranslateEngine) => {
    updateSettings({ searchBar: { preferredTranslateEngine: engineId } });
    try {
      window.localStorage.setItem(TRANSLATE_ENGINE_STORAGE_KEY, engineId);
      window.dispatchEvent(
        new CustomEvent('webdesk:translate-engine-change', { detail: engineId }),
      );
    } catch {
      // ignore storage errors
    }
  };

  return (
    <div className="space-y-4">
      <CardGroup title="外观与显示">
        <Row label="显示搜索栏" desc="在桌面顶部区域展示主搜索引擎输入栏">
          <MacSwitch
            checked={searchBar.visible}
            onChange={(val) => updateSettings({ searchBar: { visible: val } })}
            ariaLabel="显示搜索栏"
          />
        </Row>
        <SliderRow
          label="搜索栏高度"
          value={searchBar.height}
          min={36}
          max={60}
          unit="px"
          onChange={(val) => updateSettings({ searchBar: { height: val } })}
        />
        <SliderRow
          label="搜索栏圆角"
          value={searchBar.borderRadius}
          min={0}
          max={30}
          unit="px"
          onChange={(val) => updateSettings({ searchBar: { borderRadius: val } })}
        />
        <SliderRow
          label="背景透明度"
          value={searchBar.opacity}
          min={0.1}
          max={1}
          step={0.05}
          formatValue={(v) => `${Math.round(v * 100)}%`}
          onChange={(val) => updateSettings({ searchBar: { opacity: val } })}
        />
        <Row label="搜索框占位提示语">
          <input
            type="text"
            value={searchBar.placeholder}
            onChange={(e) => updateSettings({ searchBar: { placeholder: e.target.value } })}
            placeholder="请输入搜索内容"
            className="w-44 sm:w-52 px-2.5 py-1.5 text-xs rounded-lg bg-white/70 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
          />
        </Row>
      </CardGroup>

      <CardGroup title="混合检索与快捷翻译">
        <Row
          label="回车优先打开本地命中项"
          desc="输入关键词命中桌面书签、文件夹、便签、工具或设置项时，按回车优先直达首条本地结果"
        >
          <MacSwitch
            checked={Boolean(searchBar.localSearchFirst)}
            onChange={(val) => updateSettings({ searchBar: { localSearchFirst: val } })}
            ariaLabel="回车优先打开本地命中项"
          />
        </Row>
        <Row
          label={t('settings.search.tabSwitchEngine')}
          desc={t('settings.search.tabSwitchEngineDesc')}
        >
          <MacSwitch
            checked={Boolean(searchBar.tabSwitchEngine)}
            onChange={(val) => updateSettings({ searchBar: { tabSwitchEngine: val } })}
            ariaLabel={t('settings.search.tabSwitchEngine')}
          />
        </Row>
        <Row label="显示搜索历史" desc="聚焦搜索框时自动列出最近搜索词条">
          <MacSwitch
            checked={searchBar.showHistory}
            onChange={(val) => updateSettings({ searchBar: { showHistory: val } })}
          />
        </Row>
        <Row label="显示实时搜索联想" desc="输入关键词时实时拉取搜索引擎补全建议">
          <MacSwitch
            checked={searchBar.showSuggestions}
            onChange={(val) => updateSettings({ searchBar: { showSuggestions: val } })}
          />
        </Row>
        <Row label="搜索后清空输入" desc="提交搜索后自动清空搜索框中的文字">
          <MacSwitch
            checked={searchBar.autoClearInput}
            onChange={(val) => updateSettings({ searchBar: { autoClearInput: val } })}
          />
        </Row>
        <Row label="开启快捷翻译" desc="在搜索联想面板顶部提供一键中英互译入口">
          <MacSwitch
            checked={searchBar.enableTranslate}
            onChange={(val) => updateSettings({ searchBar: { enableTranslate: val } })}
          />
        </Row>
        {searchBar.enableTranslate && (
          <div className="px-4 py-3 space-y-2">
            <div>
              <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
                默认翻译引擎（已支持多端云同步）
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)] mt-0.5">
                Google 与 MyMemory 支持桌面内直接返回译文；百度与 DeepL 作为首选外部跳转引擎
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {TRANSLATE_ENGINES.map((eng) => {
                const active = activeTranslateEngine === eng.id;
                return (
                  <button
                    key={eng.id}
                    type="button"
                    onClick={() => handleTranslateEngineChange(eng.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer border flex flex-col items-center gap-0.5 ${
                      active
                        ? 'bg-[var(--p-c)] text-white border-[var(--p-c)] shadow-sm'
                        : 'bg-white/60 dark:bg-white/8 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[var(--p-c)]/50'
                    }`}
                  >
                    <span>{eng.label}</span>
                    <span
                      className={`text-[10px] ${
                        active ? 'text-white/80' : 'text-[var(--mac-text-secondary)]'
                      }`}
                    >
                      {eng.tag}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <Row label="搜索引擎管理" desc="启用、停用内置 19 款引擎或添加自定义搜索引擎">
          <button
            type="button"
            onClick={() => openModal('searchEngines')}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--p-c)] hover:brightness-95 text-white transition-colors cursor-pointer"
          >
            管理引擎
          </button>
        </Row>
      </CardGroup>
    </div>
  );
};

export const DockPanel: React.FC = () => {
  const dock = useDesktopStore((s) => s.settings.dock);
  const updateSettings = useDesktopStore((s) => s.updateSettings);

  return (
    <div className="space-y-4">
      <CardGroup title="Dock 栏开关">
        <Row label="显示底部 Dock 栏" desc="固定在屏幕底部的常用网站与工具快捷坞">
          <MacSwitch
            checked={dock.visible}
            onChange={(val) => updateSettings({ dock: { visible: val } })}
          />
        </Row>
        <Row label="自动隐藏 Dock 栏" desc="平时向下收起，鼠标移至屏幕底边时自动滑出">
          <MacSwitch
            checked={dock.autoHide}
            onChange={(val) => updateSettings({ dock: { autoHide: val } })}
          />
        </Row>
        <Row label="显示功能分隔线" desc="在常用网站与系统工具图标之间展示半透明竖线">
          <MacSwitch
            checked={dock.showDivider}
            onChange={(val) => updateSettings({ dock: { showDivider: val } })}
          />
        </Row>
        <Row label="常驻显示图标名称" desc="关闭时仅鼠标悬停在 Dock 图标上显示提示">
          <MacSwitch
            checked={dock.showLabels}
            onChange={(val) => updateSettings({ dock: { showLabels: val } })}
          />
        </Row>
      </CardGroup>

      <CardGroup title="尺寸与质感">
        <SliderRow
          label="图标大小"
          value={dock.iconSize}
          min={36}
          max={64}
          unit="px"
          onChange={(val) => updateSettings({ dock: { iconSize: val } })}
        />
        <SliderRow
          label="背景毛玻璃透明度"
          value={dock.opacity}
          min={0.1}
          max={1}
          step={0.05}
          formatValue={(v) => `${Math.round(v * 100)}%`}
          onChange={(val) => updateSettings({ dock: { opacity: val } })}
        />
      </CardGroup>

      <div className="bg-mac p-4 flex flex-col items-center justify-center gap-2">
        <div className="text-[11px] text-[var(--mac-text-secondary)]">实时 Dock 效果预览</div>
        <div
          className="flex items-center gap-3 px-3.5 py-2 rounded-2xl border border-white/30 shadow-md transition-all"
          style={{
            backgroundColor: `rgba(255, 255, 255, ${dock.opacity})`,
          }}
        >
          {['#3b82f6', '#ec4899', '#10b981', '#f59e0b'].map((c, idx) => (
            <div key={c} className="flex flex-col items-center gap-1">
              <div
                className="rounded-xl shadow-sm transition-all"
                style={{
                  width: Math.round(dock.iconSize * 0.72),
                  height: Math.round(dock.iconSize * 0.72),
                  backgroundColor: c,
                }}
              />
              {dock.showLabels && (
                <span className="text-[10px] text-slate-700 leading-none">应用{idx + 1}</span>
              )}
            </div>
          ))}
          {dock.showDivider && <div className="w-[1px] h-7 bg-black/20 mx-0.5" />}
          <div
            className="rounded-xl bg-slate-700 shadow-sm transition-all"
            style={{
              width: Math.round(dock.iconSize * 0.72),
              height: Math.round(dock.iconSize * 0.72),
            }}
          />
        </div>
      </div>
    </div>
  );
};

export const ClockPanel: React.FC = () => {
  const { t } = useI18n();
  const clock = useDesktopStore((s) => s.settings.clock);
  const updateSettings = useDesktopStore((s) => s.updateSettings);
  const weatherExternalProvider = normalizeWeatherExternalProvider(clock.weatherExternalProvider);
  const persistedWeatherExternalUrl = clock.weatherExternalUrl ?? '';
  const [weatherExternalUrlDraft, setWeatherExternalUrlDraft] = useState(
    persistedWeatherExternalUrl,
  );

  useEffect(() => {
    setWeatherExternalUrlDraft(persistedWeatherExternalUrl);
  }, [persistedWeatherExternalUrl]);

  const weatherExternalUrlValid = isWeatherExternalTemplateValid(weatherExternalUrlDraft);

  const pills: Array<{
    label: string;
    active: boolean;
    onClick: () => void;
  }> = [
    {
      label: '月日',
      active: clock.showDate,
      onClick: () => updateSettings({ clock: { showDate: !clock.showDate } }),
    },
    {
      label: '周',
      active: clock.showWeekday,
      onClick: () => updateSettings({ clock: { showWeekday: !clock.showWeekday } }),
    },
    {
      label: '农历',
      active: clock.showLunar,
      onClick: () => updateSettings({ clock: { showLunar: !clock.showLunar } }),
    },
    {
      label: '24小时制',
      active: clock.format24h,
      onClick: () => updateSettings({ clock: { format24h: !clock.format24h } }),
    },
    {
      label: '秒',
      active: clock.showSeconds,
      onClick: () => updateSettings({ clock: { showSeconds: !clock.showSeconds } }),
    },
    {
      label: '粗体',
      active: clock.fontWeight >= 600,
      onClick: () =>
        updateSettings({
          clock: { fontWeight: clock.fontWeight >= 600 ? 400 : 700 },
        }),
    },
  ];

  const weights = [300, 400, 500, 600, 700];

  return (
    <div className="space-y-4">
      <CardGroup title="显示开关">
        <Row
          label="显示桌面时钟与日期"
          desc="提示：单击主时钟可展开月历与待办速览，双击可切换极简模式"
        >
          <MacSwitch
            checked={clock.visible}
            onChange={(val) => updateSettings({ clock: { visible: val } })}
          />
        </Row>
        <div className="px-4 py-3 space-y-2.5">
          <div className="text-[13px] font-medium text-[var(--mac-text-primary)]">
            显示内容快捷切换
          </div>
          <div className="flex flex-wrap gap-2">
            {pills.map((pill) => (
              <button
                key={pill.label}
                type="button"
                onClick={pill.onClick}
                className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all cursor-pointer border ${
                  pill.active
                    ? 'bg-[var(--p-c)] text-white border-[var(--p-c)] shadow-sm'
                    : 'bg-white/60 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[var(--p-c)]/50'
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>
        </div>
      </CardGroup>

      <CardGroup title={t('clock.zones.title')}>
        <div className="px-4 py-3 space-y-2.5">
          <div className="text-[11px] text-[var(--mac-text-secondary)]">
            {t('clock.zones.desc', { max: MAX_CLOCK_ZONES })}
          </div>
          <ClockZonesEditor variant="settings" />
        </div>
      </CardGroup>

      <CardGroup title="人文问候与自然天气">
        <Row
          label="五时段人文问候语"
          desc="根据清晨、上午、午后、傍晚与深夜自动呈现温润问候与节日彩蛋"
        >
          <MacSwitch
            checked={Boolean(clock.showGreeting)}
            onChange={(val) => updateSettings({ clock: { showGreeting: val } })}
            ariaLabel="显示五时段人文问候语"
          />
        </Row>
        {clock.showGreeting && (
          <Row label="专属问候称呼" desc="留空使用自然问候，填写后如「早安，Alex」">
            <input
              type="text"
              maxLength={24}
              value={clock.greetingName ?? ''}
              onChange={(e) =>
                updateSettings({
                  clock: { greetingName: e.target.value || undefined },
                })
              }
              placeholder="如：Alex / 旅人（可选）"
              className="w-40 sm:w-48 px-2.5 py-1.5 text-xs rounded-lg bg-white/75 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
            />
          </Row>
        )}
        <Row
          label="一句话自然语言跨日天气"
          desc="结合各时钟所绑定城市的日出日落时间，展示对应地区的今日或明日简明天气提示"
        >
          <MacSwitch
            checked={Boolean(clock.showNaturalWeather)}
            onChange={(val) => updateSettings({ clock: { showNaturalWeather: val } })}
            ariaLabel="显示一句话自然语言跨日天气"
          />
        </Row>
        {clock.showNaturalWeather && (
          <>
            <Row
              label="点击天气跳转网站"
              desc="点击主时钟下方天气简报时，在新标签页打开所选天气网站"
            >
              <select
                aria-label="时钟天气外部网站"
                value={weatherExternalProvider}
                onChange={(e) =>
                  updateSettings({
                    clock: {
                      weatherExternalProvider: e.target.value as WeatherExternalProvider,
                    },
                  })
                }
                className="w-44 sm:w-52 px-2.5 py-1.5 text-xs rounded-lg bg-white/85 dark:bg-slate-800/90 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50 cursor-pointer"
              >
                {WEATHER_EXTERNAL_PROVIDER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </Row>
            {weatherExternalProvider === 'custom' && (
              <div className="px-4 py-3 space-y-1.5">
                <label
                  htmlFor="clock-weather-external-url"
                  className="block text-[12px] font-medium text-[var(--mac-text-primary)]"
                >
                  自定义天气链接模板
                </label>
                <input
                  id="clock-weather-external-url"
                  type="text"
                  value={weatherExternalUrlDraft}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setWeatherExternalUrlDraft(nextVal);
                    const trimmed = nextVal.trim();
                    if (!trimmed) {
                      updateSettings({ clock: { weatherExternalUrl: undefined } });
                    } else if (isWeatherExternalTemplateValid(trimmed)) {
                      updateSettings({ clock: { weatherExternalUrl: trimmed } });
                    }
                  }}
                  placeholder="https://cn.bing.com/search?q={city}天气"
                  className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
                />
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  支持占位符 <code>{'{city}'}</code>、<code>{'{lat}'}</code>、<code>{'{lon}'}</code>
                  （仅支持 http:// 或 https://）
                </div>
                {!weatherExternalUrlValid && (
                  <div className="text-[11px] text-red-600 dark:text-red-300">
                    请输入合法的 http:// 或 https:// 链接地址
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </CardGroup>

      <CardGroup title="字体样式">
        <SliderRow
          label="时钟字号"
          value={clock.fontSize}
          min={36}
          max={96}
          unit="px"
          onChange={(val) => updateSettings({ clock: { fontSize: val } })}
        />
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">字体粗细</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {weights.map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => updateSettings({ clock: { fontWeight: w } })}
                className={`px-2.5 py-1 rounded-md text-xs transition-colors cursor-pointer ${
                  clock.fontWeight === w
                    ? 'bg-[var(--p-c)] text-white font-semibold'
                    : 'bg-white/60 dark:bg-white/10 text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]'
                }`}
              >
                {w}
              </button>
            ))}
          </div>
        </div>
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <span className="text-[13px] font-medium text-[var(--mac-text-primary)]">字体颜色</span>
          <MacColorPicker
            value={clock.color}
            swatches={TEXT_COLOR_SWATCHES}
            onChange={(color) => updateSettings({ clock: { color } })}
          />
        </div>
      </CardGroup>
    </div>
  );
};
