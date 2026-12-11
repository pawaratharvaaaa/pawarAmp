from __future__ import annotations

from enum import Enum
from typing import Literal, Optional
from pydantic import BaseModel, Field


class RepeatMode(str, Enum):
    OFF = "off"
    REPEAT_LIST = "repeat_list"
    REPEAT_SONG = "repeat_song"
    ADVANCE_LIST = "advance_list"


class ShuffleMode(str, Enum):
    OFF = "off"
    ALL = "all"
    SONGS = "songs"
    CATEGORIES = "categories"
    SONGS_AND_CATEGORIES = "songs_and_categories"


class ReplayGainMode(str, Enum):
    OFF = "off"
    TRACK = "track"
    ALBUM = "album"
    AUTO = "auto"


class DitherMode(str, Enum):
    NONE = "none"
    TPDF = "tpdf"


class EqFilterType(str, Enum):
    PEAKING = "peaking"
    LOW_SHELF = "low_shelf"
    HIGH_SHELF = "high_shelf"
    LOW_PASS = "low_pass"
    HIGH_PASS = "high_pass"
    BAND_PASS = "band_pass"


class EqBand(BaseModel):
    freq_hz: float = Field(ge=15.0, le=22000.0)
    gain_db: float = Field(default=0.0, ge=-15.0, le=15.0)
    q: float = Field(default=1.41, ge=0.1, le=16.0)
    filter_type: EqFilterType = EqFilterType.PEAKING
    enabled: bool = True


class DspConfig(BaseModel):
    eq_enabled: bool = True
    tone_enabled: bool = True
    limiter_enabled: bool = True
    mode: Literal["graphic", "parametric"] = "graphic"
    graphic_band_count: int = Field(default=10)
    preamp_db: float = Field(default=0.0, ge=-15.0, le=15.0)
    bass_knob: float = Field(default=0.0, ge=-100.0, le=100.0)
    treble_knob: float = Field(default=0.0, ge=-100.0, le=100.0)
    bass_freq_hz: float = Field(default=85.0, ge=30.0, le=250.0)
    treble_freq_hz: float = Field(default=10000.0, ge=3000.0, le=16000.0)
    stereo_expand: float = Field(default=0.0, ge=0.0, le=100.0)
    balance: float = Field(default=0.0, ge=-1.0, le=1.0)
    mono: bool = False
    channel_swap: bool = False
    reverb_enabled: bool = False
    reverb_mix: float = Field(default=18.0, ge=0.0, le=100.0)
    reverb_room: float = Field(default=45.0, ge=0.0, le=100.0)
    reverb_damp: float = Field(default=50.0, ge=0.0, le=100.0)
    tempo: float = Field(default=1.0, ge=0.5, le=2.0)
    replay_gain_mode: ReplayGainMode = ReplayGainMode.AUTO
    rg_preamp_db: float = Field(default=0.0, ge=-12.0, le=12.0)
    rg_prevent_clip: bool = True
    dither_mode: DitherMode = DitherMode.TPDF
    bit_perfect_bypass: bool = False
    bands: list[EqBand] = Field(default_factory=list)
    active_preset_name: str = "Flat"


class EqPreset(BaseModel):
    id: Optional[int] = None
    name: str
    is_builtin: bool = False
    mode: Literal["graphic", "parametric"] = "graphic"
    preamp_db: float = 0.0
    bass_knob: float = 0.0
    treble_knob: float = 0.0
    stereo_expand: float = 0.0
    limiter_enabled: bool = True
    bands: list[EqBand] = Field(default_factory=list)


class AudioDeviceInfo(BaseModel):
    id: str
    index: int
    name: str
    host_api: str
    max_output_channels: int
    default_samplerate: int
    supports_exclusive: bool = False
    is_default: bool = False


class OutputConfig(BaseModel):
    device_id: Optional[str] = None
    exclusive_mode: bool = False
    target_sample_rate: Optional[int] = None  # None = Auto-match source track rate
    buffer_ms: int = Field(default=60, ge=10, le=300)
    crossfade_ms: int = Field(default=0, ge=0, le=12000)
    gapless: bool = True
    volume: float = Field(default=0.85, ge=0.0, le=1.0)


class LyricWord(BaseModel):
    start_ms: int
    text: str


class LyricLine(BaseModel):
    timestamp_ms: Optional[int] = None
    text: str
    words: list[LyricWord] = Field(default_factory=list)


class LyricsDocument(BaseModel):
    track_id: int
    synced: bool
    enhanced: bool = False
    source_type: str  # 'embedded_sylt', 'embedded_vorbis', 'embedded_mp4', 'sidecar_elrc', 'sidecar_lrc', 'sidecar_txt', 'embedded_uslt', 'none'
    source_path: Optional[str] = None
    encoding: str = "utf-8"
    offset_ms: int = 0
    raw_text: str = ""
    lines: list[LyricLine] = Field(default_factory=list)


class TrackInfo(BaseModel):
    id: int
    folder_id: int
    file_path: str
    cue_sheet_path: Optional[str] = None
    cue_index_start_ms: Optional[int] = None
    cue_index_end_ms: Optional[int] = None
    title: str
    artist: str
    album_artist: Optional[str] = None
    album: str
    genre: Optional[str] = None
    track_number: Optional[int] = None
    disc_number: Optional[int] = None
    year: Optional[int] = None
    duration_ms: int
    codec: str
    sample_rate: int
    bit_depth: int
    channels: int
    bitrate_kbps: int
    rg_track_gain_db: Optional[float] = None
    rg_track_peak: Optional[float] = None
    rg_album_gain_db: Optional[float] = None
    rg_album_peak: Optional[float] = None
    rating: int = 0
    play_count: int = 0
    artwork_hash: Optional[str] = None
    dominant_color: str = "#ff9e2c"
    secondary_color: str = "#38bdf8"
    has_embedded_lyrics: bool = False
    lyrics_offset_ms: int = 0


class PlaybackTelemetry(BaseModel):
    track_id: Optional[int] = None
    state: Literal["stopped", "playing", "paused", "loading"] = "stopped"
    position_ms: int = 0
    duration_ms: int = 0
    peak_l_db: float = -96.0
    peak_r_db: float = -96.0
    limiter_active: bool = False
    source_sample_rate: int = 0
    source_bit_depth: int = 0
    source_codec: str = ""
    active_sample_rate: int = 0
    active_bit_depth: int = 64
    resampler_active: bool = False
    output_backend_label: str = "Windows Audio"
    repeat_mode: RepeatMode = RepeatMode.REPEAT_LIST
    shuffle_mode: ShuffleMode = ShuffleMode.OFF
    volume: float = 0.85
    queue_index: int = -1
    queue_length: int = 0
    active_lyric_index: int = -1
    spectrum_bands: list[float] = Field(default_factory=list)
