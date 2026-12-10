import type React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  BellRing,
  Check,
  ChevronDown,
  ChevronRight,
  Crosshair,
  ExternalLink,
  Globe2,
  Loader2,
  MapPin,
  Palette,
  RotateCcw,
  Search,
  Sparkles,
} from 'lucide-react';
import { ApiError } from '@/api/client';
import { widgetApi } from '@/api/endpoints';
import { toast } from '@/components/desktop/ToastContainer';
import { MacSwitch } from '@/components/modals/ModalShell';
import { setCachedWeather } from '@/components/widgets/weatherCache';
import {
  DEFAULT_RESOLVED_WEATHER_CONFIG,
  POPULAR_CITIES,
  WEATHER_EXTERNAL_PROVIDER_OPTIONS,
  WEATHER_METRIC_OPTIONS,
  WEATHER_METRIC_PRESETS,
  formatCandidateSubtext,
  matchLocalPopularCities,
  resolveWeatherConfig,
} from '@/components/widgets/weather/weatherHelpers';
import { useDesktopStore } from '@/store/useDesktopStore';
import type {
  WeatherCityCandidate,
  WeatherClickAction,
  WeatherCoords,
  WeatherExternalProvider,
  WeatherForecastMode,
  WeatherMetricKey,
  WeatherTimeFormat,
  WeatherVisualTheme,
  WeatherWindUnit,
} from '@/types';
import { sanitizeHttpUrl } from '@/utils/urlSafety';

export interface WeatherConfigPanelProps {
  values: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
  onResetDefaults: () => void;
  shellOverridesBackground?: boolean;
}

const WIND_UNIT_OPTIONS: ReadonlyArray<{ value: WeatherWindUnit; label: string }> = [
  { value: 'kmh', label: 'km/h' },
  { value: 'ms', label: 'm/s' },
  { value: 'beaufort', label: '蒲福风级' },
  { value: 'mph', label: 'mph' },
];

const TIME_FORMAT_OPTIONS: ReadonlyArray<{ value: WeatherTimeFormat; label: string }> = [
  { value: 'auto', label: '跟随全局' },
  { value: '24h', label: '24 小时制' },
  { value: '12h', label: '12 小时制' },
];

const FORECAST_MODE_OPTIONS: ReadonlyArray<{ value: WeatherForecastMode; label: string }> = [
  { value: 'daily', label: '多日预报' },
  { value: 'hourly', label: '24h 逐时' },
  { value: 'off', label: '关闭预报' },
];

const VISUAL_THEME_OPTIONS: ReadonlyArray<{ value: WeatherVisualTheme; label: string }> = [
  { value: 'dynamic', label: '动态天气' },
  { value: 'glass', label: '通透毛玻璃' },
  { value: 'dark', label: '深色仪表盘' },
];

const REFRESH_INTERVAL_OPTIONS: ReadonlyArray<{ value: 0 | 15 | 30 | 60; label: string }> = [
  { value: 0, label: '仅手动' },
  { value: 15, label: '15 分钟' },
  { value: 30, label: '30 分钟' },
  { value: 60, label: '60 分钟' },
];

const CLICK_ACTION_OPTIONS: ReadonlyArray<{ value: WeatherClickAction; label: string }> = [
  { value: 'popover', label: '详情弹窗' },
  { value: 'refresh', label: '刷新数据' },
  { value: 'external', label: '外部天气' },
  { value: 'none', label: '仅展示' },
];

function isExternalTemplateValid(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  const probe = trimmed
    .replace(/\{city\}/g, 'Shanghai')
    .replace(/\{lat\}/g, '31.23')
    .replace(/\{lon\}/g, '121.47');
  return Boolean(sanitizeHttpUrl(probe, false));
}

