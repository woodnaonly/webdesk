import type React from 'react';

export interface AnalogClockDialProps {
  sizePx: number;
  hour24: number;
  minute: number;
  second: number;
  showSeconds: boolean;
  isDaytime: boolean;
}

export const AnalogClockDial: React.FC<AnalogClockDialProps> = ({
  sizePx,
  hour24,
  minute,
  second,
  showSeconds,
  isDaytime,
}) => {
  const cx = sizePx / 2;
  const cy = sizePx / 2;
  const r = sizePx / 2 - 2;

  const hourAngle = ((hour24 % 12) + minute / 60) * 30;
  const minuteAngle = (minute + second / 60) * 6;
  const secondAngle = second * 6;

  const dialBg = isDaytime ? 'rgba(248, 250, 252, 0.94)' : 'rgba(15, 23, 42, 0.92)';
  const tickColor = isDaytime ? '#334155' : '#cbd5e1';
  const handColor = isDaytime ? '#0f172a' : '#f8fafc';

  return (
    <svg
      width={sizePx}
      height={sizePx}
      viewBox={`0 0 ${sizePx} ${sizePx}`}
      className="shrink-0 drop-shadow-sm"
      role="img"
      aria-label={`时钟表盘 ${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`}
    >
      <title>{`时钟表盘 ${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`}</title>
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill={dialBg}
        stroke={isDaytime ? 'rgba(148,163,184,0.45)' : 'rgba(255,255,255,0.2)'}
        strokeWidth={1.5}
      />
      {/* 12 Hour ticks */}
      {Array.from({ length: 12 }).map((_, idx) => {
        const angleRad = ((idx * 30 - 90) * Math.PI) / 180;
        const isQuarter = idx % 3 === 0;
        const innerR = r - (isQuarter ? 5.5 : 3.5);
        const outerR = r - 1.8;
        return (
          <line
            key={idx}
            x1={cx + innerR * Math.cos(angleRad)}
            y1={cy + innerR * Math.sin(angleRad)}
            x2={cx + outerR * Math.cos(angleRad)}
            y2={cy + outerR * Math.sin(angleRad)}
            stroke={tickColor}
            strokeWidth={isQuarter ? 1.6 : 1}
            strokeLinecap="round"
            opacity={isQuarter ? 0.9 : 0.45}
          />
        );
      })}
      {/* Hour Hand */}
      <line
        x1={cx}
        y1={cy}
        x2={cx}
        y2={cy - r * 0.48}
        stroke={handColor}
        strokeWidth={2.4}
        strokeLinecap="round"
        transform={`rotate(${hourAngle} ${cx} ${cy})`}
      />
      {/* Minute Hand */}
      <line
        x1={cx}
        y1={cy}
        x2={cx}
        y2={cy - r * 0.72}
        stroke={handColor}
        strokeWidth={1.8}
        strokeLinecap="round"
        transform={`rotate(${minuteAngle} ${cx} ${cy})`}
      />
      {/* Optional Coral-Orange Second Hand */}
      {showSeconds && (
        <line
          x1={cx}
          y1={cy + r * 0.16}
          x2={cx}
          y2={cy - r * 0.78}
          stroke="#f97316"
          strokeWidth={1.1}
          strokeLinecap="round"
          transform={`rotate(${secondAngle} ${cx} ${cy})`}
        />
      )}
      <circle cx={cx} cy={cy} r={2.2} fill={showSeconds ? '#f97316' : handColor} />
    </svg>
  );
};
