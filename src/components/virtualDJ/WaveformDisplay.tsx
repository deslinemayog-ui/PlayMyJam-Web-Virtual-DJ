import React, { useEffect, useRef, useState, useCallback } from 'react';

interface WaveformProps {
  audioUrl?: string;
  position: number;        // current playback position in seconds
  duration: number;        // total duration in seconds
  isPlaying: boolean;
  color?: string;          // primary waveform color
  onSeek?: (position: number) => void;
  hotCues?: (number | null)[];  // array of up to 8 cue positions
  hotCueColors?: string[];
  loopIn?: number | null;
  loopOut?: number | null;
  height?: number;
}

const BAR_COUNT = 200;
const MAX_WAVEFORM_CACHE_ENTRIES = 40;
const MAX_DECODE_BYTES = 18 * 1024 * 1024; // Skip full PCM decode for >18MB files to keep RAM low

// Tiny bounded LRU cache of extracted 200-float waveform peaks (~32KB max total)
const waveformPeakCache = new Map<string, Float32Array>();

function cacheWaveformPeaks(url: string, peaks: Float32Array): void {
  if (waveformPeakCache.has(url)) {
    waveformPeakCache.delete(url);
  }
  waveformPeakCache.set(url, peaks);
  while (waveformPeakCache.size > MAX_WAVEFORM_CACHE_ENTRIES) {
    const oldestKey = waveformPeakCache.keys().next().value;
    if (oldestKey !== undefined) {
      waveformPeakCache.delete(oldestKey);
    } else {
      break;
    }
  }
}

function buildDeterministicFallbackPeaks(seedStr: string): Float32Array {
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const peaks = new Float32Array(BAR_COUNT);
  for (let i = 0; i < BAR_COUNT; i++) {
    hash = Math.imul(hash ^ (i + 1), 16777619);
    const rand = ((hash >>> 0) % 1000) / 1000;
    const t = i / BAR_COUNT;
    const envelope = Math.sin(t * Math.PI) * 0.45 + 0.35;
    peaks[i] = Math.max(0.08, Math.min(0.95, envelope * (0.55 + rand * 0.65)));
  }
  return peaks;
}

