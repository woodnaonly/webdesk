import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  CloudSun,
  Crosshair,
  Globe2,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { widgetApi } from '@/api/endpoints';
import { toast } from '@/components/desktop/ToastContainer';
import { setCachedWeather } from '@/components/widgets/weatherCache';
import {
  POPULAR_CITIES,
  formatCandidateSubtext,
  matchLocalPopularCities,
} from '@/components/widgets/weather/weatherHelpers';
import {
  GLOBAL_TIMEZONES,
  type TimezonePresetItem,
  getAllSearchableTimezones,
  resolveClockZoneDisplayLabel,
  resolveEffectiveClockZones,
  resolveZonedTime,
} from '@/components/widgets/world-clock/worldClockUtils';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '@/store/useDesktopStore';
import {
  type ClockZoneItem,
  MAX_CLOCK_ZONES,
  type WeatherCityCandidate,
  type WeatherCoords,
} from '@/types';

export interface ClockZonesEditorProps {
  variant: 'settings' | 'popover';
}

const MAX_TIMEZONE_RESULTS = 40;

function filterTimezoneList(
  query: string,
  allTimezones: ReadonlyArray<TimezonePresetItem>,
): ReadonlyArray<TimezonePresetItem> {
  const clean = query.trim().toLowerCase();
  if (!clean) return GLOBAL_TIMEZONES;
  const matched: TimezonePresetItem[] = [];
  for (const item of allTimezones) {
    if (
      item.label.toLowerCase().includes(clean) ||
      item.enLabel.toLowerCase().includes(clean) ||
      item.tz.toLowerCase().includes(clean) ||
      (item.region?.toLowerCase().includes(clean) ?? false) ||
      (item.keywords?.toLowerCase().includes(clean) ?? false)
    ) {
      matched.push(item);
      if (matched.length >= MAX_TIMEZONE_RESULTS) break;
    }
  }
  return matched;
}

