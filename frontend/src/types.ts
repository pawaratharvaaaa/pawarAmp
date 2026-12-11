export type RepeatMode = "off" | "repeat_list" | "repeat_song" | "advance_list";
export type ShuffleMode = "off" | "all" | "songs" | "categories" | "songs_and_categories";
export type ReplayGainMode = "off" | "track" | "album" | "auto";
export type DitherMode = "none" | "tpdf";
export type EqFilterType = "peaking" | "low_shelf" | "high_shelf" | "low_pass" | "high_pass" | "band_pass";

export interface EqBand {
  freq_hz: number;
  gain_db: number;
  q: number;
  filter_type: EqFilterType;
  enabled: boolean;
}

export interface DspConfig {
  eq_enabled: boolean;
  tone_enabled: boolean;
  limiter_enabled: boolean;
  mode: "graphic" | "parametric";
  graphic_band_count: number;
  preamp_db: number;
  bass_knob: number;
  treble_knob: number;
  bass_freq_hz: number;
  treble_freq_hz: number;
  stereo_expand: number;
  balance: number;
  mono: boolean;
  channel_swap: boolean;
  reverb_enabled: boolean;
  reverb_mix: number;
  reverb_room: number;
  reverb_damp: number;
  tempo: number;
  replay_gain_mode: ReplayGainMode;
  rg_preamp_db: number;
  rg_prevent_clip: boolean;
  dither_mode: DitherMode;
  bit_perfect_bypass: boolean;
  bands: EqBand[];
  active_preset_name: string;
}

export interface FrequencyResponse {
  freqs: number[];
  gains_db: number[];
}

export interface EqPreset {
  id?: number;
  name: string;
  is_builtin: boolean;
  mode: "graphic" | "parametric";
  preamp_db: number;
  bass_knob: number;
  treble_knob: number;
  stereo_expand: number;
  limiter_enabled: boolean;
  bands: EqBand[];
}

export interface AudioDeviceInfo {
  id: string;
  index: number;
  name: string;
  host_api: string;
  max_output_channels: number;
  default_samplerate: number;
  supports_exclusive: boolean;
  is_default: boolean;
}

export interface OutputConfig {
  device_id: string | null;
  exclusive_mode: boolean;
  target_sample_rate: number | null;
  buffer_ms: number;
  crossfade_ms: number;
  gapless: boolean;
  volume: number;
}

export interface TrackInfo {
  id: number;
  folder_id: number;
  file_path: string;
  cue_sheet_path?: string | null;
  cue_index_start_ms?: number | null;
  cue_index_end_ms?: number | null;
  title: string;
  artist: string;
  album_artist?: string | null;
  album: string;
  genre?: string | null;
  track_number?: number | null;
  disc_number?: number | null;
  year?: number | null;
  duration_ms: number;
  codec: string;
  sample_rate: number;
  bit_depth: number;
  channels: number;
  bitrate_kbps: number;
  rg_track_gain_db?: number | null;
  rg_track_peak?: number | null;
  rg_album_gain_db?: number | null;
  rg_album_peak?: number | null;
  rating: number;
  play_count: number;
  artwork_hash?: string | null;
  dominant_color: string;
  secondary_color: string;
  has_embedded_lyrics: boolean;
  lyrics_offset_ms: number;
}

export interface FolderSummary {
  id: number;
  path: string;
  parent_id: number | null;
  display_name: string;
  is_root: number;
  track_count: number;
  artwork_hash: string | null;
  total_duration_ms: number;
}

export interface AlbumSummary {
  name: string;
  artist: string;
  track_count: number;
  year: number | null;
  codec: string;
  max_sample_rate: number;
  max_bit_depth: number;
  artwork_hash: string | null;
  dominant_color: string;
  total_duration_ms: number;
}

export interface ArtistSummary {
  name: string;
  track_count: number;
  album_count: number;
  artwork_hash: string | null;
}

export interface GenreSummary {
  name: string;
  track_count: number;
}

export interface PlaylistSummary {
  id: number;
  name: string;
  track_count: number;
}

export interface LyricWord {
  start_ms: number;
  text: string;
}

export interface LyricLine {
  timestamp_ms: number | null;
  text: string;
  words: LyricWord[];
}

export interface LyricsDocument {
  track_id: number;
  synced: boolean;
  enhanced: boolean;
  source_type: string;
  source_path: string | null;
  encoding: string;
  offset_ms: number;
  raw_text: string;
  lines: LyricLine[];
}

export interface PlaybackTelemetry {
  track_id: number | null;
  state: "stopped" | "playing" | "paused" | "loading";
  position_ms: number;
  duration_ms: number;
  peak_l_db: number;
  peak_r_db: number;
  limiter_active: boolean;
  source_sample_rate: number;
  source_bit_depth: number;
  source_codec: string;
  active_sample_rate: number;
  active_bit_depth: number;
  resampler_active: boolean;
  output_backend_label: string;
  repeat_mode: RepeatMode;
  shuffle_mode: ShuffleMode;
  volume: number;
  queue_index: number;
  queue_length: number;
  active_lyric_index: number;
  spectrum_bands: number[];
}

export interface QueueTrackItem extends TrackInfo {
  queue_position?: number;
}

export interface QueueState {
  current_index: number;
  tracks: QueueTrackItem[];
  telemetry: PlaybackTelemetry;
}

export type AccentMode =
  | "dynamic"
  | "amber"
  | "cyan"
  | "emerald"
  | "crimson"
  | "violet"
  | "gold"
  | "frost"
  | "custom";

export type SurfaceTheme = "obsidian" | "oled" | "midnight" | "charcoal" | "emerald_slate";
export type CoverShape = "rounded" | "sharp" | "circle";
export type UiFont = "jakarta" | "system" | "mono";

export interface LookAndFeelSettings {
  accentMode: AccentMode;
  customAccentColor: string;
  surfaceTheme: SurfaceTheme;
  uiFont: UiFont;
  coverShape: CoverShape;
  coverGlow: boolean;
  glassOpacity: number;
  blurIntensity: number;
  scrimOpacity: number;
  waveseekStyle: "centered" | "bottom" | "classic";
  showRemainingTime: boolean;
  desktopSplitView: boolean;
  lyricsFontSize: number;
  lyricsAlign: "center" | "left";
  lyricsDimOpacity: number;
  lyricsBlurFocus: boolean;
}