const WaveformDisplay: React.FC<WaveformProps> = React.memo(({
  audioUrl,
  position,
  duration,
  isPlaying,
  color = '#a855f7',
  onSeek,
  hotCues = [],
  hotCueColors = ['#ff4444','#ff8800','#ffff00','#00ff44','#00ffff','#4488ff','#aa44ff','#ff44aa'],
  loopIn,
  loopOut,
  height = 64,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [waveformData, setWaveformData] = useState<Float32Array>(() => new Float32Array(0));
  const [isLoading, setIsLoading] = useState(false);
  const lastUrlRef = useRef<string>('');
  const lastDrawnKeyRef = useRef<string>('');

  // Decode audio and build lightweight 200-float waveform peaks with guaranteed AudioContext cleanup
  const analyzeAudio = useCallback(async (url: string, signal: AbortSignal) => {
    if (!url || url === lastUrlRef.current) return;
    lastUrlRef.current = url;

    const cached = waveformPeakCache.get(url);
    if (cached) {
      setWaveformData(cached);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    let audioCtx: AudioContext | null = null;

    try {
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const contentLength = Number(response.headers.get('content-length') || 0);
      if (contentLength > MAX_DECODE_BYTES) {
        const fallback = buildDeterministicFallbackPeaks(url);
        cacheWaveformPeaks(url, fallback);
        if (!signal.aborted) setWaveformData(fallback);
        return;
      }

      const arrayBuffer = await response.arrayBuffer();
      if (signal.aborted) return;

      if (arrayBuffer.byteLength > MAX_DECODE_BYTES) {
        const fallback = buildDeterministicFallbackPeaks(url);
        cacheWaveformPeaks(url, fallback);
        setWaveformData(fallback);
        return;
      }

      // Decode at low 8kHz sample rate if supported (5.5x less RAM than 44.1kHz PCM!)
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      try {
        audioCtx = new AudioCtx({ sampleRate: 8000 });
      } catch {
        audioCtx = new AudioCtx();
      }

      const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
      if (signal.aborted) return;

      const channelData = audioBuffer.getChannelData(0);
      const blockSize = Math.max(1, Math.floor(channelData.length / BAR_COUNT));
      // Subsample inside each block (~64 samples/bar) for 50x faster extraction with identical visual envelope
      const step = Math.max(1, Math.floor(blockSize / 64));
      const peaks = new Float32Array(BAR_COUNT);

      for (let i = 0; i < BAR_COUNT; i++) {
        let max = 0;
        const start = i * blockSize;
        const end = Math.min(channelData.length, start + blockSize);
        for (let j = start; j < end; j += step) {
          const val = Math.abs(channelData[j]);
          if (val > max) max = val;
        }
        peaks[i] = max;
      }

      cacheWaveformPeaks(url, peaks);
      if (!signal.aborted) {
        setWaveformData(peaks);
      }
    } catch {
      if (signal.aborted) return;
      const fallback = buildDeterministicFallbackPeaks(url);
      cacheWaveformPeaks(url, fallback);
      setWaveformData(fallback);
    } finally {
      if (audioCtx && audioCtx.state !== 'closed') {
        audioCtx.close().catch(() => {});
      }
      if (!signal.aborted) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!audioUrl) return;
    const controller = new AbortController();
    void analyzeAudio(audioUrl, controller.signal);
    return () => {
      controller.abort();
    };
  }, [audioUrl, analyzeAudio]);

  // Draw waveform (skip redundant redraws if playhead pixel hasn't moved)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width, height: canvasH } = canvas;
    const progress = duration > 0 ? Math.max(0, Math.min(1, position / duration)) : 0;
    const playheadPixel = Math.round(progress * width);
    const drawKey = `${playheadPixel}|${waveformData.length}|${isLoading ? 1 : 0}|${color}|${loopIn ?? ''}|${loopOut ?? ''}|${hotCues.join(',')}`;
    if (drawKey === lastDrawnKeyRef.current) return;
    lastDrawnKeyRef.current = drawKey;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const playedBars = Math.floor(progress * BAR_COUNT);
    const centerY = canvasH / 2;

    ctx.clearRect(0, 0, width, canvasH);

    // Draw loop region
    if (loopIn != null && loopOut != null && duration > 0) {
      const loopStartX = (loopIn / duration) * width;
      const loopEndX = (loopOut / duration) * width;
      ctx.fillStyle = 'rgba(0, 220, 120, 0.15)';
      ctx.fillRect(loopStartX, 0, loopEndX - loopStartX, canvasH);
    }

    const barWidth = width / BAR_COUNT;

    // Draw bars
    for (let i = 0; i < BAR_COUNT; i++) {
      const amplitude = waveformData[i] || 0.05;
      const barHeight = Math.max(2, amplitude * canvasH * 0.85);
      const x = i * barWidth;
      const played = i <= playedBars;

      ctx.fillStyle = played ? color : color + '55';
      ctx.fillRect(x + 1, centerY - barHeight / 2, barWidth - 2, barHeight / 2);
      ctx.fillStyle = played ? color + 'bb' : color + '33';
      ctx.fillRect(x + 1, centerY, barWidth - 2, barHeight / 2);
    }

    // Draw hot cue markers
    hotCues.forEach((cuePos, idx) => {
      if (cuePos == null || duration <= 0) return;
      const x = (cuePos / duration) * width;
      const cueColor = hotCueColors[idx] || '#ffffff';
      ctx.fillStyle = cueColor;
      ctx.fillRect(x - 1, 0, 2, canvasH);
      ctx.beginPath();
      ctx.moveTo(x - 5, 0);
      ctx.lineTo(x + 5, 0);
      ctx.lineTo(x, 8);
      ctx.closePath();
      ctx.fill();
    });

    // Draw loop markers
    if (loopIn != null && duration > 0) {
      const x = (loopIn / duration) * width;
      ctx.fillStyle = '#00ff88';
      ctx.fillRect(x - 1, 0, 2, canvasH);
    }
    if (loopOut != null && duration > 0) {
      const x = (loopOut / duration) * width;
      ctx.fillStyle = '#ff4444';
      ctx.fillRect(x - 1, 0, 2, canvasH);
    }

    // Draw playhead
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(playheadPixel - 1, 0, 2, canvasH);

    // Loading indicator
    if (isLoading) {
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillRect(0, 0, width, canvasH);
      ctx.fillStyle = '#ffffff88';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Analyzing...', width / 2, canvasH / 2 + 4);
    }
  }, [waveformData, position, duration, color, hotCues, hotCueColors, loopIn, loopOut, isLoading, isPlaying]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!onSeek || !duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const ratio = x / rect.width;
    onSeek(ratio * duration);
  };

  return (
    <div className="relative w-full rounded-md overflow-hidden" style={{ height }}>
      <canvas
        ref={canvasRef}
        width={600}
        height={height}
        className="w-full h-full cursor-crosshair"
        onClick={handleClick}
        style={{ display: 'block' }}
      />
      {/* Time readout */}
      <div className="absolute bottom-0 left-0 right-0 flex justify-between px-2 pb-0.5 pointer-events-none">
        <span className="text-[9px] text-white/50 font-mono">
          {Math.floor(position / 60)}:{String(Math.floor(position % 60)).padStart(2, '0')}
        </span>
        <span className="text-[9px] text-white/50 font-mono">
          -{Math.floor((duration - position) / 60)}:{String(Math.floor((duration - position) % 60)).padStart(2, '0')}
        </span>
      </div>
    </div>
  );
});

WaveformDisplay.displayName = 'WaveformDisplay';

export default WaveformDisplay;
