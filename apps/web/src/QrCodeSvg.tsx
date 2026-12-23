import { useMemo } from 'react';
import { encodeQrCode } from './qr-code';

export function QrCodeSvg({ value, size = 168, label }: { value: string; size?: number; label: string }) {
  const { viewBox, pathData } = useMemo(() => {
    const qr = encodeQrCode(value);
    const quiet = 3;
    const total = qr.size + quiet * 2;
    const parts: string[] = [];
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.modules[r * qr.size + c]) {
          parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
        }
      }
    }
    return { viewBox: `0 0 ${total} ${total}`, pathData: parts.join('') };
  }, [value]);

  return (
    <svg
      className="remote-qr-svg"
      width={size}
      height={size}
      viewBox={viewBox}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width="100%" height="100%" fill="#ffffff" />
      <path d={pathData} fill="#111827" />
    </svg>
  );
}
