import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowLeftRight,
  Check,
  Copy,
  Download,
  FileCode2,
  Globe,
  Mail,
  QrCode,
  Type,
  Wifi,
  X,
} from 'lucide-react';
import { useModalStackLayer } from '@/components/modals/modalStack';
import { useFocusTrap } from '@/components/modals/useFocusTrap';
import { downloadTextFile } from '@/utils/bookmarks';

export interface QrCodeModalProps {
  onClose: () => void;
}

type ErrorCorrectionLevel = 'L' | 'M' | 'Q' | 'H';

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
  { label: '网址', icon: Globe, value: 'https://www.webdesk.cc/' },
  { label: '纯文本', icon: Type, value: '欢迎使用 WebDesk 云桌面！' },
  { label: 'Wi-Fi', icon: Wifi, value: 'WIFI:T:WPA;S:MyWiFiName;P:MyPassword123;;' },
  { label: '邮箱', icon: Mail, value: 'mailto:hello@example.com?subject=你好' },
];

export const QrCodeModal: React.FC<QrCodeModalProps> = ({ onClose }) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const tipTimerRef = useRef<number | null>(null);
  const isTopModal = useModalStackLayer(true);
  useFocusTrap(dialogRef, isTopModal);

  const [text, setText] = useState('https://www.webdesk.cc/');
  const [fgColor, setFgColor] = useState('#111827');
  const [bgColor, setBgColor] = useState('#ffffff');
  const [size, setSize] = useState(280);
  const [margin, setMargin] = useState(2);
  const [ecLevel, setEcLevel] = useState<ErrorCorrectionLevel>('M');

  const [dataUrl, setDataUrl] = useState<string>('');
  const [genError, setGenError] = useState<string | null>(null);
  const [copiedTip, setCopiedTip] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isTopModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isTopModal, onClose]);

  useEffect(() => {
    let cancelled = false;
    const content = text.trim();
    if (!content) {
      setDataUrl('');
      setGenError(null);
      return;
    }

    QRCode.toDataURL(content, {
      width: size,
      margin,
      errorCorrectionLevel: ecLevel,
      color: {
        dark: fgColor,
        light: bgColor,
      },
    })
      .then((url) => {
        if (!cancelled) {
          setDataUrl(url);
          setGenError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDataUrl('');
          setGenError(err instanceof Error ? err.message : '生成二维码失败');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [text, fgColor, bgColor, size, margin, ecLevel]);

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
    const content = text.trim();
    if (!content) return;
    try {
      const svg = await QRCode.toString(content, {
        type: 'svg',
        width: size,
        margin,
        errorCorrectionLevel: ecLevel,
        color: {
          dark: fgColor,
          light: bgColor,
        },
      });
      downloadTextFile(`webdesk-qrcode.svg`, svg, 'image/svg+xml;charset=utf-8');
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
      await navigator.clipboard.writeText(dataUrl);
      flashTip('已复制图片 Data URL');
    } catch {
      try {
        await navigator.clipboard.writeText(dataUrl);
        flashTip('已复制图片 Data URL');
      } catch {
        flashTip('复制失败，请使用下载 PNG');
      }
    }
  };

  const handleSwapColors = () => {
    setFgColor(bgColor);
    setBgColor(fgColor);
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="二维码实时生成器"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[3px] p-4 outline-none"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="w-[860px] h-[590px] max-w-[95vw] max-h-[88vh] rounded-2xl overflow-hidden glass-modal-shadow animate-modal-in border border-white/25 dark:border-white/12 flex flex-col mac-window-content"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Titlebar */}
        <div className="h-12 px-4 flex items-center justify-between border-b border-[var(--mac-divider)] mac-sidebar shrink-0">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="mac-traffic-close"
              aria-label="关闭二维码生成器"
              title="关闭 (Esc)"
            >
              <X className="w-2.5 h-2.5" />
            </button>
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
            {/* Quick Templates */}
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
                      <Icon className="w-3.5 h-3.5 text-[#1890ff]" />
                      {tpl.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Text Input */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium">文本或网址内容</label>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={4}
                placeholder="输入任意网址、文本、Wi-Fi 配置或名片信息，右侧实时生成二维码..."
                className="w-full resize-none rounded-xl bg-mac p-3 text-xs leading-relaxed text-[var(--mac-text-primary)] placeholder:text-[var(--mac-text-secondary)] focus:outline-none focus:ring-2 focus:ring-[#1890ff]/40 mac-scrollbar"
              />
            </div>

            {/* Color Controls */}
            <div className="rounded-xl bg-mac p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium">配色方案</span>
                <button
                  type="button"
                  onClick={handleSwapColors}
                  className="inline-flex items-center gap-1 text-[11px] text-[#1890ff] hover:underline cursor-pointer"
                >
                  <ArrowLeftRight className="w-3 h-3" />
                  互换前/背景色
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="flex items-center justify-between gap-2 rounded-lg bg-black/5 dark:bg-white/6 px-2.5 py-1.5 text-xs">
                  <span>前景色</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[11px] text-[var(--mac-text-secondary)]">
                      {fgColor}
                    </span>
                    <input
                      type="color"
                      value={fgColor}
                      onChange={(e) => setFgColor(e.target.value)}
                      className="w-6 h-6 rounded cursor-pointer border-0 bg-transparent"
                    />
                  </div>
                </label>

                <label className="flex items-center justify-between gap-2 rounded-lg bg-black/5 dark:bg-white/6 px-2.5 py-1.5 text-xs">
                  <span>背景色</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[11px] text-[var(--mac-text-secondary)]">
                      {bgColor}
                    </span>
                    <input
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
                  <span>导出尺寸</span>
                  <span className="font-mono text-[var(--mac-text-secondary)]">
                    {size} × {size} px
                  </span>
                </div>
                <input
                  type="range"
                  min={160}
                  max={512}
                  step={16}
                  value={size}
                  onChange={(e) => setSize(Number(e.target.value))}
                  className="w-full accent-[#1890ff]"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span>留白边距</span>
                  <span className="font-mono text-[var(--mac-text-secondary)]">{margin} 模块</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={6}
                  step={1}
                  value={margin}
                  onChange={(e) => setMargin(Number(e.target.value))}
                  className="w-full accent-[#1890ff]"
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
                        ecLevel === lv.id
                          ? 'bg-[#1890ff] text-white font-medium'
                          : 'bg-black/5 dark:bg-white/8 text-[var(--mac-text-primary)] hover:bg-black/10'
                      }`}
                    >
                      <div className="text-xs leading-tight">{lv.label}</div>
                      <div
                        className={`text-[10px] ${
                          ecLevel === lv.id ? 'text-white/80' : 'text-[var(--mac-text-secondary)]'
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
                  className="p-4 rounded-2xl shadow-lg border border-black/10 dark:border-white/12 transition-all"
                  style={{ backgroundColor: bgColor }}
                >
                  <img
                    src={dataUrl}
                    alt="生成的二维码"
                    className="w-[230px] h-[230px] object-contain rounded-lg block"
                  />
                </div>
              ) : (
                <div className="w-[230px] h-[230px] rounded-2xl border-2 border-dashed border-[var(--mac-divider)] flex flex-col items-center justify-center gap-2 text-xs text-[var(--mac-text-secondary)]">
                  <QrCode className="w-8 h-8 opacity-40" />
                  <span>请输入内容生成二维码</span>
                </div>
              )}

              {dataUrl && (
                <div className="mt-3 text-[11px] text-[var(--mac-text-secondary)] text-center max-w-[260px] truncate">
                  {text.trim()}
                </div>
              )}
            </div>

            <div className="w-full space-y-2">
              <button
                type="button"
                onClick={handleDownloadPng}
                disabled={!dataUrl}
                className="w-full py-2.5 rounded-xl bg-[#1890ff] hover:bg-[#1677ff] disabled:opacity-45 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-sm"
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
      </div>
    </div>
  );
};
