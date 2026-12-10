import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesktopGrid } from '@/components/desktop/DesktopGrid';
import { EditItemModal } from '@/components/modals/EditItemModal';
import { WeatherWidget } from '@/components/widgets/WeatherWidget';
import { WeatherDetailPopover } from '@/components/widgets/weather/WeatherDetailPopover';
import { setCachedWeather } from '@/components/widgets/weatherCache';
import {
  buildExternalWeatherUrl,
  evaluateWeatherAlerts,
  formatClockLabel,
  formatTemperature,
  formatWindDirection,
  formatWindSpeed,
  resolveWeatherConfig,
} from '@/components/widgets/weather/weatherHelpers';
import { createDefaultDesktopConfig } from '@/data/defaultPresets';
import { normalizeDesktopItemMetadata } from '@/store/desktop/configSanitizer';
import { flushLocalPersistence, useDesktopStore } from '@/store/useDesktopStore';
import { useModalStore } from '@/store/useModalStore';
import type { DesktopItem, WeatherResponse } from '@/types';

const SAMPLE_SHANGHAI_WEATHER: WeatherResponse = {
  city: '上海',
  country: '中国',
  lat: 31.2304,
  lon: 121.4737,
  temperature: 23.6,
  feelsLike: 24.2,
  humidity: 66,
  windSpeed: 15.2,
  windDirection: 135,
  pressure: 1014.6,
  visibility: 16.5,
  precipitation: 0.4,
  isDay: true,
  weatherCode: 1,
  conditionText: '晴间多云',
  icon: 'partly-cloudy',
  uvIndex: 5.5,
  aqi: 118,
  aqiLabel: '轻度污染',
  hourly: [
    { time: '2026-12-10T12:00', temperature: 23.6, weatherCode: 1, precipProb: 20 },
    { time: '2026-12-10T14:00', temperature: 25.1, weatherCode: 0, precipProb: 15 },
    { time: '2026-12-10T16:00', temperature: 24.0, weatherCode: 2, precipProb: 70 },
    { time: '2026-12-10T18:00', temperature: 20.5, weatherCode: 61, precipProb: 80 },
    { time: '2026-12-10T20:00', temperature: 18.2, weatherCode: 3, precipProb: 40 },
  ],
  daily: [
    {
      date: '2026-12-10',
      tempMax: 26,
      tempMin: 16,
      weatherCode: 1,
      conditionText: '晴间多云',
      sunrise: '2026-12-10T06:40',
      sunset: '2026-12-10T16:55',
      precipProb: 72,
      uvIndexMax: 6,
    },
    {
      date: '2026-12-11',
      tempMax: 24,
      tempMin: 15,
      weatherCode: 61,
      conditionText: '小雨',
      precipProb: 65,
    },
    {
      date: '2026-12-12',
      tempMax: 21,
      tempMin: 12,
      weatherCode: 0,
      conditionText: '晴',
      precipProb: 10,
    },
    {
      date: '2026-12-13',
      tempMax: 22,
      tempMin: 13,
      weatherCode: 2,
      conditionText: '多云',
      precipProb: 15,
    },
    {
      date: '2026-12-14',
      tempMax: 25,
      tempMin: 14,
      weatherCode: 0,
      conditionText: '晴',
      precipProb: 5,
    },
  ],
  updatedAt: '2026-12-10T03:00:00.000Z',
  isFallback: false,
};

function setupStoreWithWeather(item: DesktopItem): void {
  window.localStorage.clear();
  const defaults = createDefaultDesktopConfig();
  useDesktopStore.setState({
    pages: [{ id: 'p-weather', name: '主页', items: [item] }],
    currentPage: 0,
    settings: defaults.settings,
    widgetData: {
      ...defaults.widgetData,
      weatherCity: '北京',
    },
    boundUserId: null,
    cloudSyncEnabled: false,
    isPreviewMode: false,
  });
  useModalStore.setState({ activeModal: null, editingItem: null });
}

