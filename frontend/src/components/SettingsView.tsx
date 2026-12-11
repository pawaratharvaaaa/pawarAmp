import React, { useEffect, useState } from "react";
import { Bell, FolderPlus, Headphones, Monitor, Palette, Sliders, Trash2 } from "lucide-react";
import { api } from "../api";
import { requestMediaNotificationPermission } from "../hooks/useMediaSession";
import type { AudioDeviceInfo, DitherMode, DspConfig, LookAndFeelSettings, OutputConfig } from "../types";

interface SettingsViewProps {
  devices: AudioDeviceInfo[];
  outputConfig: OutputConfig;
  dspConfig: DspConfig;
  lookAndFeel: LookAndFeelSettings;
  onUpdateOutput: (cfg: OutputConfig) => void;
  onUpdateDsp: (cfg: DspConfig) => void;
  onUpdateLookAndFeel: (patch: Partial<LookAndFeelSettings>) => void;
  onLibraryChanged: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  devices,
  outputConfig,
  dspConfig,
  lookAndFeel,
  onUpdateOutput,
  onUpdateDsp,
  onUpdateLookAndFeel,
  onLibraryChanged,
}) => {
  const [roots, setRoots] = useState<{ id: number; path: string; display_name: string }[]>([]);
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported",
  );
  const [osNotifEnabled, setOsNotifEnabled] = useState<boolean>(
    () => localStorage.getItem("aetheramp_os_notifications") !== "off",
  );

  const loadRoots = () => api.listRoots().then(setRoots);

  useEffect(() => {
    loadRoots();
  }, []);

  return (
    <div className="h-full w-full overflow-y-auto px-4 sm:px-6 pt-4 pb-28 space-y-5 max-w-3xl mx-auto">
      {/* Audio Output & Hi-Res WASAPI */}
      <section className="p-4 sm:p-5 rounded-2xl bg-white/[0.04] border border-white/10 space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Headphones className="w-4 h-4 text-[var(--accent)]" />
          <h2>Audio Output &amp; Hi-Res Engine (Windows WASAPI / ASIO)</h2>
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

      {/* Look & Feel (Poweramp Skin Customization) */}
      <section className="p-4 sm:p-5 rounded-2xl bg-white/[0.04] border border-white/10 space-y-4">
        <div className="flex items-center gap-2 text-sm font-bold text-white">
          <Palette className="w-4 h-4 text-[var(--accent)]" />
          <h2>Look &amp; Feel (Poweramp v3 Dark Obsidian Skin)</h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="text-[#9BA3B4]">Accent Color Source</span>
            <select
              value={lookAndFeel.accentMode}
              onChange={(e) =>
                onUpdateLookAndFeel({ accentMode: e.target.value as LookAndFeelSettings["accentMode"] })
              }
              className="bg-[#12151E] text-white px-3 py-2 rounded-xl border border-white/12"
            >
              <option value="dynamic">Dynamic (Extract from Album Cover)</option>
              <option value="amber">Classic Poweramp Amber (#FF9E2C)</option>
              <option value="cyan">Audiophile Cyan (#38BDF8)</option>
              <option value="emerald">Studio Emerald (#34D399)</option>
            </select>
          </label>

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
            <span className="text-[#9BA3B4]">Background Art Blur ({lookAndFeel.blurIntensity}px)</span>
            <input
              type="range"
              min={16}
              max={80}
              value={lookAndFeel.blurIntensity}
              onChange={(e) => onUpdateLookAndFeel({ blurIntensity: Number(e.target.value) })}
              className="pa-slider"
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
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Bell className="w-4 h-4 text-[var(--accent)]" />
            <h2>Media Notification &amp; Lock Screen Controls</h2>
          </div>
          {notifPerm !== "granted" && notifPerm !== "unsupported" && (
            <button
              type="button"
              onClick={async () => {
                const res = await requestMediaNotificationPermission();
                setNotifPerm(res);
              }}
              className="px-3 py-1.5 rounded-full bg-[var(--accent)] text-[#0C0D11] text-xs font-bold hover:brightness-110 transition"
            >
              Enable Notification
            </button>
          )}
        </div>
        <label className="flex items-center justify-between p-3 rounded-xl bg-black/25 border border-white/5 cursor-pointer text-xs">
          <div>
            <div className="font-semibold text-white">Now Playing Notification Controls</div>
            <div className="text-[10px] text-[#8E96A8]">
              Shows Play/Pause/Prev/Next in system media tray &amp; notifications ({notifPerm === "granted" ? "Active" : notifPerm === "denied" ? "Blocked in browser" : "OS Media Session Active"})
            </div>
          </div>
          <input
            type="checkbox"
            checked={osNotifEnabled}
            onChange={(e) => {
              const checked = e.target.checked;
              setOsNotifEnabled(checked);
              localStorage.setItem("aetheramp_os_notifications", checked ? "on" : "off");
            }}
            className="accent-[var(--accent)] w-4 h-4"
          />
        </label>
      </section>

      {/* Local Music Folders */}
      <section className="p-4 sm:p-5 rounded-2xl bg-white/[0.04] border border-white/10 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Sliders className="w-4 h-4 text-[var(--accent)]" />
            <h2>Local Music Folders (100% Offline)</h2>
          </div>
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