export const WeatherConfigPanel: React.FC<WeatherConfigPanelProps> = ({
  values,
  onChange,
  onResetDefaults,
  shellOverridesBackground = false,
}) => {
  const idPrefix = useId();
  const globalCity = useDesktopStore((s) => s.widgetData.weatherCity || '北京');
  const setWeatherCity = useDesktopStore((s) => s.setWeatherCity);

  const cfg = resolveWeatherConfig(values);
  const isBoundMode = cfg.city.length > 0 || (cfg.lat !== undefined && cfg.lon !== undefined);

  const [cityQuery, setCityQuery] = useState('');
  const [searchResults, setSearchResults] = useState<WeatherCityCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [submittingCity, setSubmittingCity] = useState(false);
  const [locating, setLocating] = useState(false);
  const [cityError, setCityError] = useState<string | null>(null);

  const [coordsOpen, setCoordsOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);

  const [latDraft, setLatDraft] = useState<string>(cfg.lat !== undefined ? String(cfg.lat) : '');
  const [lonDraft, setLonDraft] = useState<string>(cfg.lon !== undefined ? String(cfg.lon) : '');

  const searchReqSeqRef = useRef(0);

  // Sync lat/lon draft inputs when external actions (city select / locate / reset) change coordinates
  useEffect(() => {
    setLatDraft(cfg.lat !== undefined ? String(cfg.lat) : '');
    setLonDraft(cfg.lon !== undefined ? String(cfg.lon) : '');
  }, [cfg.lat, cfg.lon]);

  // Debounced live city search
  useEffect(() => {
    const trimmed = cityQuery.trim();
    setCityError(null);
    if (!trimmed) {
      searchReqSeqRef.current += 1;
      setSearchResults([]);
      setSearching(false);
      return;
    }

    const seq = ++searchReqSeqRef.current;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await widgetApi.searchWeatherCities(trimmed);
        if (seq !== searchReqSeqRef.current) return;
        setSearchResults(res.items ?? []);
      } catch {
        if (seq !== searchReqSeqRef.current) return;
        setSearchResults(matchLocalPopularCities(trimmed));
      } finally {
        if (seq === searchReqSeqRef.current) {
          setSearching(false);
        }
      }
    }, 220);

    return () => window.clearTimeout(timer);
  }, [cityQuery]);

  const applyCandidate = (cand: WeatherCityCandidate) => {
    onChange({
      city: cand.name,
      lat: Number(cand.lat.toFixed(4)),
      lon: Number(cand.lon.toFixed(4)),
    });
    setCityQuery('');
    setSearchResults([]);
    setCityError(null);
  };

  const handleConfirmTypedCity = async () => {
    const trimmed = cityQuery.trim();
    if (!trimmed || submittingCity) return;

    setSubmittingCity(true);
    setCityError(null);
    try {
      try {
        const res = await widgetApi.searchWeatherCities(trimmed);
        const best = res.items?.[0];
        if (best) {
          applyCandidate(best);
          return;
        }
        setCityError(`未找到城市「${trimmed}」，请检查拼写或从候选列表中选择`);
        return;
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          setCityError(err.message || `未找到城市「${trimmed}」`);
          return;
        }
        const localHit = matchLocalPopularCities(trimmed)[0];
        if (localHit) {
          applyCandidate(localHit);
          return;
        }
        // Fallback: bind city name cleanly while explicitly clearing stale coordinates
        onChange({ city: trimmed, lat: undefined, lon: undefined });
        setCityQuery('');
      }
    } finally {
      setSubmittingCity(false);
    }
  };

  const handleSwitchLocationMode = (mode: 'bound' | 'global') => {
    setCityError(null);
    if (mode === 'global') {
      onChange({ city: '', lat: undefined, lon: undefined });
    } else if (!isBoundMode) {
      const match = matchLocalPopularCities(globalCity)[0];
      onChange({
        city: match?.name || globalCity || '北京',
        lat: match?.lat,
        lon: match?.lon,
      });
    }
  };

  const handleAutoLocate = () => {
    if (locating) return;
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setCityError('当前浏览器不支持地理定位，请手动搜索城市');
      return;
    }

    setLocating(true);
    setCityError(null);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = Number(position.coords.latitude.toFixed(4));
        const lon = Number(position.coords.longitude.toFixed(4));
        try {
          const fetched = await widgetApi.getWeather({ lat, lon, refresh: true });
          const resolvedName = fetched.city?.trim() || '当前位置';
          const coords: WeatherCoords = { lat, lon };
          setCachedWeather(resolvedName, coords, fetched);
          onChange({ city: resolvedName, lat, lon });
          setCityQuery('');
          toast.success(`已定位至「${resolvedName}」`);
        } catch {
          onChange({ city: '当前位置', lat, lon });
          setCityError('已获取经纬度坐标，但拉取天气名称失败，可稍后重试');
        } finally {
          setLocating(false);
        }
      },
      (geoErr) => {
        setLocating(false);
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setCityError('定位权限被拒绝，请在浏览器中允许位置权限或手动搜索城市');
        } else if (geoErr.code === geoErr.TIMEOUT) {
          setCityError('获取位置超时，请重试或手动搜索城市');
        } else {
          setCityError('暂时无法获取当前位置，请手动搜索城市');
        }
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 5 * 60 * 1000 },
    );
  };

  const handleSyncToGlobalCity = () => {
    const targetCity = cfg.city || globalCity;
    if (!targetCity) return;
    const coords =
      cfg.lat !== undefined && cfg.lon !== undefined ? { lat: cfg.lat, lon: cfg.lon } : undefined;
    setWeatherCity(targetCity, coords);
    toast.success(`已将「${targetCity}」同步设为全局默认城市`);
  };

  const handleCommitCoords = (nextLatStr: string, nextLonStr: string) => {
    const latTrim = nextLatStr.trim();
    const lonTrim = nextLonStr.trim();
    if (!latTrim && !lonTrim) {
      onChange({ lat: undefined, lon: undefined });
      return;
    }
    const latNum = Number(latTrim);
    const lonNum = Number(lonTrim);
    if (
      Number.isFinite(latNum) &&
      Number.isFinite(lonNum) &&
      latNum >= -90 &&
      latNum <= 90 &&
      lonNum >= -180 &&
      lonNum <= 180
    ) {
      onChange({
        lat: Number(latNum.toFixed(4)),
        lon: Number(lonNum.toFixed(4)),
        ...(cfg.city ? {} : { city: '自定义坐标' }),
      });
    }
  };

  const toggleMetric = (key: WeatherMetricKey) => {
    const current = cfg.metrics;
    const exists = current.includes(key);
    const next = exists ? current.filter((m) => m !== key) : [...current, key];
    onChange({ metrics: next });
  };

  const handleForecastModeChange = (mode: WeatherForecastMode) => {
    onChange({
      forecastMode: mode,
      showForecast: mode !== 'off',
    });
  };

  const externalUrlValid = isExternalTemplateValid(cfg.externalUrl);

  const hasAnyModified =
    cfg.city !== DEFAULT_RESOLVED_WEATHER_CONFIG.city ||
    cfg.cityAlias !== DEFAULT_RESOLVED_WEATHER_CONFIG.cityAlias ||
    cfg.lat !== undefined ||
    cfg.lon !== undefined ||
    cfg.unit !== DEFAULT_RESOLVED_WEATHER_CONFIG.unit ||
    cfg.windUnit !== DEFAULT_RESOLVED_WEATHER_CONFIG.windUnit ||
    cfg.showDecimalTemp !== DEFAULT_RESOLVED_WEATHER_CONFIG.showDecimalTemp ||
    cfg.timeFormat !== DEFAULT_RESOLVED_WEATHER_CONFIG.timeFormat ||
    cfg.forecastMode !== DEFAULT_RESOLVED_WEATHER_CONFIG.forecastMode ||
    cfg.forecastDays !== DEFAULT_RESOLVED_WEATHER_CONFIG.forecastDays ||
    cfg.showPrecipProb !== DEFAULT_RESOLVED_WEATHER_CONFIG.showPrecipProb ||
    cfg.visualTheme !== DEFAULT_RESOLVED_WEATHER_CONFIG.visualTheme ||
    cfg.dayNightAware !== DEFAULT_RESOLVED_WEATHER_CONFIG.dayNightAware ||
    cfg.animatedEffects !== DEFAULT_RESOLVED_WEATHER_CONFIG.animatedEffects ||
    cfg.showRefreshButton !== DEFAULT_RESOLVED_WEATHER_CONFIG.showRefreshButton ||
    cfg.refreshIntervalMinutes !== DEFAULT_RESOLVED_WEATHER_CONFIG.refreshIntervalMinutes ||
    cfg.clickAction !== DEFAULT_RESOLVED_WEATHER_CONFIG.clickAction ||
    cfg.externalProvider !== DEFAULT_RESOLVED_WEATHER_CONFIG.externalProvider ||
    cfg.externalUrl !== DEFAULT_RESOLVED_WEATHER_CONFIG.externalUrl ||
    cfg.alertEnabled !== DEFAULT_RESOLVED_WEATHER_CONFIG.alertEnabled ||
    cfg.alertPrecipThreshold !== DEFAULT_RESOLVED_WEATHER_CONFIG.alertPrecipThreshold ||
    cfg.alertAqiThreshold !== DEFAULT_RESOLVED_WEATHER_CONFIG.alertAqiThreshold ||
    cfg.alertHighTemp !== DEFAULT_RESOLVED_WEATHER_CONFIG.alertHighTemp ||
    cfg.alertLowTemp !== DEFAULT_RESOLVED_WEATHER_CONFIG.alertLowTemp ||
    cfg.metrics.length !== DEFAULT_RESOLVED_WEATHER_CONFIG.metrics.length ||
    cfg.metrics.some((m, idx) => m !== DEFAULT_RESOLVED_WEATHER_CONFIG.metrics[idx]);

  const activePillClass = 'bg-[var(--p-c)] text-white border-[var(--p-c)] shadow-sm';
  const inactivePillClass =
    'bg-white/75 dark:bg-white/10 text-[var(--mac-text-primary)] border-[var(--mac-card-border)] hover:border-[var(--p-c)]/50';

  return (
    <div className="space-y-4">
      {/* Top Header */}
      <div className="flex items-center justify-between px-0.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--mac-text-secondary)]">
          实时天气实例专属配置
        </span>
        {hasAnyModified && (
          <button
            type="button"
            onClick={onResetDefaults}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--p-c)] hover:underline cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            恢复默认
          </button>
        )}
      </div>

      {/* SECTION 1: City & Location */}
      <section className="space-y-2">
        <div className="flex items-center gap-1.5 px-0.5 text-[11px] font-semibold text-[var(--mac-text-secondary)]">
          <MapPin className="w-3.5 h-3.5 text-[var(--p-c)]" />
          <span>城市与定位</span>
        </div>

        <div className="bg-mac divide-y divide-[var(--mac-divider)] overflow-hidden">
          {/* Location Mode Toggle */}
          <div className="px-3.5 py-3 space-y-2.5">
            <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="城市绑定模式">
              <button
                type="button"
                onClick={() => handleSwitchLocationMode('bound')}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  isBoundMode ? activePillClass : inactivePillClass
                }`}
              >
                绑定独立城市
              </button>
              <button
                type="button"
                onClick={() => handleSwitchLocationMode('global')}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer truncate ${
                  !isBoundMode ? activePillClass : inactivePillClass
                }`}
              >
                跟随全局 ({globalCity})
              </button>
            </div>

            {/* Current Bound Status + Quick Actions */}
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5 min-w-0 text-[var(--mac-text-secondary)]">
                <span>当前目标：</span>
                <span className="font-semibold text-[var(--mac-text-primary)] truncate">
                  {isBoundMode ? cfg.city || '自定义坐标' : `${globalCity}（全局默认）`}
                </span>
                {isBoundMode && cfg.lat !== undefined && cfg.lon !== undefined && (
                  <span className="text-[10px] font-mono opacity-75 shrink-0">
                    ({cfg.lat.toFixed(2)}, {cfg.lon.toFixed(2)})
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleAutoLocate}
                  disabled={locating}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-[var(--p-c)]/12 text-[var(--p-c)] hover:bg-[var(--p-c)]/20 disabled:opacity-55 transition cursor-pointer"
                  title="使用浏览器定位获取当前城市与精确坐标"
                >
                  {locating ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Crosshair className="w-3 h-3" />
                  )}
                  <span>{locating ? '定位中' : '定位'}</span>
                </button>
                {isBoundMode && cfg.city && (
                  <button
                    type="button"
                    onClick={handleSyncToGlobalCity}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] text-[var(--mac-text-secondary)] hover:text-[var(--p-c)] hover:bg-black/5 dark:hover:bg-white/10 transition cursor-pointer"
                    title="同时将此城市设为桌面全局默认天气城市"
                  >
                    <Globe2 className="w-3 h-3" />
                    <span>设为全局</span>
                  </button>
                )}
              </div>
            </div>

            {/* Live City Search Box */}
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-[var(--mac-text-secondary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id={`${idPrefix}-city-search`}
                    type="text"
                    value={cityQuery}
                    onChange={(e) => setCityQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleConfirmTypedCity();
                      }
                    }}
                    placeholder="搜索并绑定城市（如：上海、成都、Tokyo、London）"
                    aria-label="搜索并绑定城市"
                    className="w-full pl-8 pr-7 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
                  />
                  {searching && (
                    <Loader2 className="w-3.5 h-3.5 text-[var(--p-c)] animate-spin absolute right-2.5 top-1/2 -translate-y-1/2" />
                  )}
                </div>
                <button
                  type="button"
                  disabled={!cityQuery.trim() || submittingCity}
                  onClick={() => void handleConfirmTypedCity()}
                  className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--p-c)] text-white disabled:opacity-45 hover:brightness-95 transition cursor-pointer shrink-0"
                >
                  {submittingCity ? '查找中' : '绑定'}
                </button>
              </div>

              {cityError && (
                <div className="flex items-start gap-1.5 rounded-lg border border-red-400/35 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-600 dark:text-red-300 leading-snug">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{cityError}</span>
                </div>
              )}

              {cityQuery.trim().length > 0 && (
                <div className="max-h-32 overflow-y-auto mac-scrollbar divide-y divide-[var(--mac-divider)] rounded-lg border border-[var(--mac-card-border)] bg-white/85 dark:bg-slate-900/70">
                  {searching && searchResults.length === 0 ? (
                    <div className="px-3 py-2 text-[11px] text-[var(--mac-text-secondary)]">
                      正在搜索「{cityQuery.trim()}」...
                    </div>
                  ) : searchResults.length > 0 ? (
                    searchResults.map((cand) => {
                      const subtext = formatCandidateSubtext(cand);
                      return (
                        <button
                          key={`${cand.name}-${cand.lat.toFixed(3)}-${cand.lon.toFixed(3)}`}
                          type="button"
                          onClick={() => applyCandidate(cand)}
                          className="w-full flex items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-[var(--p-c)]/10 transition cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[var(--mac-text-primary)] truncate">
                              {cand.name}
                            </div>
                            {subtext && (
                              <div className="text-[10px] text-[var(--mac-text-secondary)] truncate">
                                {subtext}
                              </div>
                            )}
                          </div>
                          <span className="text-[10px] text-[var(--p-c)] font-medium shrink-0">
                            选择
                          </span>
                        </button>
                      );
                    })
                  ) : (
                    <div className="px-3 py-2 text-[11px] text-[var(--mac-text-secondary)]">
                      未找到匹配「{cityQuery.trim()}」的候选城市
                    </div>
                  )}
                </div>
              )}

              {/* Popular Cities Chips */}
              <div className="flex flex-wrap gap-1 pt-0.5">
                {POPULAR_CITIES.map((city) => {
                  const active = isBoundMode && cfg.city === city.name;
                  return (
                    <button
                      key={city.name}
                      type="button"
                      onClick={() => applyCandidate(city)}
                      className={`px-2 py-0.5 rounded-md text-[11px] border transition-colors cursor-pointer ${
                        active ? activePillClass : inactivePillClass
                      }`}
                    >
                      {city.name}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Custom Display Alias */}
          <div className="px-3.5 py-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={`${idPrefix}-city-alias`}
                className="text-xs font-medium text-[var(--mac-text-primary)]"
              >
                自定义显示别名
              </label>
              {cfg.cityAlias && (
                <button
                  type="button"
                  onClick={() => onChange({ cityAlias: '' })}
                  className="text-[11px] text-[var(--p-c)] hover:underline cursor-pointer"
                >
                  清除
                </button>
              )}
            </div>
            <input
              id={`${idPrefix}-city-alias`}
              type="text"
              maxLength={64}
              value={cfg.cityAlias}
              onChange={(e) => onChange({ cityAlias: e.target.value })}
              placeholder="留空显示城市原名（如：公司、家、老家）"
              className="w-full px-3 py-1.5 rounded-lg text-xs bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
            />
          </div>

          {/* Collapsible Manual Coordinates Fine-tuning */}
          <div className="px-3.5 py-2.5">
            <button
              type="button"
              onClick={() => setCoordsOpen((prev) => !prev)}
              className="w-full flex items-center justify-between text-xs font-medium text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] transition cursor-pointer"
            >
              <span className="inline-flex items-center gap-1">
                {coordsOpen ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
                经纬度坐标微调（进阶）
              </span>
              {cfg.lat !== undefined && cfg.lon !== undefined && (
                <span className="text-[10px] font-mono opacity-80">
                  {cfg.lat.toFixed(4)}, {cfg.lon.toFixed(4)}
                </span>
              )}
            </button>

            {coordsOpen && (
              <div className="mt-2.5 space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label
                      htmlFor={`${idPrefix}-lat`}
                      className="block text-[11px] text-[var(--mac-text-secondary)]"
                    >
                      纬度 Latitude (-90 ~ 90)
                    </label>
                    <input
                      id={`${idPrefix}-lat`}
                      type="number"
                      step="0.0001"
                      min={-90}
                      max={90}
                      value={latDraft}
                      onChange={(e) => {
                        setLatDraft(e.target.value);
                        handleCommitCoords(e.target.value, lonDraft);
                      }}
                      placeholder="如 31.2304"
                      className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor={`${idPrefix}-lon`}
                      className="block text-[11px] text-[var(--mac-text-secondary)]"
                    >
                      经度 Longitude (-180 ~ 180)
                    </label>
                    <input
                      id={`${idPrefix}-lon`}
                      type="number"
                      step="0.0001"
                      min={-180}
                      max={180}
                      value={lonDraft}
                      onChange={(e) => {
                        setLonDraft(e.target.value);
                        handleCommitCoords(latDraft, e.target.value);
                      }}
                      placeholder="如 121.4737"
                      className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between text-[11px] text-[var(--mac-text-secondary)]">
                  <span>精确坐标可定位至县区/园区气象网格</span>
                  {(cfg.lat !== undefined || cfg.lon !== undefined) && (
                    <button
                      type="button"
                      onClick={() => {
                        setLatDraft('');
                        setLonDraft('');
                        onChange({ lat: undefined, lon: undefined });
                      }}
                      className="text-[var(--p-c)] hover:underline cursor-pointer shrink-0"
                    >
                      清除坐标
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* SECTION 2: Forecast & Metrics */}
      <section className="space-y-2">
        <div className="flex items-center gap-1.5 px-0.5 text-[11px] font-semibold text-[var(--mac-text-secondary)]">
          <BarChart3 className="w-3.5 h-3.5 text-[var(--p-c)]" />
          <span>预报与实时指标</span>
        </div>

        <div className="bg-mac divide-y divide-[var(--mac-divider)] overflow-hidden">
          {/* Forecast Mode */}
          <div className="px-3.5 py-3 space-y-2.5">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-[var(--mac-text-primary)]">
                预报视图模式
              </span>
              <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="预报视图模式">
                {FORECAST_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleForecastModeChange(opt.value)}
                    className={`px-2 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      cfg.forecastMode === opt.value ? activePillClass : inactivePillClass
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="text-[11px] text-[var(--mac-text-secondary)]">
                4x2 宽卡正面支持一键切换多日预报与 24 小时逐时温度折线图
              </div>
            </div>

            {cfg.forecastMode !== 'off' && (
              <div className="pt-1 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--mac-text-primary)]">
                    多日预报天数
                  </span>
                  <div className="flex items-center gap-1" role="group" aria-label="多日预报天数">
                    {([3, 4, 5] as const).map((days) => (
                      <button
                        key={days}
                        type="button"
                        onClick={() => onChange({ forecastDays: days })}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                          cfg.forecastDays === days ? activePillClass : inactivePillClass
                        }`}
                      >
                        {days} 天
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-medium text-[var(--mac-text-primary)]">
                      显示降水概率
                    </div>
                    <div className="text-[11px] text-[var(--mac-text-secondary)]">
                      在多日与逐时预报节点中标注降雨概率百分比
                    </div>
                  </div>
                  <MacSwitch
                    checked={cfg.showPrecipProb}
                    onChange={(next) => onChange({ showPrecipProb: next })}
                    ariaLabel="显示降水概率"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Metrics Multiselect */}
          <div className="px-3.5 py-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-[var(--mac-text-primary)]">
                  卡片辅助指标
                </span>
                <span className="text-[11px] text-[var(--mac-text-secondary)]">
                  已选 {cfg.metrics.length} 项
                </span>
              </div>
              <div className="flex items-center gap-1">
                {(['compact', 'standard', 'full'] as const).map((presetKey) => {
                  const preset = WEATHER_METRIC_PRESETS[presetKey];
                  return (
                    <button
                      key={presetKey}
                      type="button"
                      onClick={() => onChange({ metrics: [...preset.metrics] })}
                      className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-black/5 dark:bg-white/10 text-[var(--mac-text-secondary)] hover:text-[var(--p-c)] transition cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div role="group" aria-label="卡片辅助指标" className="flex flex-wrap gap-1.5">
              {WEATHER_METRIC_OPTIONS.map((opt) => {
                const active = cfg.metrics.includes(opt.key);
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => toggleMetric(opt.key)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-all cursor-pointer ${
                      active ? activePillClass : inactivePillClass
                    }`}
                  >
                    {active && <Check className="w-3 h-3 stroke-[2.5]" />}
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)] leading-snug">
              按所选顺序在 1x2 / 2x2 / 4x2 卡片中自适应排布（关闭预报时 4x2 可完整展示更多指标）
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 3: Units & Visual Atmosphere */}
      <section className="space-y-2">
        <div className="flex items-center gap-1.5 px-0.5 text-[11px] font-semibold text-[var(--mac-text-secondary)]">
          <Palette className="w-3.5 h-3.5 text-[var(--p-c)]" />
          <span>单位格式与视觉氛围</span>
        </div>

        <div className="bg-mac divide-y divide-[var(--mac-divider)] overflow-hidden">
          {/* Units */}
          <div className="px-3.5 py-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--mac-text-primary)]">温度单位</span>
              <div className="grid grid-cols-2 gap-1 w-36" role="group" aria-label="温度单位">
                {(['C', 'F'] as const).map((u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => onChange({ unit: u })}
                    className={`px-2 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      cfg.unit === u ? activePillClass : inactivePillClass
                    }`}
                  >
                    °{u}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-[var(--mac-text-primary)]">
                  温度显示一位小数
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  开启后显示精确温度（如 22.5°）
                </div>
              </div>
              <MacSwitch
                checked={cfg.showDecimalTemp}
                onChange={(next) => onChange({ showDecimalTemp: next })}
                ariaLabel="温度显示一位小数"
              />
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-[var(--mac-text-primary)]">
                风速单位
              </span>
              <div className="grid grid-cols-4 gap-1" role="group" aria-label="风速单位">
                {WIND_UNIT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChange({ windUnit: opt.value })}
                    className={`px-1.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer truncate ${
                      cfg.windUnit === opt.value ? activePillClass : inactivePillClass
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-[var(--mac-text-primary)]">
                日出日落 / 逐时时间格式
              </span>
              <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="时间格式">
                {TIME_FORMAT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChange({ timeFormat: opt.value })}
                    className={`px-2 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      cfg.timeFormat === opt.value ? activePillClass : inactivePillClass
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Visual Theme & Atmosphere */}
          <div className="px-3.5 py-3 space-y-2.5">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-[var(--mac-text-primary)]">
                天气视觉主题
              </span>
              <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="天气视觉主题">
                {VISUAL_THEME_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChange({ visualTheme: opt.value })}
                    className={`px-2 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      cfg.visualTheme === opt.value ? activePillClass : inactivePillClass
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {shellOverridesBackground && (
                <div className="text-[11px] text-amber-600 dark:text-amber-300 leading-snug">
                  提示：左侧已启用「无边框」或「自定义背板色调」，背景将优先遵循左侧外壳设置
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-[var(--mac-text-primary)]">
                  昼夜图标与夜空配色
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  夜间自动切换月亮图标与深邃夜空色调
                </div>
              </div>
              <MacSwitch
                checked={cfg.dayNightAware}
                onChange={(next) => onChange({ dayNightAware: next })}
                ariaLabel="昼夜图标与夜空配色"
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-[var(--mac-text-primary)] inline-flex items-center gap-1">
                  <Sparkles className="w-3 h-3 text-[var(--p-c)]" />
                  天气氛围微动效
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  晴天柔光、微雨斜线与飘雪氛围，低配模式自动关闭
                </div>
              </div>
              <MacSwitch
                checked={cfg.animatedEffects}
                onChange={(next) => onChange({ animatedEffects: next })}
                ariaLabel="天气氛围微动效"
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-[var(--mac-text-primary)]">
                  显示卡片刷新按钮
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  在 2x2 / 4x2 卡片右上角显示快捷刷新图标
                </div>
              </div>
              <MacSwitch
                checked={cfg.showRefreshButton}
                onChange={(next) => onChange({ showRefreshButton: next })}
                ariaLabel="显示卡片刷新按钮"
              />
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 4: Refresh, Click Behavior & Alerts */}
      <section className="space-y-2">
        <div className="flex items-center gap-1.5 px-0.5 text-[11px] font-semibold text-[var(--mac-text-secondary)]">
          <BellRing className="w-3.5 h-3.5 text-[var(--p-c)]" />
          <span>刷新、交互与异常提醒</span>
        </div>

        <div className="bg-mac divide-y divide-[var(--mac-divider)] overflow-hidden">
          {/* Auto-refresh Interval */}
          <div className="px-3.5 py-3 space-y-1.5">
            <span className="block text-xs font-medium text-[var(--mac-text-primary)]">
              自动刷新间隔
            </span>
            <div className="grid grid-cols-4 gap-1" role="group" aria-label="自动刷新间隔">
              {REFRESH_INTERVAL_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChange({ refreshIntervalMinutes: opt.value })}
                  className={`px-1.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                    cfg.refreshIntervalMinutes === opt.value ? activePillClass : inactivePillClass
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="text-[11px] text-[var(--mac-text-secondary)]">
              标签页退至后台时自动暂停轮询，切回前台自动检查更新
            </div>
          </div>

          {/* Click Action + External Weather Link */}
          <div className="px-3.5 py-3 space-y-2.5">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-[var(--mac-text-primary)]">
                点击卡片行为
              </span>
              <div className="grid grid-cols-4 gap-1" role="group" aria-label="点击卡片行为">
                {CLICK_ACTION_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChange({ clickAction: opt.value })}
                    className={`px-1.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                      cfg.clickAction === opt.value ? activePillClass : inactivePillClass
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {cfg.clickAction === 'external' && (
              <div className="rounded-lg border border-[var(--mac-card-border)] bg-white/55 dark:bg-white/5 p-2.5 space-y-2">
                <div className="space-y-1">
                  <label
                    htmlFor={`${idPrefix}-ext-provider`}
                    className="flex items-center gap-1 text-[11px] font-medium text-[var(--mac-text-primary)]"
                  >
                    <ExternalLink className="w-3 h-3 text-[var(--p-c)]" />
                    外部天气网站
                  </label>
                  <select
                    id={`${idPrefix}-ext-provider`}
                    value={cfg.externalProvider}
                    onChange={(e) =>
                      onChange({ externalProvider: e.target.value as WeatherExternalProvider })
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-white/90 dark:bg-slate-800/90 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50 cursor-pointer"
                  >
                    {WEATHER_EXTERNAL_PROVIDER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label} — {opt.description}
                      </option>
                    ))}
                  </select>
                </div>

                {cfg.externalProvider === 'custom' && (
                  <div className="space-y-1">
                    <label
                      htmlFor={`${idPrefix}-ext-url`}
                      className="block text-[11px] font-medium text-[var(--mac-text-primary)]"
                    >
                      自定义链接模板
                    </label>
                    <input
                      id={`${idPrefix}-ext-url`}
                      type="text"
                      value={cfg.externalUrl}
                      onChange={(e) => onChange({ externalUrl: e.target.value })}
                      placeholder="https://www.windy.com/{lat}/{lon}"
                      className="w-full px-2.5 py-1.5 rounded-lg text-xs font-mono bg-white/85 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
                    />
                    <div className="text-[10px] text-[var(--mac-text-secondary)]">
                      支持占位符 <code>{'{city}'}</code>、<code>{'{lat}'}</code>、
                      <code>{'{lon}'}</code>（仅支持 http:// 或 https://）
                    </div>
                    {!externalUrlValid && (
                      <div className="text-[11px] text-red-600 dark:text-red-300">
                        请输入合法的 http:// 或 https:// 链接地址
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Alerts & Collapsible Thresholds */}
          <div className="px-3.5 py-3 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-[var(--mac-text-primary)]">
                  恶劣天气与异常高亮提醒
                </div>
                <div className="text-[11px] text-[var(--mac-text-secondary)]">
                  雷暴、强降雨、高污染或极端温度达到阈值时在卡片标亮提醒
                </div>
              </div>
              <MacSwitch
                checked={cfg.alertEnabled}
                onChange={(next) => onChange({ alertEnabled: next })}
                ariaLabel="恶劣天气与异常高亮提醒"
              />
            </div>

            {cfg.alertEnabled && (
              <div>
                <button
                  type="button"
                  onClick={() => setAlertsOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)] transition cursor-pointer"
                >
                  {alertsOpen ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  自定义预警阈值（降水 ≥{cfg.alertPrecipThreshold}% / AQI ≥{cfg.alertAqiThreshold} /{' '}
                  {cfg.alertLowTemp}°~{cfg.alertHighTemp}°C）
                </button>

                {alertsOpen && (
                  <div className="mt-2.5 grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label
                        htmlFor={`${idPrefix}-alert-precip`}
                        className="block text-[11px] text-[var(--mac-text-secondary)]"
                      >
                        降雨概率阈值 (%)
                      </label>
                      <input
                        id={`${idPrefix}-alert-precip`}
                        type="number"
                        min={10}
                        max={100}
                        step={5}
                        value={cfg.alertPrecipThreshold}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) {
                            onChange({ alertPrecipThreshold: Math.min(100, Math.max(10, v)) });
                          }
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg text-xs tabular-nums bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor={`${idPrefix}-alert-aqi`}
                        className="block text-[11px] text-[var(--mac-text-secondary)]"
                      >
                        空气质量 AQI 阈值
                      </label>
                      <input
                        id={`${idPrefix}-alert-aqi`}
                        type="number"
                        min={50}
                        max={300}
                        step={10}
                        value={cfg.alertAqiThreshold}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) {
                            onChange({ alertAqiThreshold: Math.min(300, Math.max(50, v)) });
                          }
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg text-xs tabular-nums bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor={`${idPrefix}-alert-high`}
                        className="block text-[11px] text-[var(--mac-text-secondary)]"
                      >
                        高温提醒阈值 (°C)
                      </label>
                      <input
                        id={`${idPrefix}-alert-high`}
                        type="number"
                        min={20}
                        max={50}
                        step={1}
                        value={cfg.alertHighTemp}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) {
                            onChange({ alertHighTemp: Math.min(50, Math.max(20, v)) });
                          }
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg text-xs tabular-nums bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor={`${idPrefix}-alert-low`}
                        className="block text-[11px] text-[var(--mac-text-secondary)]"
                      >
                        低温提醒阈值 (°C)
                      </label>
                      <input
                        id={`${idPrefix}-alert-low`}
                        type="number"
                        min={-30}
                        max={15}
                        step={1}
                        value={cfg.alertLowTemp}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) {
                            onChange({ alertLowTemp: Math.min(15, Math.max(-30, v)) });
                          }
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg text-xs tabular-nums bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/50"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
};