describe('Weather rich configuration, helpers, sanitizer, and widget integration', () => {
  beforeEach(() => {
    setCachedWeather('上海', { lat: 31.2304, lon: 121.4737 }, SAMPLE_SHANGHAI_WEATHER);
    setCachedWeather('上海', undefined, SAMPLE_SHANGHAI_WEATHER);
    setCachedWeather(
      '北京',
      { lat: 39.9042, lon: 116.4074 },
      {
        ...SAMPLE_SHANGHAI_WEATHER,
        city: '北京',
        lat: 39.9042,
        lon: 116.4074,
      },
    );
    setCachedWeather('北京', undefined, {
      ...SAMPLE_SHANGHAI_WEATHER,
      city: '北京',
      lat: 39.9042,
      lon: 116.4074,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    flushLocalPersistence();
    window.localStorage.clear();
  });

  it('resolves legacy config cleanly and formats temperature, wind, direction, clock, alerts, and external URLs', () => {
    const legacy = resolveWeatherConfig({ city: '上海', showForecast: false });
    expect(legacy.forecastMode).toBe('off');
    expect(legacy.unit).toBe('C');
    expect(legacy.windUnit).toBe('kmh');
    expect(legacy.externalProvider).toBe('bing');

    const defaultBingUrl = buildExternalWeatherUrl(SAMPLE_SHANGHAI_WEATHER, legacy);
    expect(defaultBingUrl).toBe(`https://cn.bing.com/search?q=${encodeURIComponent('上海天气')}`);

    const baiduUrl = buildExternalWeatherUrl(
      SAMPLE_SHANGHAI_WEATHER,
      resolveWeatherConfig({ externalProvider: 'baidu' }),
    );
    expect(baiduUrl).toBe(`https://www.baidu.com/s?wd=${encodeURIComponent('上海天气')}`);

    expect(formatTemperature(23.6, 'C', false, true)).toBe('24°C');
    expect(formatTemperature(23.6, 'C', true, true)).toBe('23.6°C');
    expect(formatTemperature(20, 'F', false, true)).toBe('68°F');

    expect(formatWindSpeed(15.2, 'kmh')).toBe('15km/h');
    expect(formatWindSpeed(14.4, 'ms')).toBe('4.0m/s');
    expect(formatWindSpeed(15.2, 'beaufort')).toBe('3级');
    expect(formatWindSpeed(16.1, 'mph')).toBe('10mph');

    expect(formatWindDirection(135)).toBe('东南风');
    expect(formatClockLabel('16:55', '12h', true)).toBe('4:55 PM');
    expect(formatClockLabel('16:55', '24h', false)).toBe('16:55');

    const alerts = evaluateWeatherAlerts(
      SAMPLE_SHANGHAI_WEATHER,
      resolveWeatherConfig({
        alertEnabled: true,
        alertPrecipThreshold: 60,
        alertAqiThreshold: 100,
      }),
    );
    expect(alerts.some((a) => a.key === 'precip')).toBe(true);
    expect(alerts.some((a) => a.key === 'aqi')).toBe(true);

    const windyUrl = buildExternalWeatherUrl(
      SAMPLE_SHANGHAI_WEATHER,
      resolveWeatherConfig({ clickAction: 'external', externalProvider: 'windy' }),
    );
    expect(windyUrl).toContain('https://www.windy.com/31.2304/121.4737');

    const customUrl = buildExternalWeatherUrl(
      SAMPLE_SHANGHAI_WEATHER,
      resolveWeatherConfig({
        clickAction: 'external',
        externalProvider: 'custom',
        externalUrl: 'https://weather.example.com/{city}?lat={lat}&lon={lon}',
      }),
    );
    expect(customUrl).toBe(
      `https://weather.example.com/${encodeURIComponent('上海')}?lat=31.2304&lon=121.4737`,
    );
  });

  it('sanitizes unsafe weather externalUrl and out-of-range coordinates in normalizeDesktopItemMetadata', () => {
    const cleaned = normalizeDesktopItemMetadata({
      id: 'w-weather-sanitize',
      type: 'widget',
      widgetType: 'weather',
      name: '天气',
      size: '4x2',
      config: {
        city: '上海',
        cityAlias: '公司',
        lat: 999,
        lon: 121.47,
        externalUrl: 'javascript:alert(1)',
        forecastDays: 9,
      },
    });
    expect(cleaned.config?.cityAlias).toBe('公司');
    expect(cleaned.config?.lat).toBeUndefined();
    expect(cleaned.config?.lon).toBeUndefined();
    expect(cleaned.config?.externalUrl).toBeUndefined();
    expect(cleaned.config?.forecastDays).toBe(5);
  });

  it('WeatherWidget (4x2): renders custom alias, extended metrics, alerts, inline daily/hourly switch, and opens config modal from popover gear', async () => {
    const user = userEvent.setup();
    const weatherItem: DesktopItem = {
      id: 'w-weather-rich',
      type: 'widget',
      widgetType: 'weather',
      name: '实时天气',
      size: '4x2',
      config: {
        city: '上海',
        cityAlias: '公司',
        lat: 31.2304,
        lon: 121.4737,
        unit: 'C',
        windUnit: 'beaufort',
        showDecimalTemp: true,
        forecastMode: 'daily',
        forecastDays: 5,
        metrics: ['wind', 'windDirection', 'pressure', 'visibility', 'precipitation'],
        alertEnabled: true,
      },
    };
    setupStoreWithWeather(weatherItem);

    render(<WeatherWidget item={weatherItem} width={364} height={168} />);

    expect(screen.getByText('公司')).toBeTruthy();
    expect(screen.getByText('23.6°C')).toBeTruthy();
    expect(screen.getByText('3级')).toBeTruthy();
    expect(screen.getByText('东南风')).toBeTruthy();
    expect(screen.getByText('1015hPa')).toBeTruthy();
    expect(screen.getByText('未来 5 日预报')).toBeTruthy();

    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    // Inline toggle from daily forecast to 24h hourly trend on 4x2 card face
    await user.click(screen.getByRole('button', { name: '逐时' }));
    expect(screen.getByText('未来逐时趋势')).toBeTruthy();
    expect(screen.getByRole('img', { name: '未来逐时温度趋势' })).toBeTruthy();

    // Split-zone click: clicking city name jumps straight to external weather (using real city name, not alias) without opening popover
    const cityBtn = document.querySelector('[data-weather-city-link="1"]') as HTMLButtonElement;
    expect(cityBtn).toBeTruthy();
    expect(cityBtn.className).not.toContain('-mx-');
    expect(cityBtn.querySelectorAll('svg').length).toBe(1);
    await user.click(cityBtn);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(
      `https://cn.bing.com/search?q=${encodeURIComponent('上海天气')}`,
      '_blank',
      'noopener,noreferrer',
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    // Click card body (non-city area) to open WeatherDetailPopover without triggering window.open
    await user.click(screen.getByText('23.6°C'));
    expect(openSpy).toHaveBeenCalledTimes(1);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('公司 天气详情')).toBeTruthy();
    expect(within(dialog).getByText('(上海)')).toBeTruthy();
    expect(within(dialog).getByText('1015 hPa')).toBeTruthy();
    expect(within(dialog).getByText('能见度 17km')).toBeTruthy();
    expect(within(dialog).getByText('降水 0.4mm')).toBeTruthy();

    await user.click(within(dialog).getByRole('button', { name: '打开天气小组件完整配置' }));
    await waitFor(() => {
      expect(useModalStore.getState().activeModal).toBe('editItem');
      expect(useModalStore.getState().editingItem?.item.id).toBe('w-weather-rich');
    });
  });

  it('EditItemModal (weather): renders WeatherConfigPanel & WeatherLivePreviewCard and saves updated rich config', async () => {
    const user = userEvent.setup();
    const weatherItem: DesktopItem = {
      id: 'w-weather-edit',
      type: 'widget',
      widgetType: 'weather',
      name: '天气',
      size: '4x2',
      config: {
        city: '北京',
        lat: 39.9042,
        lon: 116.4074,
        showForecast: true,
      },
    };
    setupStoreWithWeather(weatherItem);
    useModalStore.getState().openEditItem({ item: weatherItem, pageIndex: 0 });

    const onClose = vi.fn();
    render(<EditItemModal open onClose={onClose} />);

    // Live preview card and grouped weather config sections render
    expect(screen.getByText('实时天气预览')).toBeTruthy();
    expect(screen.getByText('城市与定位')).toBeTruthy();
    expect(screen.getByText('预报与实时指标')).toBeTruthy();
    expect(screen.getByText('单位格式与视觉氛围')).toBeTruthy();
    expect(screen.getByText('刷新、交互与异常提醒')).toBeTruthy();

    // Select popular city "上海" -> updates coordinates cleanly (no stale Beijing coords)
    await user.click(screen.getByRole('button', { name: '上海' }));

    // Enter custom display alias
    const aliasInput = screen.getByLabelText('自定义显示别名');
    await user.type(aliasInput, '张江办公室');

    // Switch wind unit to 蒲福风级, forecast mode to 24h 逐时, and enable decimal temperature
    await user.click(screen.getByRole('button', { name: '蒲福风级' }));
    await user.click(screen.getByRole('button', { name: '24h 逐时' }));
    await user.click(screen.getByRole('switch', { name: '温度显示一位小数' }));

    // External weather provider selector is always visible in default popover mode
    const extProviderSelect = screen.getByLabelText('外部天气网站') as HTMLSelectElement;
    expect(extProviderSelect.value).toBe('bing');
    await user.selectOptions(extProviderSelect, 'baidu');

    // Preview reflects changes immediately before save
    expect(screen.getByText('张江办公室')).toBeTruthy();
    expect(screen.getByText('23.6°C')).toBeTruthy();

    // Save modal and verify persisted item config in store
    await user.click(screen.getByRole('button', { name: '保存修改' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    const saved = useDesktopStore.getState().pages[0]?.items[0];
    expect(saved?.config?.city).toBe('上海');
    expect(saved?.config?.cityAlias).toBe('张江办公室');
    expect(saved?.config?.lat).toBe(31.2304);
    expect(saved?.config?.lon).toBe(121.4737);
    expect(saved?.config?.windUnit).toBe('beaufort');
    expect(saved?.config?.forecastMode).toBe('hourly');
    expect(saved?.config?.showDecimalTemp).toBe(true);
    expect(saved?.config?.externalProvider).toBe('baidu');
  });

  it('WeatherWidget (1x1 & clickAction=none): supports split-zone city click on 1x1 and disables interaction on none', async () => {
    const user = userEvent.setup();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

    const miniItem: DesktopItem = {
      id: 'w-weather-1x1',
      type: 'widget',
      widgetType: 'weather',
      name: '实时天气',
      size: '1x1',
      config: {
        city: '上海',
        lat: 31.2304,
        lon: 121.4737,
        externalProvider: 'baidu',
      },
    };
    setupStoreWithWeather(miniItem);

    const { rerender } = render(<WeatherWidget item={miniItem} width={64} height={64} />);
    const cityBtn = document.querySelector('[data-weather-city-link="1"]') as HTMLButtonElement;
    expect(cityBtn).toBeTruthy();

    await user.click(cityBtn);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(
      `https://www.baidu.com/s?wd=${encodeURIComponent('上海天气')}`,
      '_blank',
      'noopener,noreferrer',
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(screen.getByText('24°'));
    expect(screen.getByRole('dialog')).toBeTruthy();

    const staticItem: DesktopItem = {
      ...miniItem,
      config: { ...miniItem.config, clickAction: 'none' },
    };
    rerender(<WeatherWidget item={staticItem} width={64} height={64} />);
    expect(document.querySelector('[data-weather-city-link="1"]')).toBeNull();
  });

  it('DesktopGrid + ActionPopover: wheel scrolling inside open WeatherDetailPopover does not flip desktop pages', async () => {
    const user = userEvent.setup();
    const weatherItem: DesktopItem = {
      id: 'w-weather-scroll-guard',
      type: 'widget',
      widgetType: 'weather',
      name: '实时天气',
      size: '2x2',
      config: {
        city: '上海',
        lat: 31.2304,
        lon: 121.4737,
      },
    };
    const defaults = createDefaultDesktopConfig();
    useDesktopStore.setState({
      pages: [
        { id: 'p-1', name: '第 1 页', items: [weatherItem] },
        { id: 'p-2', name: '第 2 页', items: [] },
      ],
      currentPage: 0,
      settings: {
        ...defaults.settings,
        layout: {
          ...defaults.settings.layout,
          mode: 'widget',
          scrollSwitchPage: true,
        },
      },
      widgetData: {
        ...defaults.widgetData,
        weatherCity: '上海',
      },
      boundUserId: null,
      cloudSyncEnabled: false,
      isPreviewMode: false,
    });
    useModalStore.setState({
      activeModal: null,
      editingItem: null,
      openFolderId: null,
      contextMenu: null,
    });

    const { container } = render(<DesktopGrid />);
    const gridSection = container.querySelector('[data-desktop-grid="1"]') as HTMLElement;
    expect(gridSection).toBeTruthy();

    // Open WeatherDetailPopover from the lazily loaded WeatherWidget
    const tempText = await screen.findByText('24°C');
    await user.click(tempText);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('上海 天气详情')).toBeTruthy();

    // Wheel inside popover dialog and on its portal backdrop must NOT switch desktop page
    fireEvent.wheel(dialog, { deltaY: 120 });
    expect(useDesktopStore.getState().currentPage).toBe(0);
    expect(screen.getByRole('dialog')).toBeTruthy();

    const backdrop = dialog.parentElement as HTMLElement;
    fireEvent.wheel(backdrop, { deltaY: 120 });
    expect(useDesktopStore.getState().currentPage).toBe(0);

    // Close popover, then wheel on desktop grid should still switch page normally
    await user.click(within(dialog).getByRole('button', { name: '关闭天气详情' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    fireEvent.wheel(gridSection, { deltaY: 120 });
    expect(useDesktopStore.getState().currentPage).toBe(1);
  });

  it('WeatherDetailPopover: converts vertical wheel to horizontal scroll on 24h strip and chains vertically at edges', () => {
    const anchor = document.createElement('div');
    document.body.appendChild(anchor);
    render(
      <WeatherDetailPopover
        open
        anchorEl={anchor}
        data={SAMPLE_SHANGHAI_WEATHER}
        activeCity="上海"
        isInstanceBound
        unit="C"
        loading={false}
        onClose={() => undefined}
        onRefresh={() => undefined}
        onSetUnit={() => undefined}
        onBindCityToCard={() => undefined}
        onResetToGlobalCity={() => undefined}
        onWeatherFetched={() => undefined}
      />,
    );

    const strip = document.querySelector('[data-weather-hourly-strip="1"]') as HTMLDivElement;
    expect(strip).toBeTruthy();

    Object.defineProperty(strip, 'scrollWidth', { value: 600, configurable: true });
    Object.defineProperty(strip, 'clientWidth', { value: 300, configurable: true });
    strip.scrollLeft = 0;

    // Scrolling up at left edge yields to vertical popover scrolling (not prevented)
    const upAtLeft = new WheelEvent('wheel', { deltaY: -80, cancelable: true, bubbles: true });
    strip.dispatchEvent(upAtLeft);
    expect(upAtLeft.defaultPrevented).toBe(false);
    expect(strip.scrollLeft).toBe(0);

    // Scrolling down converts to rightward horizontal scroll
    const downMid = new WheelEvent('wheel', { deltaY: 120, cancelable: true, bubbles: true });
    strip.dispatchEvent(downMid);
    expect(downMid.defaultPrevented).toBe(true);
    expect(strip.scrollLeft).toBe(120);

    // Scrolling further right clamps to maxScrollLeft (300)
    const downToEnd = new WheelEvent('wheel', { deltaY: 250, cancelable: true, bubbles: true });
    strip.dispatchEvent(downToEnd);
    expect(downToEnd.defaultPrevented).toBe(true);
    expect(strip.scrollLeft).toBe(300);

    // Once at right edge, further downward wheel yields back to outer popover vertical scroll
    const downAtRight = new WheelEvent('wheel', { deltaY: 80, cancelable: true, bubbles: true });
    strip.dispatchEvent(downAtRight);
    expect(downAtRight.defaultPrevented).toBe(false);

    // Scrolling up from right edge moves back left
    const upFromRight = new WheelEvent('wheel', { deltaY: -100, cancelable: true, bubbles: true });
    strip.dispatchEvent(upFromRight);
    expect(upFromRight.defaultPrevented).toBe(true);
    expect(strip.scrollLeft).toBe(200);

    anchor.remove();
  });
});
