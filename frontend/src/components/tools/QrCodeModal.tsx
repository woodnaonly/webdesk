import { DEFAULT_OFFICIAL_SERVER_URL } from '@webdesk/shared';
import type React from 'react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowLeftRight,
  BadgeInfo,
  Check,
  Contact,
  Copy,
  Download,
  FileCode2,
  Globe,
  Mail,
  QrCode,
  Type,
  Wifi,
} from 'lucide-react';
import { MacCloseButton, ModalShell } from '@/components/modals/ModalShell';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { downloadTextFile } from '@/utils/bookmarks';
import {
  type QrModeTab,
  type VcardQrFields,
  type WifiEncryption,
  type WifiQrFields,
  buildVcardQrPayload,
  buildWifiQrPayload,
  compositeCenterBadgeOntoPng,
  injectCenterBadgeIntoSvg,
} from './qrCodeBuilders';

export interface QrCodeModalProps {
  onClose: () => void;
}

type ErrorCorrectionLevel = 'L' | 'M' | 'Q' | 'H';

const DEFAULT_QR_URL = `${DEFAULT_OFFICIAL_SERVER_URL}/`;
const QR_REDRAW_DEBOUNCE_MS = 150;

const EC_LEVELS: Array<{ id: ErrorCorrectionLevel; label: string; desc: string }> = [
  { id: 'L', label: 'L (7%)', desc: '简洁' },
  { id: 'M', label: 'M (15%)', desc: '均衡' },
  { id: 'Q', label: 'Q (25%)', desc: '较强' },
  { id: 'H', label: 'H (30%)', desc: '最高' },
];

const COLOR_PRESETS = [
  { label: '经典黑白', fg: '#111827', bg: '#ffffff' },
  { label: '深海蓝', fg: '#1d4ed8', bg: '#eff6ff' },
  { label: '翡翠绿', fg: '#047857', bg: '#ecfdf5' },
  { label: '温暖橙', fg: '#c2410c', bg: '#fff7ed' },
  { label: '暗夜金', fg: '#f8fafc', bg: '#0f172a' },
];

const QUICK_TEMPLATES = [
  { label: '网址', icon: Globe, value: DEFAULT_QR_URL },
  { label: '纯文本', icon: Type, value: '欢迎使用 WebDesk 云桌面！' },
  { label: '邮箱', icon: Mail, value: 'mailto:hello@example.com?subject=你好' },
];

const MODE_TABS: ReadonlyArray<{
  id: QrModeTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'text', label: '网址 / 文本', icon: Globe },
  { id: 'wifi', label: 'Wi-Fi', icon: Wifi },
  { id: 'vcard', label: '名片 vCard', icon: Contact },
];

