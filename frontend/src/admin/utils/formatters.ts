export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDateTime(iso: string | null | undefined, emptyLabel = '—'): string {
  if (!iso) return emptyLabel;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatUptime(totalSeconds: number, isEn = false): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return isEn ? '0s' : '0 秒';
  }
  const sec = Math.floor(totalSeconds);
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const remSec = sec % 60;

  if (isEn) {
    if (days > 0) return `${days}d ${hours}h ${mins}m`;
    if (hours > 0) return `${hours}h ${mins}m`;
    if (mins > 0) return `${mins}m ${remSec}s`;
    return `${remSec}s`;
  }
  if (days > 0) return `${days} 天 ${hours} 小时 ${mins} 分`;
  if (hours > 0) return `${hours} 小时 ${mins} 分`;
  if (mins > 0) return `${mins} 分 ${remSec} 秒`;
  return `${remSec} 秒`;
}

export function formatNumber(val: number | null | undefined): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '0';
  return val.toLocaleString('en-US');
}

export function formatJsonPretty(raw: string | null | undefined): string {
  if (!raw?.trim()) return '{}';
  try {
    const parsed: unknown = JSON.parse(raw);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}

export function parseContentDispositionFilename(
  headerValue: string | null,
  fallback: string,
): string {
  if (!headerValue) return fallback;
  const utf8Match = /filename\*=UTF-8''([^;\s]+)/i.exec(headerValue);
  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1]).replace(/[/\\]/g, '_').trim();
      if (decoded) return decoded;
    } catch {
      // Fall through to plain filename
    }
  }
  const plainMatch = /filename="?([^";\r\n]+)"?/i.exec(headerValue);
  if (plainMatch?.[1]) {
    const sanitized = plainMatch[1].replace(/[/\\]/g, '_').trim();
    if (sanitized) return sanitized;
  }
  return fallback;
}
