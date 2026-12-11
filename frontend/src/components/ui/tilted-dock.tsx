"use client";

import type React from "react";
import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Bell, Home, Search, Settings, User } from "lucide-react";
import { cn } from "@/lib/utils";

export interface TiltedDockItem {
  id: string;
  label: string;
  icon: React.ReactNode;
}

interface TiltedDockProps {
  items?: TiltedDockItem[];
  activeId?: string;
  onSelect?: (id: string) => void;
  className?: string;
}

const DEFAULT_ITEMS: TiltedDockItem[] = [
  { id: "home", icon: <Home size={24} />, label: "Home" },
  { id: "search", icon: <Search size={24} />, label: "Search" },
  { id: "alerts", icon: <Bell size={24} />, label: "Alerts" },
  { id: "profile", icon: <User size={24} />, label: "Profile" },
  { id: "settings", icon: <Settings size={24} />, label: "Settings" },
];

export default function TiltedDock({ items = DEFAULT_ITEMS, activeId, onSelect, className }: TiltedDockProps) {
  const [hovered, setHovered] = useState<string | null>(null);
  const [mouse, setMouse] = useState({ x: 0, y: 0 });

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      setMouse({ x: e.clientX / window.innerWidth - 0.5, y: e.clientY / window.innerHeight - 0.5 });
    };
    window.addEventListener("mousemove", handleMouseMove);
    return () => window.removeEventListener("mousemove", handleMouseMove);
  }, []);

  return (
    <div style={{ perspective: "900px" }} className={cn("flex justify-center", className)}>
      <motion.div
        className="flex items-center gap-6 sm:gap-11 px-6 sm:px-11 py-3 sm:py-3.5 rounded-3xl
                   backdrop-blur-2xl bg-black/45
                   border border-white/15
                   shadow-[0_18px_48px_rgba(0,0,0,0.62)]"
        style={{
          transformStyle: "preserve-3d",
        }}
        animate={{
          rotateX: 18 - mouse.y * 5,
          rotateY: mouse.x * 10,
        }}
        transition={{ type: "spring", stiffness: 80, damping: 20 }}
      >
        {items.map((item) => {
          const isHovered = hovered === item.id;
          const isActive = activeId === item.id;

          return (
            <motion.button
              key={item.id}
              type="button"
              onClick={() => onSelect?.(item.id)}
              aria-label={item.label}
              aria-current={isActive ? "page" : undefined}
              className="relative flex flex-col items-center justify-center focus:outline-none cursor-pointer"
              onHoverStart={() => setHovered(item.id)}
              onHoverEnd={() => setHovered(null)}
              animate={{
                scale: isHovered ? 1.38 : 1,
                z: isHovered ? 84 : hovered ? -18 : 0,
                opacity: hovered && !isHovered ? 0.52 : 1,
              }}
              transition={{ type: "spring", stiffness: 200, damping: 18 }}
              style={{ transformStyle: "preserve-3d" }}
            >
              {/* Icon */}
              <motion.div
                animate={{
                  rotateX: isHovered ? -10 : 0,
                  rotateY: isHovered ? 10 : 0,
                }}
                transition={{ type: "spring", stiffness: 150, damping: 15 }}
                className={cn(
                  "transition-colors duration-150",
                  isActive ? "text-[var(--accent)] drop-shadow-[0_0_12px_var(--accent)]" : "text-white/85",
                )}
              >
                {item.icon}
              </motion.div>

              {/* Hover Label */}
              <motion.span
                className="pointer-events-none absolute -top-8 px-2 py-0.5 rounded-full bg-black/75 border border-white/10 text-[11px] font-semibold tracking-wide text-white whitespace-nowrap shadow-lg"
                animate={{ opacity: isHovered ? 1 : 0, y: isHovered ? 0 : 6 }}
                transition={{ duration: 0.22 }}
              >
                {item.label}
              </motion.span>
            </motion.button>
          );
        })}
      </motion.div>
    </div>
  );
}
