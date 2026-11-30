import React, { useState, useRef, useEffect } from 'react';
import { Play, Pause, SkipForward, SkipBack, Music, Disc, Zap, Waves, RotateCcw, Repeat, Volume2, FastForward } from 'lucide-react';
import { Button } from '@/components/ui/button';
import DiscoLights from './DiscoLights';
import { useAudioLogic } from '@/hooks/useAudioLogic';
import WaveformDisplay from './WaveformDisplay';
import HotCuePads, { HOT_CUE_COLORS } from './HotCuePads';

interface DeckBProps {
  deckB: any;
  bpmB: number;
  deckBEQ: any;
  deckBEffects: any;
  toggleDeckB: () => void;
  updateDeckBVolume: (volume: number) => void;
  updateDeckBEQ: (eq: any) => void;
  updateDeckBEffects: (effects: any) => void;
  updateDeckBDelay?: (delayTime: number) => void;
  updateDeckBReverb?: (reverbLevel: number) => void;
  toggleDeckBReverb: () => void;
  toggleDeckBEcho: () => void;
  // New advanced features
  setLoopIn?: (position: number) => void;
  setLoopOut?: (position: number) => void;
  toggleLoop?: () => void;
  setCuePoint?: (position: number) => void;
  jumpToCue?: () => void;
  beatJump?: (beats: number) => void;
  toggleSlipMode?: () => void;
  // Disco lights
  discoLightsEnabled?: boolean;
  onLoadTrack?: (song: any) => void;
}

