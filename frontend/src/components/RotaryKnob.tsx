import React, { useCallback, useEffect, useRef, useState } from "react";

interface RotaryKnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  size?: number;
  unit?: string;
  bipolar?: boolean;
  accentColor?: string;
  subtitle?: string;
  formatValue?: (val: number) => string;
  onChange: (val: number) => void;
}

export const RotaryKnob: React.FC<RotaryKnobProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  size = 132,
  unit = "%",
  bipolar = true,
  accentColor = "var(--accent)",
  subtitle,
  formatValue,
  onChange,
}) => {
  const [dragging, setDragging] = useState(false);
  const startYRef = useRef(0);
  const startValRef = useRef(value);
  const knobRef = useRef<HTMLDivElement>(null);

  const clampSnap = useCallback(
    (raw: number) => {
      const clamped = Math.max(min, Math.min(max, raw));
      return Math.round(clamped / step) * step;
    },
    [min, max, step],
  );

  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    setDragging(true);
    startYRef.current = e.clientY;
    startValRef.current = value;
  };

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const dy = startYRef.current - e.clientY;
      const span = max - min;
      const sensitivity = 180; // px for full sweep
      const next = clampSnap(startValRef.current + (dy / sensitivity) * span);
      onChange(next);
    };
    const onUp = () => setDragging(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragging, max, min, clampSnap, onChange]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const dir = e.deltaY < 0 ? 1 : -1;
    onChange(clampSnap(value + dir * Math.max(step, (max - min) * 0.03)));
  };

  const norm = (value - min) / (max - min); // 0..1
  const startAngle = -135;
  const endAngle = 135;
  const currentAngle = startAngle + norm * (endAngle - startAngle);
  const zeroNorm = bipolar ? (0 - min) / (max - min) : 0;
  const zeroAngle = startAngle + zeroNorm * (endAngle - startAngle);

  const cx = 60;
  const cy = 60;
  const ringR = 50;
  const tickCount = 27;

  const polar = (deg: number, r: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  };

  const displayStr = formatValue
    ? formatValue(value)
    : `${value > 0 && bipolar ? "+" : ""}${Math.round(value)}${unit}`;

  return (
    <div className="flex flex-col items-center select-none">
      <div
        ref={knobRef}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        onPointerDown={handlePointerDown}
        onDoubleClick={() => onChange(bipolar ? 0 : min)}
        onWheel={handleWheel}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowRight") onChange(clampSnap(value + step * 2));
          if (e.key === "ArrowDown" || e.key === "ArrowLeft") onChange(clampSnap(value - step * 2));
          if (e.key === "Home" || e.key === "0") onChange(bipolar ? 0 : min);
        }}
        style={{ width: size, height: size }}
        className={`relative flex items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        <svg viewBox="0 0 120 120" className="w-full h-full overflow-visible">
          <defs>
            <radialGradient id={`knob-face-${label}`} cx="38%" cy="32%" r="72%">
              <stop offset="0%" stopColor="#2A2F3D" />
              <stop offset="55%" stopColor="#161922" />
              <stop offset="100%" stopColor="#0D0F14" />
            </radialGradient>
            <filter
              id={`glow-${label}`}
              filterUnits="userSpaceOnUse"
              x="0"
              y="0"
              width="120"
              height="120"
            >
              <feGaussianBlur stdDeviation="2.2" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Poweramp Perimeter Segmented LED Ticks */}
          {Array.from({ length: tickCount }).map((_, idx) => {
            const tNorm = idx / (tickCount - 1);
            const deg = startAngle + tNorm * (endAngle - startAngle);
            const isLit = bipolar
              ? value >= 0
                ? deg >= zeroAngle - 2 && deg <= currentAngle + 2
                : deg <= zeroAngle + 2 && deg >= currentAngle - 2
              : deg <= currentAngle + 2;
            const p1 = polar(deg, ringR + 2);
            const p2 = polar(deg, ringR + 6.5);
            return (
              <line
                key={idx}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke={isLit ? accentColor : "rgba(255,255,255,0.14)"}
                strokeWidth={idx === Math.floor(tickCount / 2) && bipolar ? 2.4 : 1.9}
                strokeLinecap="round"
                filter={isLit ? `url(#glow-${label})` : undefined}
              />
            );
          })}

          {/* Outer Anodized Bezel */}
          <circle
            cx={cx}
            cy={cy}
            r={41}
            fill={`url(#knob-face-${label})`}
            stroke="rgba(255,255,255,0.10)"
            strokeWidth="1.5"
          />
          <circle cx={cx} cy={cy} r={37} fill="none" stroke="rgba(0,0,0,0.55)" strokeWidth="2" />

          {/* Rotating Indicator Notch */}
          {(() => {
            const pStart = polar(currentAngle, 20);
            const pEnd = polar(currentAngle, 35);
            return (
              <line
                x1={pStart.x}
                y1={pStart.y}
                x2={pEnd.x}
                y2={pEnd.y}
                stroke={accentColor}
                strokeWidth="3.2"
                strokeLinecap="round"
                filter={`url(#glow-${label})`}
              />
            );
          })()}

          {/* Center Cap Dot */}
          <circle cx={cx} cy={cy} r={4} fill="rgba(255,255,255,0.12)" />
        </svg>
      </div>

      <div className="mt-1.5 text-center">
        <div className="text-xs font-semibold tracking-wider uppercase text-[#E2E6F0]">{label}</div>
        <div className="text-sm font-bold tabular-nums" style={{ color: accentColor }}>
          {displayStr}
        </div>
        {subtitle && <div className="text-[10px] text-[#7E8596] mt-0.5">{subtitle}</div>}
      </div>
    </div>
  );
};
