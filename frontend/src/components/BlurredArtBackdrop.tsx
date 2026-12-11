import React from "react";

interface BlurredArtBackdropProps {
  artworkHash?: string | null;
  dominantColor?: string;
  blurPx?: number;
  brightness?: number;
  saturate?: number;
  scrimGradient?: string;
}

/**
 * Full-bleed blurred album artwork backdrop with uniform edge scaling and a subtle contrast scrim.
 */
export const BlurredArtBackdrop: React.FC<BlurredArtBackdropProps> = ({
  artworkHash,
  dominantColor,
  blurPx = 16,
  brightness = 0.82,
  saturate = 1.15,
  scrimGradient = "linear-gradient(180deg, rgba(0,0,0,0.22) 0%, rgba(0,0,0,0.24) 48%, rgba(0,0,0,0.44) 100%)",
}) => {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden z-0 bg-[#08090d]">
      {artworkHash ? (
        <img
          src={`/api/artwork/${artworkHash}`}
          alt=""
          decoding="async"
          draggable={false}
          style={{
            filter: `blur(${blurPx}px) saturate(${saturate}) brightness(${brightness})`,
          }}
          className="w-full h-full object-cover scale-[1.12] transform-gpu will-change-[opacity] transition-opacity duration-300 ease-out"
        />
      ) : (
        <div
          style={{
            background: `radial-gradient(circle at 50% 42%, ${dominantColor || "#3d1d12"} 0%, #0b0c12 100%)`,
          }}
          className="w-full h-full"
        />
      )}
      <div style={{ background: scrimGradient }} className="absolute inset-0" />
    </div>
  );
};
