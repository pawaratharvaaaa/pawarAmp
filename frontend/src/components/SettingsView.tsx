import React, { useEffect, useState } from "react";
import { Bell, FolderPlus, Headphones, Monitor, Palette, RotateCcw, Sliders, Trash2 } from "lucide-react";
import { api, isAndroidNative } from "../api";
import { requestMediaNotificationPermission } from "../hooks/useMediaSession";
import type {
  AccentMode,
  AudioDeviceInfo,
  CoverShape,
  DitherMode,
  DspConfig,
  LookAndFeelSettings,
  OutputConfig,
  SurfaceTheme,
  UiFont,
} from "../types";

interface SettingsViewProps {
  devices: AudioDeviceInfo[];
  outputConfig: OutputConfig;
  dspConfig: DspConfig;
  lookAndFeel: LookAndFeelSettings;
  onUpdateOutput: (cfg: OutputConfig) => void;
  onUpdateDsp: (cfg: DspConfig) => void;
  onUpdateLookAndFeel: (patch: Partial<LookAndFeelSettings>) => void;
  onResetLookAndFeel: () => void;
  onLibraryChanged: () => void;
}

const ACCENT_SWATCHES: { id: AccentMode; label: string; color: string }[] = [
  { id: "dynamic", label: "Auto Art", color: "conic-gradient(#ff9e2c, #38bdf8, #34d399, #fb7185, #c084fc, #ff9e2c)" },
  { id: "amber", label: "Amber", color: "#ff9e2c" },
  { id: "cyan", label: "Cyan", color: "#38bdf8" },
  { id: "emerald", label: "Emerald", color: "#34d399" },
  { id: "crimson", label: "Crimson", color: "#fb7185" },
  { id: "violet", label: "Violet", color: "#c084fc" },
  { id: "gold", label: "Gold", color: "#facc15" },
  { id: "frost", label: "Frost", color: "#f8fafc" },
];

