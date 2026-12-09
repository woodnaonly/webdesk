import type React from 'react';
import { useState } from 'react';
import type { SearchEngine } from '@/types';
import { resolveAssetUrl } from '@/utils/extensionBridge';
import { getFallbackColor, getFallbackIconText } from '@/utils/layout';
import { sanitizeHttpUrl } from '@/utils/urlSafety';

export interface SearchEngineBadgeProps {
  engine: SearchEngine;
  size?: number;
}

export const SearchEngineBadge: React.FC<SearchEngineBadgeProps> = ({ engine, size = 20 }) => {
  const iconSrc = sanitizeHttpUrl(resolveAssetUrl(engine.icon), true);
  const [imgState, setImgState] = useState<{ src: string; failed: boolean; loaded: boolean }>({
    src: iconSrc,
    failed: false,
    loaded: false,
  });

  const failed = imgState.src === iconSrc && imgState.failed;
  const loaded = imgState.src === iconSrc && imgState.loaded;
  const showImg = Boolean(iconSrc) && !failed && loaded;

  return (
    <span
      className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-[4px] text-[10px] font-bold text-white"
      style={{
        width: size,
        height: size,
        backgroundColor: showImg ? 'transparent' : getFallbackColor(engine.id || engine.name),
      }}
    >
      {!showImg && <span>{getFallbackIconText(engine.name).slice(0, 1)}</span>}
      {iconSrc && !failed && (
        <img
          src={iconSrc}
          alt={engine.name}
          width={size}
          height={size}
          onLoad={(e) => {
            if (e.currentTarget.naturalWidth > 0) {
              setImgState({ src: iconSrc, failed: false, loaded: true });
            } else {
              setImgState({ src: iconSrc, failed: true, loaded: false });
            }
          }}
          onError={() => setImgState({ src: iconSrc, failed: true, loaded: false })}
          className={`shrink-0 rounded-[4px] object-contain ${
            showImg ? 'opacity-100' : 'pointer-events-none absolute opacity-0'
          }`}
          style={{ width: size, height: size }}
        />
      )}
    </span>
  );
};