function createClockZoneId(existingIds: Set<string>, timezone: string): string {
  const slug = timezone
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
  const base = slug ? `tz-${slug}` : 'tz-zone';
  if (!existingIds.has(base)) return base;
  for (let idx = 2; idx <= 99; idx += 1) {
    const candidate = `${base}-${idx}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `tz-${Date.now()}`;
}

export const ClockZonesEditor: React.FC<ClockZonesEditorProps> = ({ variant }) => {
  const { t, locale } = useI18n();
  const clock = useDesktopStore((s) => s.settings.clock);
  const legacyWeatherCity = useDesktopStore((s) => s.widgetData.weatherCity || '北京');
  const legacyWeatherCoords = useDesktopStore((s) => s.widgetData.weatherCoords);
  const updateSettings = useDesktopStore((s) => s.updateSettings);

  const zones = useMemo(
    () =>
      resolveEffectiveClockZones(clock.zones, {
        showNaturalWeather: clock.showNaturalWeather,
        legacyWeatherCity,
        legacyWeatherCoords,
      }),
    [clock.zones, clock.showNaturalWeather, legacyWeatherCity, legacyWeatherCoords],
  );

  const allTimezones = useMemo(() => getAllSearchableTimezones(), []);

  const [now, setNow] = useState(() => new Date());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [addingOpen, setAddingOpen] = useState(false);
  const [addQuery, setAddQuery] = useState('');
  const [tzQuery, setTzQuery] = useState('');
  const [cityQuery, setCityQuery] = useState('');
  const [cityResults, setCityResults] = useState<WeatherCityCandidate[]>([]);
  const [searchingCity, setSearchingCity] = useState(false);
  const [locating, setLocating] = useState(false);
  const [cityError, setCityError] = useState<string | null>(null);
  const citySearchSeqRef = useRef(0);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const selectEditingZone = (nextId: string | null) => {
    setEditingId(nextId);
    setTzQuery('');
    setCityQuery('');
    setCityResults([]);
    setSearchingCity(false);
    setCityError(null);
  };

  // Debounced global weather city search for the currently expanded zone
  useEffect(() => {
    if (!editingId) return;
    const trimmed = cityQuery.trim();
    setCityError(null);
    if (!trimmed) {
      citySearchSeqRef.current += 1;
      setCityResults([]);
      setSearchingCity(false);
      return;
    }

    const seq = ++citySearchSeqRef.current;
    setSearchingCity(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await widgetApi.searchWeatherCities(trimmed);
        if (seq !== citySearchSeqRef.current) return;
        setCityResults(res.items ?? []);
      } catch {
        if (seq !== citySearchSeqRef.current) return;
        setCityResults(matchLocalPopularCities(trimmed));
      } finally {
        if (seq === citySearchSeqRef.current) {
          setSearchingCity(false);
        }
      }
    }, 220);

    return () => window.clearTimeout(timer);
  }, [cityQuery, editingId]);

  const commitZones = (nextZones: ClockZoneItem[]) => {
    updateSettings({ clock: { zones: nextZones } });
  };

  const patchZone = (id: string, patch: Partial<ClockZoneItem>) => {
    const next = zones.map((z) => {
      if (z.id !== id) return z;
      const merged: ClockZoneItem = {
        ...z,
        ...patch,
      };
      if (!merged.label?.trim()) {
        delete merged.label;
      }
      if (!merged.weatherCity?.trim()) {
        delete merged.weatherCity;
        delete merged.weatherCoords;
      }
      return merged;
    });
    commitZones(next);
  };

  const handleAddZone = (preset: TimezonePresetItem) => {
    if (zones.length >= MAX_CLOCK_ZONES) return;
    const existingIds = new Set(zones.map((z) => z.id));
    const newZone: ClockZoneItem = {
      id: createClockZoneId(existingIds, preset.tz),
      timezone: preset.tz,
    };
    const next = [...zones, newZone];
    commitZones(next);
    setAddingOpen(false);
    setAddQuery('');
    selectEditingZone(newZone.id);
  };

  const handleRemoveZone = (id: string) => {
    if (zones.length <= 1) return;
    const next = zones.filter((z) => z.id !== id);
    commitZones(next);
    if (editingId === id) {
      selectEditingZone(null);
    }
  };

  const handleMoveZone = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= zones.length) return;
    const next = [...zones];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    commitZones(next);
  };

  const handleBindCityCandidate = (zoneId: string, cand: WeatherCityCandidate) => {
    const coords: WeatherCoords = { lat: cand.lat, lon: cand.lon };
    patchZone(zoneId, {
      weatherCity: cand.name,
      weatherCoords: coords,
    });
    setCityQuery('');
    setCityResults([]);
    setCityError(null);
  };

  const handleClearWeather = (zoneId: string) => {
    patchZone(zoneId, {
      weatherCity: undefined,
      weatherCoords: undefined,
    });
    setCityError(null);
  };

  const handleLocateCity = (zoneId: string) => {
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
          setCachedWeather(resolvedName, coords, fetched, { persistSunTimes: false });
          patchZone(zoneId, {
            weatherCity: resolvedName,
            weatherCoords: coords,
          });
          setCityQuery('');
          toast.success(`已定位天气城市为「${resolvedName}」`);
        } catch {
          setCityError('已获取经纬度，但拉取天气城市失败，请稍后重试');
        } finally {
          setLocating(false);
        }
      },
      (geoErr) => {
        setLocating(false);
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setCityError('定位权限被拒绝，请在浏览器允许位置权限或手动搜索城市');
        } else {
          setCityError('暂时无法获取当前位置，请手动搜索城市');
        }
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 5 * 60 * 1000 },
    );
  };

  const addCandidates = useMemo(
    () => filterTimezoneList(addQuery, allTimezones),
    [addQuery, allTimezones],
  );
  const editTzCandidates = useMemo(
    () => filterTimezoneList(tzQuery, allTimezones),
    [tzQuery, allTimezones],
  );

  const hasAnyBoundWeather = zones.some((z) => Boolean(z.weatherCity?.trim()));
  const canAddMore = zones.length < MAX_CLOCK_ZONES;

  const isPopover = variant === 'popover';
  const surfaceRow = isPopover
    ? 'bg-white/6 border border-white/12 text-white'
    : 'bg-white/60 dark:bg-white/6 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)]';
  const subText = isPopover ? 'text-white/55' : 'text-[var(--mac-text-secondary)]';
  const inputCls = isPopover
    ? 'bg-white/8 border border-white/15 text-white placeholder:text-white/40 focus:border-[var(--p-c)]'
    : 'bg-white/80 dark:bg-white/10 border border-[var(--mac-card-border)] text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)]/70 focus:border-[var(--p-c)]';
  const subtleBtn = isPopover
    ? 'bg-white/8 hover:bg-white/16 text-white/80 hover:text-white'
    : 'bg-black/5 dark:bg-white/8 hover:bg-black/10 dark:hover:bg-white/15 text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]';
  const chipCls = isPopover
    ? 'bg-white/8 hover:bg-white/18 text-white/85 border border-white/12'
    : 'bg-white/75 dark:bg-white/10 hover:border-[var(--p-c)]/50 text-[var(--mac-text-primary)] border border-[var(--mac-card-border)]';

  return (
    <div className="space-y-2.5">
      {/* Bound weather notice when global natural weather switch is off */}
      {hasAnyBoundWeather && !clock.showNaturalWeather && (
        <div
          className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-[11px] ${
            isPopover
              ? 'bg-amber-500/15 border border-amber-400/25 text-amber-100'
              : 'bg-amber-500/10 border border-amber-500/25 text-amber-800 dark:text-amber-200'
          }`}
        >
          <span>{t('clock.zones.weatherDisabledHint')}</span>
          <button
            type="button"
            onClick={() => updateSettings({ clock: { showNaturalWeather: true } })}
            className="shrink-0 rounded-lg bg-[var(--p-c)] px-2.5 py-1 text-[11px] font-medium text-white hover:brightness-95 transition cursor-pointer"
          >
            {t('clock.zones.weatherEnableNow')}
          </button>
        </div>
      )}

      {/* Existing zones list */}
      <div className="space-y-2">
        {zones.map((zone, index) => {
          const displayLabel = resolveClockZoneDisplayLabel(zone, locale);
          const preview = resolveZonedTime(now, zone.timezone, clock.format24h, false, locale);
          const isEditing = editingId === zone.id;
          const tzSubtitle =
            zone.timezone === 'local' ? t('clock.zones.localSystem') : zone.timezone;

          return (
            <div key={zone.id} className={`rounded-xl transition-colors ${surfaceRow}`}>
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Globe2
                      className={`w-3.5 h-3.5 shrink-0 ${
                        isPopover ? 'text-sky-300' : 'text-[var(--p-c)]'
                      }`}
                    />
                    <span className="text-xs font-semibold truncate">{displayLabel}</span>
                    {!preview.isSameOffsetAsLocal && (
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-full tabular-nums shrink-0 ${
                          isPopover
                            ? 'bg-white/10 text-sky-200'
                            : 'bg-[var(--p-c)]/12 text-[var(--p-c)]'
                        }`}
                      >
                        {preview.dayDiffLabel} · {preview.offsetDiffLabel}
                      </span>
                    )}
                  </div>
                  <div
                    className={`mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] ${subText}`}
                  >
                    <span className="truncate">{tzSubtitle}</span>
                    {zone.weatherCity && (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] ${
                          isPopover
                            ? 'bg-sky-400/18 text-sky-200'
                            : 'bg-sky-500/12 text-sky-700 dark:text-sky-300'
                        }`}
                      >
                        <CloudSun className="w-2.5 h-2.5 shrink-0" />
                        <span>{zone.weatherCity}</span>
                      </span>
                    )}
                  </div>
                </div>

                {/* Live time + controls */}
                <div className="flex items-center gap-1 shrink-0">
                  <span className="text-xs font-semibold tabular-nums mr-1">
                    {preview.timeText}
                    {preview.period ? ` ${preview.period}` : ''}
                  </span>
                  <button
                    type="button"
                    disabled={index === 0}
                    onClick={() => handleMoveZone(index, -1)}
                    aria-label={`${t('clock.zones.moveUp')} ${displayLabel}`}
                    title={t('clock.zones.moveUp')}
                    className={`p-1 rounded-md transition cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${subtleBtn}`}
                  >
                    <ChevronUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={index === zones.length - 1}
                    onClick={() => handleMoveZone(index, 1)}
                    aria-label={`${t('clock.zones.moveDown')} ${displayLabel}`}
                    title={t('clock.zones.moveDown')}
                    className={`p-1 rounded-md transition cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${subtleBtn}`}
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddingOpen(false);
                      selectEditingZone(isEditing ? null : zone.id);
                    }}
                    aria-label={
                      isEditing ? t('clock.zones.done') : `${t('clock.zones.edit')} ${displayLabel}`
                    }
                    title={isEditing ? t('clock.zones.done') : t('clock.zones.edit')}
                    className={`p-1 rounded-md transition cursor-pointer ${
                      isEditing ? 'bg-[var(--p-c)] text-white' : subtleBtn
                    }`}
                  >
                    {isEditing ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Pencil className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={zones.length <= 1}
                    onClick={() => handleRemoveZone(zone.id)}
                    aria-label={`${t('clock.zones.remove')} ${displayLabel}`}
                    title={
                      zones.length <= 1 ? t('clock.zones.minOneHint') : t('clock.zones.remove')
                    }
                    className={`p-1 rounded-md transition cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                      isPopover
                        ? 'bg-white/8 hover:bg-rose-500/30 text-white/75 hover:text-rose-200'
                        : 'bg-black/5 dark:bg-white/8 hover:bg-rose-500/15 text-[var(--mac-text-secondary)] hover:text-rose-500'
                    }`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Inline expanded editor */}
              {isEditing && (
                <div
                  className={`px-3 pb-3 pt-2.5 space-y-3 border-t ${
                    isPopover ? 'border-white/10' : 'border-[var(--mac-card-border)]'
                  }`}
                >
                  {/* Custom Display Name */}
                  <div className="space-y-1">
                    <label
                      htmlFor={`clock-zone-label-${zone.id}`}
                      className={`block text-[11px] font-medium ${subText}`}
                    >
                      {locale === 'en-US' ? 'Display Name' : '显示名称'}
                    </label>
                    <input
                      id={`clock-zone-label-${zone.id}`}
                      type="text"
                      maxLength={40}
                      value={zone.label ?? ''}
                      onChange={(e) => patchZone(zone.id, { label: e.target.value })}
                      placeholder={t('clock.zones.labelPlaceholder')}
                      className={`w-full rounded-lg px-2.5 py-1.5 text-xs focus:outline-none ${inputCls}`}
                    />
                  </div>

                  {/* IANA Timezone Selector */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`clock-zone-tz-search-${zone.id}`}
                      className={`block text-[11px] font-medium ${subText}`}
                    >
                      {locale === 'en-US' ? 'Timezone (IANA)' : '选择时区（IANA）'}
                    </label>
                    <div className="relative">
                      <Search
                        className={`w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none ${subText}`}
                      />
                      <input
                        id={`clock-zone-tz-search-${zone.id}`}
                        type="text"
                        value={tzQuery}
                        onChange={(e) => setTzQuery(e.target.value)}
                        placeholder={t('clock.zones.tzSearchPlaceholder')}
                        aria-label={t('clock.zones.tzSearchPlaceholder')}
                        className={`w-full rounded-lg pl-8 pr-7 py-1.5 text-xs focus:outline-none ${inputCls}`}
                      />
                      {tzQuery && (
                        <button
                          type="button"
                          onClick={() => setTzQuery('')}
                          className={`absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer ${subText}`}
                          aria-label={t('common.close')}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <div className="max-h-36 overflow-y-auto mac-scrollbar space-y-1 pr-0.5">
                      {editTzCandidates.length === 0 ? (
                        <div className={`py-3 text-center text-[11px] ${subText}`}>
                          {t('clock.zones.tzEmpty')}
                        </div>
                      ) : (
                        editTzCandidates.map((preset) => {
                          const pPreview = resolveZonedTime(
                            now,
                            preset.tz,
                            clock.format24h,
                            false,
                            locale,
                          );
                          const selected = zone.timezone === preset.tz;
                          return (
                            <button
                              key={`${preset.tz}-${preset.label}`}
                              type="button"
                              onClick={() => patchZone(zone.id, { timezone: preset.tz })}
                              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs transition cursor-pointer ${
                                selected
                                  ? 'bg-[var(--p-c)] text-white font-medium'
                                  : isPopover
                                    ? 'bg-white/6 hover:bg-white/14 text-white/85'
                                    : 'bg-black/[0.03] dark:bg-white/6 hover:bg-black/[0.07] dark:hover:bg-white/12 text-[var(--mac-text-primary)]'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="truncate">
                                  {locale === 'en-US' ? preset.enLabel : preset.label}
                                </div>
                                <div
                                  className={`text-[10px] truncate ${
                                    selected ? 'text-white/80' : subText
                                  }`}
                                >
                                  {preset.tz === 'local' ? t('clock.zones.localSystem') : preset.tz}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                                <span
                                  className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                                    selected
                                      ? 'bg-black/20 text-white'
                                      : isPopover
                                        ? 'bg-white/10 text-sky-200'
                                        : 'bg-[var(--p-c)]/10 text-[var(--p-c)]'
                                  }`}
                                >
                                  {pPreview.offsetDiffLabel}
                                </span>
                                <span className="font-semibold">
                                  {pPreview.timeText}
                                  {pPreview.period ? ` ${pPreview.period}` : ''}
                                </span>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Optional Independent Weather City */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className={`text-[11px] font-medium ${subText}`}>
                        {zone.weatherCity
                          ? t('clock.zones.weatherBound', { city: zone.weatherCity })
                          : t('clock.zones.weatherUnbound')}
                      </span>
                      {zone.weatherCity && (
                        <button
                          type="button"
                          onClick={() => handleClearWeather(zone.id)}
                          className={`text-[11px] px-2 py-0.5 rounded-md transition cursor-pointer ${
                            isPopover
                              ? 'bg-rose-500/20 hover:bg-rose-500/35 text-rose-200'
                              : 'bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-300'
                          }`}
                        >
                          {t('clock.zones.weatherClear')}
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <div className="relative flex-1 min-w-0">
                        <MapPin
                          className={`w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none ${subText}`}
                        />
                        <input
                          type="text"
                          value={cityQuery}
                          onChange={(e) => setCityQuery(e.target.value)}
                          placeholder={t('clock.zones.weatherSearchPlaceholder')}
                          aria-label={t('clock.zones.weatherSearchPlaceholder')}
                          className={`w-full rounded-lg pl-8 pr-7 py-1.5 text-xs focus:outline-none ${inputCls}`}
                        />
                        {searchingCity && (
                          <Loader2
                            className={`w-3.5 h-3.5 animate-spin absolute right-2 top-1/2 -translate-y-1/2 ${subText}`}
                          />
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={locating}
                        onClick={() => handleLocateCity(zone.id)}
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition cursor-pointer shrink-0 disabled:opacity-50 ${subtleBtn}`}
                      >
                        {locating ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Crosshair className="w-3.5 h-3.5" />
                        )}
                        <span>{t('clock.zones.weatherLocate')}</span>
                      </button>
                    </div>

                    {cityError && <div className="text-[11px] text-rose-400">{cityError}</div>}

                    {/* Search results or popular cities quick-pick */}
                    {cityQuery.trim() ? (
                      cityResults.length > 0 ? (
                        <div className="max-h-32 overflow-y-auto mac-scrollbar space-y-1 pr-0.5">
                          {cityResults.map((cand) => (
                            <button
                              key={`${cand.name}-${cand.lat}-${cand.lon}`}
                              type="button"
                              onClick={() => handleBindCityCandidate(zone.id, cand)}
                              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs transition cursor-pointer ${
                                isPopover
                                  ? 'bg-white/6 hover:bg-white/14 text-white/90'
                                  : 'bg-black/[0.03] dark:bg-white/6 hover:bg-black/[0.07] dark:hover:bg-white/12 text-[var(--mac-text-primary)]'
                              }`}
                            >
                              <span className="font-medium truncate">{cand.name}</span>
                              <span className={`text-[10px] truncate ${subText}`}>
                                {formatCandidateSubtext(cand)}
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        !searchingCity && (
                          <div className={`text-[11px] py-1 ${subText}`}>
                            {locale === 'en-US'
                              ? `No city found for "${cityQuery.trim()}"`
                              : `未找到匹配城市「${cityQuery.trim()}」`}
                          </div>
                        )
                      )
                    ) : (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {POPULAR_CITIES.map((cand) => {
                          const active = zone.weatherCity === cand.name;
                          return (
                            <button
                              key={cand.name}
                              type="button"
                              onClick={() => handleBindCityCandidate(zone.id, cand)}
                              className={`px-2 py-0.5 rounded-full text-[11px] transition cursor-pointer ${
                                active
                                  ? 'bg-[var(--p-c)] text-white border border-[var(--p-c)]'
                                  : chipCls
                              }`}
                            >
                              {cand.name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Add new timezone section */}
      {addingOpen ? (
        <div className={`rounded-xl p-3 space-y-2 ${surfaceRow}`}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold">{t('clock.zones.add')}</span>
            <button
              type="button"
              onClick={() => {
                setAddingOpen(false);
                setAddQuery('');
              }}
              className={`p-1 rounded-md cursor-pointer ${subtleBtn}`}
              aria-label={t('common.cancel')}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="relative">
            <Search
              className={`w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none ${subText}`}
            />
            <input
              type="text"
              value={addQuery}
              onChange={(e) => setAddQuery(e.target.value)}
              placeholder={t('clock.zones.tzSearchPlaceholder')}
              aria-label={t('clock.zones.tzSearchPlaceholder')}
              className={`w-full rounded-lg pl-8 pr-7 py-1.5 text-xs focus:outline-none ${inputCls}`}
            />
            {addQuery && (
              <button
                type="button"
                onClick={() => setAddQuery('')}
                className={`absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer ${subText}`}
                aria-label={t('common.close')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <div className="max-h-44 overflow-y-auto mac-scrollbar space-y-1 pr-0.5">
            {addCandidates.length === 0 ? (
              <div className={`py-4 text-center text-xs ${subText}`}>
                {t('clock.zones.tzEmpty')}
              </div>
            ) : (
              addCandidates.map((preset) => {
                const pPreview = resolveZonedTime(now, preset.tz, clock.format24h, false, locale);
                return (
                  <button
                    key={`${preset.tz}-${preset.label}`}
                    type="button"
                    onClick={() => handleAddZone(preset)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs transition cursor-pointer ${
                      isPopover
                        ? 'bg-white/6 hover:bg-white/14 text-white/90'
                        : 'bg-black/[0.03] dark:bg-white/6 hover:bg-black/[0.07] dark:hover:bg-white/12 text-[var(--mac-text-primary)]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">
                        {locale === 'en-US' ? preset.enLabel : preset.label}
                      </div>
                      <div className={`text-[10px] truncate ${subText}`}>
                        {preset.tz === 'local' ? t('clock.zones.localSystem') : preset.tz}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                          isPopover
                            ? 'bg-white/10 text-sky-200'
                            : 'bg-[var(--p-c)]/10 text-[var(--p-c)]'
                        }`}
                      >
                        {pPreview.offsetDiffLabel}
                      </span>
                      <span className="font-semibold">
                        {pPreview.timeText}
                        {pPreview.period ? ` ${pPreview.period}` : ''}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={!canAddMore}
          onClick={() => {
            selectEditingZone(null);
            setAddingOpen(true);
          }}
          className={`w-full flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-medium transition cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
            canAddMore ? 'bg-[var(--p-c)] text-white hover:brightness-95 shadow-sm' : subtleBtn
          }`}
        >
          <Plus className="w-3.5 h-3.5" />
          <span>
            {canAddMore
              ? `${t('clock.zones.add')} (${zones.length}/${MAX_CLOCK_ZONES})`
              : t('clock.zones.limitReached', { max: MAX_CLOCK_ZONES })}
          </span>
        </button>
      )}
    </div>
  );
};