const DeckB: React.FC<DeckBProps> = ({
  deckB,
  bpmB,
  deckBEQ,
  deckBEffects,
  toggleDeckB,
  updateDeckBVolume,
  updateDeckBEQ,
  updateDeckBEffects,
  updateDeckBDelay,
  updateDeckBReverb,
  toggleDeckBReverb,
  toggleDeckBEcho,
  setLoopIn,
  setLoopOut,
  toggleLoop,
  setCuePoint,
  jumpToCue,
  beatJump,
  toggleSlipMode,
  discoLightsEnabled = true,
  onLoadTrack,
}) => {
  // Local state for advanced features
  const [loopIn, setLoopInState] = useState<number | null>(null);
  const [loopOut, setLoopOutState] = useState<number | null>(null);
  const [isLooping, setIsLooping] = useState(false);
  const [cuePoint, setCuePointState] = useState<number | null>(null);
  const [isSlipMode, setIsSlipMode] = useState(false);
  const [hotCues, setHotCues] = useState<(number | null)[]>(Array(8).fill(null));
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationRef = useRef<number>();
  const barsRef = useRef<Float32Array>(new Float32Array(32));
  const droppedBlobUrlRef = useRef<string | null>(null);
  const loopInRef = useRef<number | null>(loopIn);
  const loopOutRef = useRef<number | null>(loopOut);
  const cuePointRef = useRef<number | null>(cuePoint);
  const durationRef = useRef<number>(deckB.duration || 0);
  loopInRef.current = loopIn;
  loopOutRef.current = loopOut;
  cuePointRef.current = cuePoint;
  durationRef.current = deckB.duration || 0;

  const {clearCurrentBid} = useAudioLogic();
  // Vinyl scratching state
  const [isScratching, setIsScratching] = useState(false);
  const [lastMouseY, setLastMouseY] = useState(0);
  const [originalPlaybackRate, setOriginalPlaybackRate] = useState(1);
  const vinylRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      if (droppedBlobUrlRef.current) {
        URL.revokeObjectURL(droppedBlobUrlRef.current);
        droppedBlobUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if((deckB?.position > 43) && (deckB?.position < 46) ){
      clearCurrentBid(deckB?.currentTrack)
    }
  },[deckB?.position])

  // Draw circular visualizer directly on 2D canvas at 20fps with ZERO React re-renders
  const drawVisualizerFrame = useRef((showBars: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height } = canvas;
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = Math.min(width, height) / 2 - 20;

    ctx.clearRect(0, 0, width, height);

    if (showBars) {
      const bars = barsRef.current;
      const barCount = bars.length;
      const angleStep = (Math.PI * 2) / barCount;
      const bandColors = ['#2563eb', '#3b82f6', '#06b6d4', '#67e8f9'];

      ctx.lineWidth = 3;
      ctx.lineCap = 'round';

      // Batch into 4 color passes instead of allocating 32 gradients per frame
      for (let band = 0; band < 4; band++) {
        ctx.strokeStyle = bandColors[band];
        ctx.beginPath();
        const start = band * 8;
        const end = start + 8;
        for (let index = start; index < end; index++) {
          const angle = index * angleStep - Math.PI / 2;
          const barHeight = bars[index] * 22;
          const innerRadius = radius - 5;
          const outerRadius = innerRadius + barHeight;
          const cosA = Math.cos(angle);
          const sinA = Math.sin(angle);
          ctx.moveTo(centerX + cosA * innerRadius, centerY + sinA * innerRadius);
          ctx.lineTo(centerX + cosA * outerRadius, centerY + sinA * outerRadius);
        }
        ctx.stroke();
      }
    }

    const dur = durationRef.current;
    const indicatorRadius = radius + 16;

    if (loopInRef.current !== null && dur > 0) {
      const angle = (loopInRef.current / dur) * Math.PI * 2 - Math.PI / 2;
      ctx.fillStyle = '#10b981';
      ctx.beginPath();
      ctx.arc(centerX + Math.cos(angle) * indicatorRadius, centerY + Math.sin(angle) * indicatorRadius, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    if (loopOutRef.current !== null && dur > 0) {
      const angle = (loopOutRef.current / dur) * Math.PI * 2 - Math.PI / 2;
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(centerX + Math.cos(angle) * indicatorRadius, centerY + Math.sin(angle) * indicatorRadius, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    if (cuePointRef.current !== null && dur > 0) {
      const angle = (cuePointRef.current / dur) * Math.PI * 2 - Math.PI / 2;
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(centerX + Math.cos(angle) * indicatorRadius, centerY + Math.sin(angle) * indicatorRadius, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  useEffect(() => {
    if (!deckB.isPlaying) {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
        animationRef.current = undefined;
      }
      barsRef.current.fill(0);
      drawVisualizerFrame.current(false);
      return;
    }

    let lastTime = 0;
    const tick = (now: number) => {
      if (document.hidden) {
        animationRef.current = undefined;
        return;
      }
      animationRef.current = requestAnimationFrame(tick);
      if (now - lastTime < 50) return; // Cap at 20fps
      lastTime = now;

      const bars = barsRef.current;
      for (let i = 0; i < 32; i++) {
        const boost = i < 8 ? 1.5 : i < 16 ? 1.2 : i >= 24 ? 1.3 : 1;
        bars[i] = (Math.random() * 0.8 + 0.2) * boost;
      }
      drawVisualizerFrame.current(true);
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (animationRef.current) {
          cancelAnimationFrame(animationRef.current);
          animationRef.current = undefined;
        }
      } else if (!animationRef.current) {
        animationRef.current = requestAnimationFrame(tick);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    if (!document.hidden) {
      animationRef.current = requestAnimationFrame(tick);
    }

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
        animationRef.current = undefined;
      }
    };
  }, [deckB.isPlaying]);

  useEffect(() => {
    if (!deckB.isPlaying) {
      drawVisualizerFrame.current(false);
    }
  }, [deckB.isPlaying, deckB.duration, loopIn, loopOut, cuePoint]);

  // Handler functions
  const handleSetLoopIn = () => {
    const currentPosition = deckB.position || 0;
    setLoopInState(currentPosition);
    setLoopIn?.(currentPosition);
  };

  const handleSetLoopOut = () => {
    const currentPosition = deckB.position || 0;
    setLoopOutState(currentPosition);
    setLoopOut?.(currentPosition);
  };

  const handleToggleLoop = () => {
    setIsLooping(!isLooping);
    toggleLoop?.();
  };

  const handleSetCue = () => {
    const currentPosition = deckB.position || 0;
    setCuePointState(currentPosition);
    setCuePoint?.(currentPosition);
  };

  const handleJumpToCue = () => {
    if (cuePoint !== null) {
      jumpToCue?.();
    }
  };

  const handleBeatJump = (beats: number) => {
    beatJump?.(beats);
  };

  const handleToggleSlip = () => {
    setIsSlipMode(!isSlipMode);
    toggleSlipMode?.();
  };

  // Vinyl scratching handlers
  const handleVinylMouseDown = (e: React.MouseEvent) => {
    if (!deckB.currentTrack) return;

    console.log('🎵 Deck B Vinyl scratch started');
    setIsScratching(true);
    setLastMouseY(e.clientY);

    // Pause the track using the toggle function
    if (deckB.isPlaying) {
      setOriginalPlaybackRate(1);
      toggleDeckB?.(); // This will pause the track
    }

    // Prevent text selection
    e.preventDefault();
    e.stopPropagation();
  };

  const handleVinylMouseMove = (e: React.MouseEvent) => {
    if (!isScratching || !deckB.currentTrack) return;

    const deltaY = e.clientY - lastMouseY;

    // Play scratch sound effect based on movement
    if (Math.abs(deltaY) > 5) {
      console.log('🎵 Deck B Triggering scratch sound effect');
      // Trigger scratch sound effect
      const scratchEvent = new CustomEvent('playScratchEffect');
      window.dispatchEvent(scratchEvent);
    }

    setLastMouseY(e.clientY);
    e.preventDefault();
    e.stopPropagation();
  };

  const handleVinylMouseUp = () => {
    if (!isScratching) return;

    console.log('🎵 Deck B Vinyl scratch ended');
    setIsScratching(false);

    // Resume playback if it was playing before scratching
    if (originalPlaybackRate > 0 && !deckB.isPlaying) {
      toggleDeckB?.(); // This will resume the track
    }
  };

  // Add global mouse up listener for when mouse leaves vinyl area
  React.useEffect(() => {
    const handleGlobalMouseUp = () => {
      if (isScratching) {
        handleVinylMouseUp();
      }
    };

    document.addEventListener('mouseup', handleGlobalMouseUp);
    document.addEventListener('mouseleave', handleGlobalMouseUp);

    return () => {
      document.removeEventListener('mouseup', handleGlobalMouseUp);
      document.removeEventListener('mouseleave', handleGlobalMouseUp);
    };
  }, [isScratching, deckB.isPlaying, originalPlaybackRate]);

  // Drag and Drop Handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const songData = e.dataTransfer.getData('application/json');
    if (songData) {
      try {
        const song = JSON.parse(songData);
        onLoadTrack?.(song);
      } catch (err) {}
    } else if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      if (file.type.startsWith('audio/')) {
        if (droppedBlobUrlRef.current) {
          URL.revokeObjectURL(droppedBlobUrlRef.current);
        }
        const url = URL.createObjectURL(file);
        droppedBlobUrlRef.current = url;
        const song = {
          id: `dropped-${Date.now()}`,
          title: file.name.replace(/\.[^/.]+$/, ""),
          artist: 'Dropped File',
          albumArt: '',
          url: url,
          audioUrl: url,
          duration: 0,
          action: 'stop',
          isPlaying: false,
          isSuggested: false,
          isLocal: true,
        };
        onLoadTrack?.(song);
      }
    }
  };

  return (
    <DiscoLights isPlaying={deckB.isPlaying} deckId="B" enabled={discoLightsEnabled} className="h-full">
      <div
        className="glass-card min-h-full p-3.5 animate-fade-in-up font-montserrat-light transition-colors hover:border-blue-500/50 border border-transparent flex flex-col justify-between gap-2"
        style={{ animationDelay: '0.2s' }}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        {/* Deck Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-blue-500 to-blue-700 flex items-center justify-center">
              <Disc className="w-4 h-4 text-white animate-spin" style={{ animationDuration: deckB.isPlaying ? '2s' : '0s' }} />
            </div>
            <h2 className="text-base font-montserrat-bold text-white">Deck B</h2>
          </div>
          {bpmB > 0 && (
            <span className="text-[11px] font-montserrat-bold text-blue-300 bg-blue-500/15 border border-blue-500/30 rounded px-2 py-0.5 tabular-nums">
              {Math.round(bpmB)} BPM
            </span>
          )}
        </div>

        {/* Vinyl with Music Visualizer */}
        <div className="relative py-1 flex items-center justify-center">
          {/* Music Visualizer Canvas - positioned behind vinyl */}
          <canvas
            ref={canvasRef}
            width={144}
            height={144}
            className="absolute w-36 h-36 pointer-events-none"
            style={{ zIndex: 1 }}
          />

          {/* Vinyl Simulation - positioned on top of visualizer with scratching */}
          <div
            ref={vinylRef}
            className={`relative w-24 h-24 bg-gradient-to-br from-gray-800 to-black rounded-full border-2 ${
              isScratching ? 'border-red-500' : 'border-blue-400/30'
            } flex items-center justify-center cursor-grab active:cursor-grabbing transition-colors`}
            style={{ zIndex: 2 }}
            onMouseDown={handleVinylMouseDown}
            onMouseMove={handleVinylMouseMove}
            onMouseUp={handleVinylMouseUp}
          >
            <div
              className={`w-20 h-20 bg-gradient-to-br from-blue-600 to-blue-800 rounded-full flex items-center justify-center p-1.5 ${
                deckB.isPlaying && !isScratching ? 'animate-spin' : ''
              }`}
              style={{ animationDuration: '3s' }}
            >
              {deckB.currentTrack?.albumArt ? (
                <img src={deckB.currentTrack.albumArt} alt="Album Art" className="w-full h-full rounded-full object-cover" />
              ) : (
                <Music className="w-5 h-5 text-white" />
              )}
            </div>

            {/* Scratch indicator */}
            {isScratching && (
              <div className="absolute inset-0 rounded-full border-2 border-red-500 animate-pulse" />
            )}
          </div>
        </div>

        {/* Waveform Display + Track Info */}
        <div className="space-y-1.5">
          <WaveformDisplay
            audioUrl={deckB.currentTrack?.audioUrl || deckB.currentTrack?.url}
            position={deckB.position || 0}
            duration={deckB.duration || 0}
            isPlaying={deckB.isPlaying}
            color="#3b82f6"
            height={46}
            hotCues={hotCues}
            hotCueColors={HOT_CUE_COLORS}
            loopIn={loopIn}
            loopOut={loopOut}
            onSeek={(pos) => {
              const audio = document.querySelector('#deckB-audio') as HTMLAudioElement;
              if (audio) audio.currentTime = pos;
            }}
          />

          <div className="bg-gradient-to-r from-blue-500/20 to-transparent rounded-lg px-2.5 py-1.5">
            <p className="text-gray-300 text-xs truncate">
              {deckB.currentTrack ? `${deckB.currentTrack.artist} - ${deckB.currentTrack.title}` : 'Drop a track or select from library'}
            </p>
          </div>
        </div>

        {/* Hot Cues */}
        <HotCuePads
          hotCues={hotCues}
          currentPosition={deckB.position || 0}
          isDisabled={!deckB.currentTrack}
          onSet={(index, pos) => {
            const updated = [...hotCues];
            updated[index] = pos;
            setHotCues(updated);
          }}
          onJump={(index) => {
            const pos = hotCues[index];
            if (pos == null) return;
            const audio = document.querySelector('#deckB-audio') as HTMLAudioElement;
            if (audio) audio.currentTime = pos;
          }}
          onClear={(index) => {
            const updated = [...hotCues];
            updated[index] = null;
            setHotCues(updated);
          }}
        />

        {/* Transport Controls */}
        <div className="flex justify-center gap-2">
          <Button variant="outline" size="sm" className="h-8 border-blue-400 text-blue-400 hover:bg-blue-400 hover:text-white">
            <SkipBack className="w-4 h-4" />
          </Button>
          <Button
            size="sm"
            onClick={toggleDeckB}
            className="h-8 bg-blue-500 hover:bg-blue-600 text-white px-6"
            disabled={!deckB.currentTrack || deckB.isLoading}
          >
            {deckB.isLoading ? (
              <div className="w-4 h-4 border border-white border-t-transparent rounded-full animate-spin" />
            ) : deckB.isPlaying ? (
              <Pause className="w-4 h-4" />
            ) : (
              <Play className="w-4 h-4" />
            )}
          </Button>
          <Button variant="outline" size="sm" className="h-8 border-blue-400 text-blue-400 hover:bg-blue-400 hover:text-white">
            <SkipForward className="w-4 h-4" />
          </Button>
        </div>

        {/* Volume & EQ Controls */}
        <div className="space-y-2">
          <div>
            <div className="flex items-center justify-between text-xs mb-1">
              <label className="text-white font-montserrat-bold">Volume</label>
              <span className="text-gray-200 font-montserrat-bold tabular-nums">
                {typeof deckB.volume === 'number' ? deckB.volume : 75}%
              </span>
            </div>
            <input
              type="range"
              min="0"
              max="100"
              value={deckB.volume}
              onChange={(e) => updateDeckBVolume(Number(e.target.value))}
              className="w-full h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer slider-blue block"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="text-center">
              <label className="text-white text-[11px] block mb-1">High</label>
              <input
                type="range"
                min="0"
                max="100"
                value={deckBEQ.high}
                onChange={(e) => updateDeckBEQ({ ...deckBEQ, high: Number(e.target.value) })}
                className="w-full h-1.5 bg-gray-700 rounded slider-blue block"
              />
            </div>
            <div className="text-center">
              <label className="text-white text-[11px] block mb-1">Mid</label>
              <input
                type="range"
                min="0"
                max="100"
                value={deckBEQ.mid}
                onChange={(e) => updateDeckBEQ({ ...deckBEQ, mid: Number(e.target.value) })}
                className="w-full h-1.5 bg-gray-700 rounded slider-blue block"
              />
            </div>
            <div className="text-center">
              <label className="text-white text-[11px] block mb-1">Low</label>
              <input
                type="range"
                min="0"
                max="100"
                value={deckBEQ.low}
                onChange={(e) => updateDeckBEQ({ ...deckBEQ, low: Number(e.target.value) })}
                className="w-full h-1.5 bg-gray-700 rounded slider-blue block"
              />
            </div>
          </div>
        </div>

        {/* Performance Buttons (Effects, Loop, Beat Jump, Cue/Slip) */}
        <div className="space-y-1.5">
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className={`h-7 text-xs border-blue-400 text-blue-400 hover:bg-blue-400 hover:text-white ${
                deckBEffects.reverb > 0 ? 'bg-blue-400 text-white' : ''
              }`}
              onClick={toggleDeckBReverb}
            >
              <Zap className="w-3.5 h-3.5 mr-1" />
              Reverb
            </Button>
            <Button
              variant="outline"
              size="sm"
              className={`h-7 text-xs border-blue-400 text-blue-400 hover:bg-blue-400 hover:text-white ${
                deckBEffects.delay > 0 ? 'bg-blue-400 text-white' : ''
              }`}
              onClick={toggleDeckBEcho}
            >
              <Waves className="w-3.5 h-3.5 mr-1" />
              Echo
            </Button>
          </div>

          <div className="grid grid-cols-4 gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={handleSetLoopIn}
              className="h-7 border-green-400 text-green-400 hover:bg-green-400 hover:text-white text-xs px-1"
            >
              IN
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleSetLoopOut}
              className="h-7 border-red-400 text-red-400 hover:bg-red-400 hover:text-white text-xs px-1"
            >
              OUT
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleToggleLoop}
              title="Toggle Loop"
              className={`h-7 border-blue-400 text-blue-400 hover:bg-blue-400 hover:text-white text-xs px-1 ${
                isLooping ? 'bg-blue-400 text-white' : ''
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleSetCue}
              title="Set Cue Point"
              className="h-7 border-orange-400 text-orange-400 hover:bg-orange-400 hover:text-white text-xs px-1"
            >
              <Volume2 className="w-3.5 h-3.5" />
            </Button>
          </div>

          <div className="grid grid-cols-4 gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleBeatJump(-4)}
              className="h-7 border-blue-400 text-blue-400 hover:bg-blue-400 hover:text-white text-xs px-1"
            >
              -4
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleBeatJump(-1)}
              className="h-7 border-blue-400 text-blue-400 hover:bg-blue-400 hover:text-white text-xs px-1"
            >
              -1
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleBeatJump(1)}
              className="h-7 border-blue-400 text-blue-400 hover:bg-blue-400 hover:text-white text-xs px-1"
            >
              +1
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleBeatJump(4)}
              className="h-7 border-blue-400 text-blue-400 hover:bg-blue-400 hover:text-white text-xs px-1"
            >
              +4
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={handleJumpToCue}
              className="h-7 text-xs border-orange-400 text-orange-400 hover:bg-orange-400 hover:text-white"
              disabled={cuePoint === null}
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1" />
              CUE
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleToggleSlip}
              className={`h-7 text-xs border-blue-400 text-blue-400 hover:bg-blue-400 hover:text-white ${
                isSlipMode ? 'bg-blue-400 text-white' : ''
              }`}
            >
              <FastForward className="w-3.5 h-3.5 mr-1" />
              SLIP
            </Button>
          </div>
        </div>
      </div>
    </DiscoLights>
  );
};

export default React.memo(DeckB);