const SURFACE_THEMES: { id: SurfaceTheme; label: string; color: string }[] = [
  { id: "obsidian", label: "Obsidian", color: "#0c0d11" },
  { id: "oled", label: "OLED Black", color: "#000000" },
  { id: "midnight", label: "Midnight", color: "#070b16" },
  { id: "charcoal", label: "Warm Vinyl", color: "#120e0c" },
  { id: "emerald_slate", label: "Dark Moss", color: "#08110e" },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  devices,
  outputConfig,
  dspConfig,
  lookAndFeel,
  onUpdateOutput,
  onUpdateDsp,
  onUpdateLookAndFeel,
  onResetLookAndFeel,
  onLibraryChanged,
}) => {
  const [roots, setRoots] = useState<{ id: number; path: string; display_name: string }[]>([]);
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported",
  );
  const [osNotifEnabled, setOsNotifEnabled] = useState<boolean>(
    () => localStorage.getItem("aetheramp_os_notifications") !== "off",
  );
  const [nativeToastActive, setNativeToastActive] = useState(false);
  const [notifFeedback, setNotifFeedback] = useState<string | null>(null);

  const loadRoots = () => api.listRoots().then(setRoots);

  useEffect(() => {
    loadRoots();
    api
      .getNotificationsConfig()
      .then((cfg) => {
        setOsNotifEnabled(cfg.enabled);
        setNativeToastActive(Boolean(cfg.native_toast));
        localStorage.setItem("aetheramp_os_notifications", cfg.enabled ? "on" : "off");
      })
      .catch(() => {});
  }, []);

  return (
    <div className="h-full w-full overflow-y-auto px-4 sm:px-6 pt-4 pb-28 space-y-5 max-w-3xl mx-auto">
      {/* Audio Output & Hi-Res WASAPI */}
      <section className="p-4 sm:p-5 rounded-2xl bg-white/[0.04] border border-white/10 space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Headphones className="w-4 h-4 text-[var(--accent)]" />
          <h2>Audio Output &amp; Hi-Res Engine ({isAndroidNative() ? "Android AudioTrack / Hardware EQ" : "Windows WASAPI / ASIO"})</h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <label className="flex flex-col gap-1 sm:col-span-2">
            <span className="text-[#9BA3B4]">Output Hardware Endpoint</span>
            <select
              value={outputConfig.device_id || ""}
              onChange={(e) => onUpdateOutput({ ...outputConfig, device_id: e.target.value || null })}
              className="bg-[#12151E] text-white px-3 py-2 rounded-xl border border-white/12"
            >
              <option value="">System Default Audio Device</option>
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  [{d.host_api}] {d.name} ({d.default_samplerate / 1000} kHz){d.supports_exclusive ? " ★ Exclusive Capable" : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center justify-between p-3 rounded-xl bg-black/25 border border-white/5 cursor-pointer">
            <div>
              <div className="font-semibold text-white">WASAPI Exclusive Mode</div>
              <div className="text-[10px] text-[#8E96A8]">Bypass Windows mixer for bit-perfect DAC output</div>
            </div>
            <input
              type="checkbox"
              checked={outputConfig.exclusive_mode}
              onChange={(e) => onUpdateOutput({ ...outputConfig, exclusive_mode: e.target.checked })}
              className="accent-[var(--accent)] w-4 h-4"
            />
          </label>

          <label className="flex flex-col gap-1 p-3 rounded-xl bg-black/25 border border-white/5">
            <span className="text-[#9BA3B4]">Target Sample Rate</span>
            <select
              value={outputConfig.target_sample_rate || 0}
              onChange={(e) =>
                onUpdateOutput({
                  ...outputConfig,
                  target_sample_rate: Number(e.target.value) === 0 ? null : Number(e.target.value),
                })
              }
              className="bg-[#12151E] text-white px-2.5 py-1.5 rounded-lg border border-white/10"
            >
              <option value={0}>Auto-Match Source Track (Bit-Exact)</option>
              <option value={44100}>44.1 kHz</option>
              <option value={48000}>48.0 kHz</option>
              <option value={88200}>88.2 kHz</option>
              <option value={96000}>96.0 kHz (Hi-Res)</option>
              <option value={176400}>176.4 kHz (Hi-Res)</option>
              <option value={192000}>192.0 kHz (Hi-Res)</option>
            </select>
          </label>

          <label className="flex flex-col gap-1 p-3 rounded-xl bg-black/25 border border-white/5">
            <span className="text-[#9BA3B4]">Buffer Size ({outputConfig.buffer_ms} ms)</span>
            <input
              type="range"
              min={20}
              max={200}
              step={10}
              value={outputConfig.buffer_ms}
              onChange={(e) => onUpdateOutput({ ...outputConfig, buffer_ms: Number(e.target.value) })}
              className="pa-slider"
            />
          </label>

          <label className="flex flex-col gap-1 p-3 rounded-xl bg-black/25 border border-white/5">
            <span className="text-[#9BA3B4]">Output Dither (64-bit → 24-bit)</span>
            <select
              value={dspConfig.dither_mode}
              onChange={(e) => onUpdateDsp({ ...dspConfig, dither_mode: e.target.value as DitherMode })}
              className="bg-[#12151E] text-white px-2.5 py-1.5 rounded-lg border border-white/10"
            >
              <option value="tpdf">Triangular TPDF (Recommended)</option>
              <option value="none">None (Bit-Exact Truncate)</option>
            </select>
          </label>
        </div>
      </section>

      {/* Look & Feel (Custom Themes, Colors & Visual Studio) */}
      <section className="p-4 sm:p-5 rounded-2xl bg-white/[0.04] border border-white/10 space-y-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Palette className="w-4 h-4 text-[var(--accent)]" />
            <h2>Theme, Colors &amp; Look &amp; Feel</h2>
          </div>
          <button
            type="button"
            onClick={onResetLookAndFeel}
            title="Reset Appearance to Defaults"
            className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-[11px] font-medium text-white/75 hover:text-white transition"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset</span>
          </button>
        </div>

        {/* Accent Color Swatches + Custom Color Picker */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[#9BA3B4] font-medium">Accent Color</span>
            <span className="text-[11px] text-white/60 capitalize">
              {lookAndFeel.accentMode === "custom" ? lookAndFeel.customAccentColor : lookAndFeel.accentMode}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {ACCENT_SWATCHES.map((sw) => {
              const selected = lookAndFeel.accentMode === sw.id;
              return (
                <button
                  key={sw.id}
                  type="button"
                  onClick={() => onUpdateLookAndFeel({ accentMode: sw.id })}
                  title={sw.label}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-medium border transition ${
                    selected
                      ? "bg-white/[0.12] border-[var(--accent)] text-white"
                      : "bg-black/25 border-white/10 text-white/70 hover:text-white hover:border-white/25"
                  }`}
                >
                  <span
                    style={{ background: sw.color }}
                    className="w-3.5 h-3.5 rounded-full ring-1 ring-white/25 shrink-0"
                  />
                  <span>{sw.label}</span>
                </button>
              );
            })}

            {/* Custom Color Input */}
            <label
              title="Pick Any Custom Accent Color"
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-medium border cursor-pointer transition ${
                lookAndFeel.accentMode === "custom"
                  ? "bg-white/[0.12] border-[var(--accent)] text-white"
                  : "bg-black/25 border-white/10 text-white/70 hover:text-white hover:border-white/25"
              }`}
            >
              <input
                type="color"
                value={lookAndFeel.customAccentColor}
                onChange={(e) =>
                  onUpdateLookAndFeel({ accentMode: "custom", customAccentColor: e.target.value })
                }
                className="w-4 h-4 rounded-full border-0 bg-transparent p-0 cursor-pointer"
              />
              <span>Custom</span>
            </label>
          </div>
        </div>

        {/* Surface Background Theme Swatches */}
        <div className="space-y-2">
          <span className="text-xs text-[#9BA3B4] font-medium block">Background Theme</span>
          <div className="flex flex-wrap gap-2">
            {SURFACE_THEMES.map((st) => {
              const selected = lookAndFeel.surfaceTheme === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => onUpdateLookAndFeel({ surfaceTheme: st.id })}
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-[11px] font-medium border transition ${
                    selected
                      ? "bg-white/[0.12] border-[var(--accent)] text-white"
                      : "bg-black/25 border-white/10 text-white/70 hover:text-white"
                  }`}
                >
                  <span
                    style={{ backgroundColor: st.color }}
                    className="w-3.5 h-3.5 rounded-full ring-1 ring-white/30"
                  />
                  <span>{st.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="text-[#9BA3B4]">Waveseek Style</span>
            <select
              value={lookAndFeel.waveseekStyle}
              onChange={(e) =>
                onUpdateLookAndFeel({ waveseekStyle: e.target.value as LookAndFeelSettings["waveseekStyle"] })
              }
              className="bg-[#12151E] text-white px-3 py-2 rounded-xl border border-white/12"
            >
              <option value="centered">Centered Static Waveseek (Poweramp)</option>
              <option value="bottom">Bottom-Aligned Bars</option>
              <option value="classic">Classic Linear Seekbar</option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[#9BA3B4]">Album Cover Shape</span>
            <select
              value={lookAndFeel.coverShape}
              onChange={(e) => onUpdateLookAndFeel({ coverShape: e.target.value as CoverShape })}
              className="bg-[#12151E] text-white px-3 py-2 rounded-xl border border-white/12"
            >
              <option value="rounded">Rounded Card (Modern)</option>
              <option value="sharp">Sharp Square (Vinyl Sleeve)</option>
              <option value="circle">Circular Disc</option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[#9BA3B4]">Interface Font (Lyrics Keeps Default)</span>
            <select
              value={lookAndFeel.uiFont}
              onChange={(e) => onUpdateLookAndFeel({ uiFont: e.target.value as UiFont })}
              className="bg-[#12151E] text-white px-3 py-2 rounded-xl border border-white/12"
            >
              <option value="jakarta">Plus Jakarta Sans (Recommended)</option>
              <option value="system">System Clean Sans</option>
              <option value="mono">JetBrains Studio Mono</option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[#9BA3B4]">Lyrics Text Size ({lookAndFeel.lyricsFontSize}px)</span>
            <input
              type="range"
              min={18}
              max={42}
              value={lookAndFeel.lyricsFontSize}
              onChange={(e) => onUpdateLookAndFeel({ lyricsFontSize: Number(e.target.value) })}
              className="pa-slider my-2"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[#9BA3B4]">Background Art Blur ({lookAndFeel.blurIntensity}px)</span>
            <input
              type="range"
              min={12}
              max={80}
              value={lookAndFeel.blurIntensity}
              onChange={(e) => onUpdateLookAndFeel({ blurIntensity: Number(e.target.value) })}
              className="pa-slider"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[#9BA3B4]">Background Darkness ({Math.round(lookAndFeel.scrimOpacity * 100)}%)</span>
            <input
              type="range"
              min={0.25}
              max={0.9}
              step={0.05}
              value={lookAndFeel.scrimOpacity}
              onChange={(e) => onUpdateLookAndFeel({ scrimOpacity: Number(e.target.value) })}
              className="pa-slider"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[#9BA3B4]">Glass Frost Intensity ({Math.round(lookAndFeel.glassOpacity * 100)}%)</span>
            <input
              type="range"
              min={0.04}
              max={0.22}
              step={0.01}
              value={lookAndFeel.glassOpacity}
              onChange={(e) => onUpdateLookAndFeel({ glassOpacity: Number(e.target.value) })}
              className="pa-slider"
            />
          </label>

          <label className="flex items-center justify-between p-3 rounded-xl bg-black/25 border border-white/5 cursor-pointer">
            <div>
              <div className="font-semibold text-white">Cover Ambient Glow</div>
              <div className="text-[10px] text-[#8E96A8]">Accent halo behind hero artwork</div>
            </div>
            <input
              type="checkbox"
              checked={lookAndFeel.coverGlow}
              onChange={(e) => onUpdateLookAndFeel({ coverGlow: e.target.checked })}
              className="accent-[var(--accent)] w-4 h-4"
            />
          </label>

          <label className="flex items-center justify-between p-3 rounded-xl bg-black/25 border border-white/5 cursor-pointer">
            <div>
              <div className="font-semibold text-white">Lyrics Focus Blur</div>
              <div className="text-[10px] text-[#8E96A8]">Blur inactive lines unless hovered</div>
            </div>
            <input
              type="checkbox"
              checked={lookAndFeel.lyricsBlurFocus}
              onChange={(e) => onUpdateLookAndFeel({ lyricsBlurFocus: e.target.checked })}
              className="accent-[var(--accent)] w-4 h-4"
            />
          </label>

          <label className="flex items-center justify-between p-3 rounded-xl bg-black/25 border border-white/5 cursor-pointer">
            <div className="flex items-center gap-2">
              <Monitor className="w-4 h-4 text-[var(--accent)]" />
              <div>
                <div className="font-semibold text-white">Desktop Split View</div>
                <div className="text-[10px] text-[#8E96A8]">Player left + Library/Settings right on wide windows</div>
              </div>
            </div>
            <input
              type="checkbox"
              checked={lookAndFeel.desktopSplitView}
              onChange={(e) => onUpdateLookAndFeel({ desktopSplitView: e.target.checked })}
              className="accent-[var(--accent)] w-4 h-4"
            />
          </label>
        </div>
      </section>

      {/* OS Media & Lock-Screen Notification Controls */}
      <section className="p-4 sm:p-5 rounded-2xl bg-white/[0.04] border border-white/10 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Bell className="w-4 h-4 text-[var(--accent)]" />
            <h2>Media Notification &amp; Lock Screen Controls</h2>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={async () => {
                if (!isAndroidNative() && !nativeToastActive && notifPerm !== "granted") {
                  const res = await requestMediaNotificationPermission();
                  setNotifPerm(res);
                }
                setOsNotifEnabled(true);
                localStorage.setItem("aetheramp_os_notifications", "on");
                await api.testNotification();
                setNotifFeedback("Notification sent");
                setTimeout(() => setNotifFeedback(null), 2200);
              }}
              className="px-3 py-1.5 rounded-full bg-white/[0.08] border border-white/15 text-white text-xs font-semibold hover:bg-white/[0.15] transition"
            >
              {notifFeedback || "Test Notification"}
            </button>
            {isAndroidNative() ? (
              <button
                type="button"
                onClick={() => {
                  window.AetherAndroid?.callAsync("perm_btn", "POST", "/api/android/request-permissions", "{}");
                }}
                className="px-3 py-1.5 rounded-full bg-[var(--accent)] text-[#0C0D11] text-xs font-bold hover:brightness-110 transition"
              >
                Grant Android Permissions
              </button>
            ) : (
              notifPerm !== "granted" &&
              notifPerm !== "unsupported" && (
                <button
                  type="button"
                  onClick={async () => {
                    const res = await requestMediaNotificationPermission();
                    setNotifPerm(res);
                  }}
                  className="px-3 py-1.5 rounded-full bg-[var(--accent)] text-[#0C0D11] text-xs font-bold hover:brightness-110 transition"
                >
                  Allow Browser Alerts
                </button>
              )
            )}
          </div>
        </div>
        <label className="flex items-center justify-between p-3 rounded-xl bg-black/25 border border-white/5 cursor-pointer text-xs">
          <div>
            <div className="font-semibold text-white">Now Playing Notification Controls</div>
            <div className="text-[10px] text-[#8E96A8]">
              Shows song artwork, track info &amp; timeline in notifications (
              {isAndroidNative()
                ? "Android Media3 Notification & Lockscreen Active"
                : nativeToastActive
                  ? "Windows Toast + System Media Controls Active"
                  : notifPerm === "granted"
                    ? "Browser Notification & Media Session Active"
                    : "OS Media Session Active"}
              )
            </div>
          </div>
          <input
            type="checkbox"
            checked={osNotifEnabled}
            onChange={(e) => {
              const checked = e.target.checked;
              setOsNotifEnabled(checked);
              localStorage.setItem("aetheramp_os_notifications", checked ? "on" : "off");
              void api.setNotificationsConfig(checked).catch(() => {});
            }}
            className="accent-[var(--accent)] w-4 h-4"
          />
        </label>
      </section>

      {/* Local Music Folders */}
      <section className="p-4 sm:p-5 rounded-2xl bg-white/[0.04] border border-white/10 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Sliders className="w-4 h-4 text-[var(--accent)]" />
            <h2>Local Music Folders (100% Offline)</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={async () => {
                await api.restoreRemovedTracks();
                onLibraryChanged();
              }}
              title="Restore songs previously removed from app library"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/15 text-white/85 text-xs font-medium"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Restore Removed
            </button>
            <button
              onClick={async () => {
                const res = await api.pickLocalFolder();
                if (!res.cancelled) {
                  loadRoots();
                  onLibraryChanged();
                }
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--accent)] text-[#0C0D11] text-xs font-bold"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              Add Folder
            </button>
          </div>
        </div>

        <div className="space-y-1.5 text-xs">
          {roots.length === 0 && (
            <div className="text-[#8E96A8] py-2">No folders registered yet. Add a folder to scan local FLAC/audio files.</div>
          )}
          {roots.map((r) => (
            <div
              key={r.id}
              className="flex items-center justify-between p-2.5 rounded-xl bg-black/25 border border-white/5"
            >
              <div className="truncate pr-3">
                <div className="font-semibold text-white">{r.display_name}</div>
                <div className="text-[10px] text-[#8E96A8] truncate">{r.path}</div>
              </div>
              <button
                onClick={async () => {
                  await api.removeRoot(r.id);
                  loadRoots();
                  onLibraryChanged();
                }}
                aria-label="Remove Folder"
                className="p-1.5 rounded-full text-white/40 hover:text-red-400 hover:bg-white/5"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
