export type QrModeTab = 'text' | 'wifi' | 'vcard';
export type WifiEncryption = 'WPA' | 'WEP' | 'nopass';

export interface WifiQrFields {
  ssid: string;
  password: string;
  encryption: WifiEncryption;
  hidden: boolean;
}

export interface VcardQrFields {
  fullName: string;
  phone: string;
  email: string;
  org: string;
  title: string;
  url: string;
}

function escapeWifiField(value: string): string {
  return value.replace(/([\\;,:"])/g, '\\$1');
}

export function buildWifiQrPayload(fields: WifiQrFields): string {
  const ssid = fields.ssid.trim();
  if (!ssid) return '';
  const enc = fields.encryption;
  const passwordPart = enc === 'nopass' ? '' : escapeWifiField(fields.password);
  const hiddenPart = fields.hidden ? 'H:true;' : '';
  return `WIFI:T:${enc};S:${escapeWifiField(ssid)};P:${passwordPart};${hiddenPart};`;
}

function cleanVcardLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function buildVcardQrPayload(fields: VcardQrFields): string {
  const fullName = cleanVcardLine(fields.fullName);
  const phone = cleanVcardLine(fields.phone);
  const email = cleanVcardLine(fields.email);
  const org = cleanVcardLine(fields.org);
  const title = cleanVcardLine(fields.title);
  const url = cleanVcardLine(fields.url);

  if (!fullName && !phone && !email && !org && !title && !url) {
    return '';
  }

  const lines = ['BEGIN:VCARD', 'VERSION:3.0'];
  if (fullName) lines.push(`FN:${fullName}`);
  if (org) lines.push(`ORG:${org}`);
  if (title) lines.push(`TITLE:${title}`);
  if (phone) lines.push(`TEL;TYPE=CELL:${phone}`);
  if (email) lines.push(`EMAIL:${email}`);
  if (url) lines.push(`URL:${url}`);
  lines.push('END:VCARD');
  return lines.join('\n');
}

function escapeXmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function injectCenterBadgeIntoSvg(
  svg: string,
  badgeText: string,
  fgColor: string,
  bgColor: string,
): string {
  const label = badgeText.trim().slice(0, 12);
  if (!label) return svg;

  const viewBoxMatch = /viewBox="0\s+0\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)"/.exec(svg);
  const vbWidth = viewBoxMatch ? Number(viewBoxMatch[1]) : 33;
  const vbHeight = viewBoxMatch ? Number(viewBoxMatch[2]) : vbWidth;

  const safeText = escapeXmlText(label);
  const safeFg = escapeXmlText(fgColor);
  const safeBg = escapeXmlText(bgColor);

  const fontSize = Math.max(2.6, vbWidth * 0.082);
  const estimatedWidth = Math.min(
    vbWidth * 0.62,
    Math.max(vbWidth * 0.24, label.length * fontSize * 0.85 + fontSize * 1.1),
  );
  const boxHeight = Math.min(vbHeight * 0.24, fontSize * 1.85);
  const x = (vbWidth - estimatedWidth) / 2;
  const y = (vbHeight - boxHeight) / 2;
  const rx = boxHeight * 0.28;

  const overlay =
    `<g>` +
    `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${estimatedWidth.toFixed(2)}" height="${boxHeight.toFixed(2)}" rx="${rx.toFixed(2)}" fill="${safeBg}" stroke="${safeFg}" stroke-width="${(vbWidth * 0.012).toFixed(2)}" />` +
    `<text x="${(vbWidth / 2).toFixed(2)}" y="${(vbHeight / 2 + fontSize * 0.34).toFixed(2)}" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-weight="700" font-size="${fontSize.toFixed(2)}" fill="${safeFg}">${safeText}</text>` +
    `</g>`;

  const closingIdx = svg.lastIndexOf('</svg>');
  if (closingIdx === -1) return svg;
  return `${svg.slice(0, closingIdx)}${overlay}${svg.slice(closingIdx)}`;
}

export async function compositeCenterBadgeOntoPng(
  rawDataUrl: string,
  badgeText: string,
  size: number,
  fgColor: string,
  bgColor: string,
): Promise<{ dataUrl: string; baked: boolean }> {
  const label = badgeText.trim().slice(0, 12);
  if (!label || typeof document === 'undefined' || typeof Image === 'undefined') {
    return { dataUrl: rawDataUrl, baked: false };
  }

  let canvas: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null;
  try {
    canvas = document.createElement('canvas');
    ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  } catch {
    return { dataUrl: rawDataUrl, baked: false };
  }
  if (!ctx) {
    return { dataUrl: rawDataUrl, baked: false };
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: { dataUrl: string; baked: boolean }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(fallbackTimer);
      resolve(result);
    };

    const fallbackTimer = window.setTimeout(() => {
      finish({ dataUrl: rawDataUrl, baked: false });
    }, 1500);

    const img = new Image();
    img.onload = () => {
      try {
        canvas.width = size;
        canvas.height = size;
        ctx.drawImage(img, 0, 0, size, size);

        const fontSize = Math.max(12, Math.round(size * 0.075));
        ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
        const metrics = ctx.measureText(label);
        const padX = Math.max(10, Math.round(fontSize * 0.65));
        const padY = Math.max(5, Math.round(fontSize * 0.38));
        const boxW = Math.min(Math.round(size * 0.64), Math.ceil(metrics.width + padX * 2));
        const boxH = Math.min(Math.round(size * 0.24), fontSize + padY * 2);
        const x = Math.round((size - boxW) / 2);
        const y = Math.round((size - boxH) / 2);
        const radius = Math.min(12, Math.round(boxH * 0.3));

        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.lineTo(x + boxW - radius, y);
        ctx.quadraticCurveTo(x + boxW, y, x + boxW, y + radius);
        ctx.lineTo(x + boxW, y + boxH - radius);
        ctx.quadraticCurveTo(x + boxW, y + boxH, x + boxW - radius, y + boxH);
        ctx.lineTo(x + radius, y + boxH);
        ctx.quadraticCurveTo(x, y + boxH, x, y + boxH - radius);
        ctx.lineTo(x, y + radius);
        ctx.quadraticCurveTo(x, y, x + radius, y);
        ctx.closePath();

        ctx.fillStyle = bgColor;
        ctx.fill();
        ctx.lineWidth = Math.max(2, Math.round(size * 0.01));
        ctx.strokeStyle = fgColor;
        ctx.stroke();

        ctx.fillStyle = fgColor;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, size / 2, size / 2, boxW - padX);

        finish({ dataUrl: canvas.toDataURL('image/png'), baked: true });
      } catch {
        finish({ dataUrl: rawDataUrl, baked: false });
      }
    };
    img.onerror = () => {
      finish({ dataUrl: rawDataUrl, baked: false });
    };
    img.src = rawDataUrl;
  });
}