export const QrCodeModal: React.FC<QrCodeModalProps> = ({ onClose }) => {
  const tipTimerRef = useRef<number | null>(null);
  const { copy: copyText } = useCopyToClipboard(1600);

  const textInputId = useId();
  const fgColorId = useId();
  const bgColorId = useId();
  const sizeSliderId = useId();
  const marginSliderId = useId();
  const badgeInputId = useId();

  const [modeTab, setModeTab] = useState<QrModeTab>('text');
  const [text, setText] = useState(DEFAULT_QR_URL);
  const [wifi, setWifi] = useState<WifiQrFields>({
    ssid: '',
    password: '',
    encryption: 'WPA',
    hidden: false,
  });
  const [vcard, setVcard] = useState<VcardQrFields>({
    fullName: '',
    phone: '',
    email: '',
    org: '',
    title: '',
    url: '',
  });
  const [centerBadge, setCenterBadge] = useState('');

  const [fgColor, setFgColor] = useState('#111827');
  const [bgColor, setBgColor] = useState('#ffffff');
  const [size, setSize] = useState(280);
  const [margin, setMargin] = useState(2);
  const [ecLevel, setEcLevel] = useState<ErrorCorrectionLevel>('M');

  const [dataUrl, setDataUrl] = useState<string>('');
  const [badgeBakedInPng, setBadgeBakedInPng] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [copiedTip, setCopiedTip] = useState<string | null>(null);

  const effectivePayload = useMemo(() => {
    if (modeTab === 'wifi') return buildWifiQrPayload(wifi);
    if (modeTab === 'vcard') return buildVcardQrPayload(vcard);
    return text.trim();
  }, [modeTab, text, wifi, vcard]);

  const effectiveEcLevel: ErrorCorrectionLevel = centerBadge.trim() ? 'H' : ecLevel;

  useEffect(() => {
    return () => {
      if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const content = effectivePayload;
    if (!content) {
      setDataUrl('');
      setBadgeBakedInPng(false);
      setGenError(null);
      return;
    }

    const timer = window.setTimeout(() => {
      QRCode.toDataURL(content, {
        width: size,
        margin,
        errorCorrectionLevel: effectiveEcLevel,
        color: {
          dark: fgColor,
          light: bgColor,
        },
      })
        .then(async (rawUrl) => {
          if (cancelled) return;
          if (centerBadge.trim()) {
            const composited = await compositeCenterBadgeOntoPng(
              rawUrl,
              centerBadge,
              size,
              fgColor,
              bgColor,
            );
            if (!cancelled) {
              setDataUrl(composited.dataUrl);
              setBadgeBakedInPng(composited.baked);
              setGenError(null);
            }
          } else {
            setDataUrl(rawUrl);
            setBadgeBakedInPng(false);
            setGenError(null);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setDataUrl('');
            setBadgeBakedInPng(false);
            setGenError(err instanceof Error ? err.message : '生成二维码失败');
          }
        });
    }, QR_REDRAW_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [effectivePayload, fgColor, bgColor, size, margin, effectiveEcLevel, centerBadge]);

  const flashTip = (msg: string) => {
    setCopiedTip(msg);
    if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
    tipTimerRef.current = window.setTimeout(() => {
      tipTimerRef.current = null;
      setCopiedTip(null);
    }, 1800);
  };

  const handleDownloadPng = () => {
    if (!dataUrl) return;
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `webdesk-qrcode-${size}px.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    flashTip('已下载 PNG');
  };

  const handleDownloadSvg = async () => {
    const content = effectivePayload;
    if (!content) return;
    try {
      const rawSvg = await QRCode.toString(content, {
        type: 'svg',
        width: size,
        margin,
        errorCorrectionLevel: effectiveEcLevel,
        color: {
          dark: fgColor,
          light: bgColor,
        },
      });
      const finalSvg = centerBadge.trim()
        ? injectCenterBadgeIntoSvg(rawSvg, centerBadge, fgColor, bgColor)
        : rawSvg;
      downloadTextFile('webdesk-qrcode.svg', finalSvg, 'image/svg+xml;charset=utf-8');
      flashTip('已下载 SVG');
    } catch {
      flashTip('导出 SVG 失败');
    }
  };

  const handleCopyImage = async () => {
    if (!dataUrl) return;
    try {
      const response = await fetch(dataUrl);
      const blob = await response.blob();
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        flashTip('已复制二维码图片');
        return;
      }
      const ok = await copyText(dataUrl);
      flashTip(ok ? '已复制图片 Data URL' : '复制失败，请使用下载 PNG');
    } catch {
      const ok = await copyText(dataUrl);
      flashTip(ok ? '已复制图片 Data URL' : '复制失败，请使用下载 PNG');
    }
  };

  const handleSwapColors = () => {
    setFgColor(bgColor);
    setBgColor(fgColor);
  };

  return (
    <ModalShell
      open
      onClose={onClose}
      ariaLabel="二维码实时生成器"
      className="w-[880px] h-[640px] max-w-[95vw] max-h-[90vh] rounded-2xl flex flex-col mac-window-content"
    >
      {/* Titlebar */}
      <div className="h-12 px-4 flex items-center justify-between border-b border-[var(--mac-divider)] mac-sidebar shrink-0">
        <div className="flex items-center gap-2.5">
          <MacCloseButton onClick={onClose} title="关闭二维码生成器" />
          <div className="flex items-center gap-1.5 ml-1">
            <div className="w-6 h-6 rounded-lg bg-indigo-500/18 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
              <QrCode className="w-3.5 h-3.5" />
            </div>
            <span className="text-sm font-semibold">二维码实时生成器</span>
          </div>
        </div>

        {copiedTip && (
          <span className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 font-medium">
            <Check className="w-3.5 h-3.5" />
            {copiedTip}
          </span>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-12 divide-y md:divide-y-0 md:divide-x divide-[var(--mac-divider)] overflow-y-auto md:overflow-hidden mac-scrollbar">
        {/* Left Settings */}
        <div className="md:col-span-7 p-5 space-y-4 overflow-y-auto mac-scrollbar">
          {/* Structured Mode Tabs */}
          <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-mac p-1">
            {MODE_TABS.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setModeTab(tab.id)}
                  className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                    modeTab === tab.id
                      ? 'bg-[var(--p-c)] text-white shadow-xs'
                      : 'text-[var(--mac-text-secondary)] hover:text-[var(--mac-text-primary)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Tab Content: Text / URL */}
          {modeTab === 'text' && (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-medium">
                  <span>快捷内容模板</span>
                  <span className="text-[11px] text-[var(--mac-text-secondary)]">
                    {text.length} 字符
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_TEMPLATES.map((tpl) => {
                    const Icon = tpl.icon;
                    return (
                      <button
                        key={tpl.label}
                        type="button"
                        onClick={() => setText(tpl.value)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-mac hover:brightness-95 dark:hover:brightness-110 text-xs transition cursor-pointer"
                      >
                        <Icon className="w-3.5 h-3.5 text-[var(--p-c)]" />
                        {tpl.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor={textInputId} className="block text-xs font-medium">
                  文本或网址内容
                </label>
                <textarea
                  id={textInputId}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  rows={3}
                  placeholder="输入任意网址、文本或邮箱链接，右侧实时生成二维码..."
                  className="w-full resize-none rounded-xl bg-mac p-3 text-xs leading-relaxed text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/40 mac-scrollbar"
                />
              </div>
            </>
          )}

          {/* Tab Content: Structured Wi-Fi Form */}
          {modeTab === 'wifi' && (
            <div className="rounded-xl bg-mac p-3.5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="space-y-1 block">
                  <span className="text-xs font-medium">网络名称 (SSID) *</span>
                  <input
                    type="text"
                    value={wifi.ssid}
                    onChange={(e) => setWifi((prev) => ({ ...prev, ssid: e.target.value }))}
                    placeholder="例如：Office-5G"
                    className="w-full rounded-lg bg-black/5 dark:bg-white/8 px-2.5 py-1.5 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/40"
                  />
                </label>
                <label className="space-y-1 block">
                  <span className="text-xs font-medium">加密方式</span>
                  <select
                    value={wifi.encryption}
                    onChange={(e) =>
                      setWifi((prev) => ({
                        ...prev,
                        encryption: e.target.value as WifiEncryption,
                      }))
                    }
                    className="w-full rounded-lg bg-black/5 dark:bg-white/8 px-2.5 py-1.5 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/40"
                  >
                    <option value="WPA" className="bg-slate-900 text-white">
                      WPA / WPA2 / WPA3
                    </option>
                    <option value="WEP" className="bg-slate-900 text-white">
                      WEP
                    </option>
                    <option value="nopass" className="bg-slate-900 text-white">
                      无密码开放网络
                    </option>
                  </select>
                </label>
              </div>

              {wifi.encryption !== 'nopass' && (
                <label className="space-y-1 block">
                  <span className="text-xs font-medium">Wi-Fi 密码</span>
                  <input
                    type="text"
                    value={wifi.password}
                    onChange={(e) => setWifi((prev) => ({ ...prev, password: e.target.value }))}
                    placeholder="输入连接密码"
                    className="w-full rounded-lg bg-black/5 dark:bg-white/8 px-2.5 py-1.5 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/40"
                  />
                </label>
              )}

              <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={wifi.hidden}
                  onChange={(e) => setWifi((prev) => ({ ...prev, hidden: e.target.checked }))}
                  className="accent-[var(--p-c)] cursor-pointer"
                />
                <span>隐藏 SSID 网络</span>
              </label>
            </div>
          )}

          {/* Tab Content: Structured vCard Form */}
          {modeTab === 'vcard' && (
            <div className="rounded-xl bg-mac p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="space-y-1 block">
                <span className="text-xs font-medium">姓名</span>
                <input
                  type="text"
                  value={vcard.fullName}
                  onChange={(e) => setVcard((prev) => ({ ...prev, fullName: e.target.value }))}
                  placeholder="例如：张小明"
                  className="w-full rounded-lg bg-black/5 dark:bg-white/8 px-2.5 py-1.5 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/40"
                />
              </label>
              <label className="space-y-1 block">
                <span className="text-xs font-medium">手机号</span>
                <input
                  type="tel"
                  value={vcard.phone}
                  onChange={(e) => setVcard((prev) => ({ ...prev, phone: e.target.value }))}
                  placeholder="+86 138 0000 0000"
                  className="w-full rounded-lg bg-black/5 dark:bg-white/8 px-2.5 py-1.5 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/40"
                />
              </label>
              <label className="space-y-1 block">
                <span className="text-xs font-medium">电子邮箱</span>
                <input
                  type="email"
                  value={vcard.email}
                  onChange={(e) => setVcard((prev) => ({ ...prev, email: e.target.value }))}
                  placeholder="name@example.com"
                  className="w-full rounded-lg bg-black/5 dark:bg-white/8 px-2.5 py-1.5 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/40"
                />
              </label>
              <label className="space-y-1 block">
                <span className="text-xs font-medium">公司 / 组织</span>
                <input
                  type="text"
                  value={vcard.org}
                  onChange={(e) => setVcard((prev) => ({ ...prev, org: e.target.value }))}
                  placeholder="WebDesk Studio"
                  className="w-full rounded-lg bg-black/5 dark:bg-white/8 px-2.5 py-1.5 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/40"
                />
              </label>
              <label className="space-y-1 block">
                <span className="text-xs font-medium">职位</span>
                <input
                  type="text"
                  value={vcard.title}
                  onChange={(e) => setVcard((prev) => ({ ...prev, title: e.target.value }))}
                  placeholder="前端工程师"
                  className="w-full rounded-lg bg-black/5 dark:bg-white/8 px-2.5 py-1.5 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/40"
                />
              </label>
              <label className="space-y-1 block">
                <span className="text-xs font-medium">个人主页</span>
                <input
                  type="url"
                  value={vcard.url}
                  onChange={(e) => setVcard((prev) => ({ ...prev, url: e.target.value }))}
                  placeholder="https://example.com"
                  className="w-full rounded-lg bg-black/5 dark:bg-white/8 px-2.5 py-1.5 text-xs text-[var(--mac-text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/40"
                />
              </label>
            </div>
          )}

          {/* Optional Center Text Badge */}
          <div className="rounded-xl bg-mac p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor={badgeInputId} className="inline-flex items-center gap-1 font-medium">
                <BadgeInfo className="w-3.5 h-3.5 text-[var(--p-c)]" />
                中心文字徽章（可选）
              </label>
              <span className="text-[10px] text-[var(--mac-text-secondary)]">
                填写后自动切换 H 级最高容错
              </span>
            </div>
            <input
              id={badgeInputId}
              type="text"
              maxLength={12}
              value={centerBadge}
              onChange={(e) => setCenterBadge(e.target.value)}
              placeholder="例如：Wi-Fi / WebDesk / 名片（留空不叠加）"
              className="w-full rounded-lg bg-black/5 dark:bg-white/8 px-2.5 py-1.5 text-xs text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--p-c)]/40"
            />
          </div>

          {/* Color Controls */}
          <div className="rounded-xl bg-mac p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium">配色方案</span>
              <button
                type="button"
                onClick={handleSwapColors}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--p-c)] hover:underline cursor-pointer"
              >
                <ArrowLeftRight className="w-3 h-3" />
                互换前/背景色
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label
                htmlFor={fgColorId}
                className="flex items-center justify-between gap-2 rounded-lg bg-black/5 dark:bg-white/6 px-2.5 py-1.5 text-xs"
              >
                <span>前景色</span>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[11px] text-[var(--mac-text-secondary)]">
                    {fgColor}
                  </span>
                  <input
                    id={fgColorId}
                    type="color"
                    value={fgColor}
                    onChange={(e) => setFgColor(e.target.value)}
                    className="w-6 h-6 rounded cursor-pointer border-0 bg-transparent"
                  />
                </div>
              </label>

              <label
                htmlFor={bgColorId}
                className="flex items-center justify-between gap-2 rounded-lg bg-black/5 dark:bg-white/6 px-2.5 py-1.5 text-xs"
              >
                <span>背景色</span>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[11px] text-[var(--mac-text-secondary)]">
                    {bgColor}
                  </span>
                  <input
                    id={bgColorId}
                    type="color"
                    value={bgColor}
                    onChange={(e) => setBgColor(e.target.value)}
                    className="w-6 h-6 rounded cursor-pointer border-0 bg-transparent"
                  />
                </div>
              </label>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {COLOR_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setFgColor(preset.fg);
                    setBgColor(preset.bg);
                  }}
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-black/5 dark:bg-white/8 hover:bg-black/10 dark:hover:bg-white/14 text-[11px] transition cursor-pointer"
                >
                  <span
                    className="w-3 h-3 rounded-full border border-black/15"
                    style={{ backgroundColor: preset.fg }}
                  />
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* Size, Margin & Error Correction */}
          <div className="rounded-xl bg-mac p-3.5 space-y-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor={sizeSliderId}>导出尺寸</label>
                <span className="font-mono text-[var(--mac-text-secondary)]">
                  {size} × {size} px
                </span>
              </div>
              <input
                id={sizeSliderId}
                type="range"
                min={160}
                max={512}
                step={16}
                value={size}
                onChange={(e) => setSize(Number(e.target.value))}
                className="w-full accent-[var(--p-c)]"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor={marginSliderId}>留白边距</label>
                <span className="font-mono text-[var(--mac-text-secondary)]">{margin} 模块</span>
              </div>
              <input
                id={marginSliderId}
                type="range"
                min={0}
                max={6}
                step={1}
                value={margin}
                onChange={(e) => setMargin(Number(e.target.value))}
                className="w-full accent-[var(--p-c)]"
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-xs">容错级别</div>
              <div className="grid grid-cols-4 gap-1.5">
                {EC_LEVELS.map((lv) => (
                  <button
                    key={lv.id}
                    type="button"
                    onClick={() => setEcLevel(lv.id)}
                    className={`py-1.5 px-2 rounded-lg text-center transition cursor-pointer ${
                      effectiveEcLevel === lv.id
                        ? 'bg-[var(--p-c)] text-white font-medium'
                        : 'bg-black/5 dark:bg-white/8 text-[var(--mac-text-primary)] hover:bg-black/10'
                    }`}
                  >
                    <div className="text-xs leading-tight">{lv.label}</div>
                    <div
                      className={`text-[10px] ${
                        effectiveEcLevel === lv.id
                          ? 'text-white/80'
                          : 'text-[var(--mac-text-secondary)]'
                      }`}
                    >
                      {lv.desc}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Right Live Preview */}
        <div className="md:col-span-5 p-5 flex flex-col items-center justify-between bg-black/[0.02] dark:bg-white/[0.02]">
          <div className="text-xs font-medium text-[var(--mac-text-secondary)] self-start">
            实时预览
          </div>

          <div className="flex-1 flex flex-col items-center justify-center w-full py-4">
            {genError ? (
              <div className="text-xs text-rose-500 text-center px-4">{genError}</div>
            ) : dataUrl ? (
              <div
                className="relative p-4 rounded-2xl shadow-lg border border-black/10 dark:border-white/12 transition-all"
                style={{ backgroundColor: bgColor }}
              >
                <img
                  src={dataUrl}
                  alt="生成的二维码"
                  className="w-[230px] h-[230px] object-contain rounded-lg block"
                />
                {centerBadge.trim() && !badgeBakedInPng && (
                  <span
                    className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 px-2.5 py-1 rounded-lg text-xs font-bold shadow-sm border-2 max-w-[140px] truncate"
                    style={{
                      backgroundColor: bgColor,
                      color: fgColor,
                      borderColor: fgColor,
                    }}
                  >
                    {centerBadge.trim()}
                  </span>
                )}
              </div>
            ) : (
              <div className="w-[230px] h-[230px] rounded-2xl border-2 border-dashed border-[var(--mac-divider)] flex flex-col items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)] text-center px-4">
                <QrCode className="w-8 h-8 opacity-40" />
                <span>
                  {modeTab === 'wifi'
                    ? '请输入 Wi-Fi 名称 (SSID) 生成二维码'
                    : modeTab === 'vcard'
                      ? '请填写至少一项名片信息生成二维码'
                      : '请输入内容生成二维码'}
                </span>
              </div>
            )}

            {effectivePayload && (
              <div
                data-testid="qr-encoded-preview"
                className="mt-3 text-[11px] font-mono text-[var(--mac-text-secondary)] text-center max-w-[260px] truncate"
                title={effectivePayload}
              >
                {effectivePayload}
              </div>
            )}
          </div>

          <div className="w-full space-y-2">
            <button
              type="button"
              onClick={handleDownloadPng}
              disabled={!dataUrl}
              className="w-full py-2.5 rounded-xl bg-[var(--p-c)] hover:brightness-95 disabled:opacity-45 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-sm"
            >
              <Download className="w-4 h-4" />
              下载高清 PNG ({size}px)
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleCopyImage()}
                disabled={!dataUrl}
                className="py-2 rounded-xl bg-mac hover:brightness-95 dark:hover:brightness-110 disabled:opacity-45 text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                复制图片
              </button>
              <button
                type="button"
                onClick={() => void handleDownloadSvg()}
                disabled={!dataUrl}
                className="py-2 rounded-xl bg-mac hover:brightness-95 dark:hover:brightness-110 disabled:opacity-45 text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <FileCode2 className="w-3.5 h-3.5" />
                导出 SVG
              </button>
            </div>
          </div>
        </div>
      </div>
    </ModalShell>
  );
};
