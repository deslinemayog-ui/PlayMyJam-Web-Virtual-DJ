import React, { useRef, useState } from 'react';
import {
  ExternalLink,
  Maximize2,
  Minimize2,
  Settings2,
  X,
  GripHorizontal,
  Sparkles,
} from 'lucide-react';
import AIMCAvatar3D from '@/components/virtualDJ/AIMCAvatar3D';
import type { useAIMC } from '@/hooks/useAIMC';
import type { AvatarBackdropMode } from '@/lib/avatarStore';

type AIMCController = ReturnType<typeof useAIMC>;

interface FloatingAIMCAvatarProps {
  aiMC: AIMCController;
  isMusicPlaying: boolean;
  isSuspended?: boolean; // Pause rendering while AIMCModal preview is open to save GPU
  onOpenSettings: () => void;
  onPopOutWindow: () => void;
}

const BACKDROP_CYCLE: AvatarBackdropMode[] = ['club', 'green', 'blue', 'dark'];

const FloatingAIMCAvatar: React.FC<FloatingAIMCAvatarProps> = ({
  aiMC,
  isMusicPlaying,
  isSuspended = false,
  onOpenSettings,
  onPopOutWindow,
}) => {
  const { avatarConfig, updateAvatarConfig } = aiMC;
  const [expanded, setExpanded] = useState(false);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragStateRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  if (!avatarConfig.enabled || isSuspended) {
    return null;
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: offset.x,
      origY: offset.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current) return;
    const dx = e.clientX - dragStateRef.current.startX;
    const dy = e.clientY - dragStateRef.current.startY;
    setOffset({
      x: Math.max(-window.innerWidth + 260, Math.min(20, dragStateRef.current.origX + dx)),
      y: Math.max(-window.innerHeight + 280, Math.min(20, dragStateRef.current.origY + dy)),
    });
  };

  const handlePointerUp = () => {
    dragStateRef.current = null;
  };

  const cycleBackdrop = () => {
    const idx = BACKDROP_CYCLE.indexOf(avatarConfig.backdrop);
    const next = BACKDROP_CYCLE[(idx + 1) % BACKDROP_CYCLE.length];
    updateAvatarConfig({ backdrop: next });
  };

  return (
    <div
      className="fixed bottom-4 right-4 z-40 group select-none"
      style={{
        transform: `translate3d(${offset.x}px, ${offset.y}px, 0)`,
        width: expanded ? 320 : 228,
        height: expanded ? 380 : 268,
      }}
    >
      <div
        className={`relative w-full h-full rounded-2xl overflow-hidden shadow-2xl border transition-all ${
          aiMC.isSpeaking
            ? 'border-amber-400/80 shadow-amber-500/25'
            : 'border-purple-400/35 shadow-black/60'
        }`}
      >
        {/* Live 3D Avatar Canvas */}
        <AIMCAvatar3D
          config={avatarConfig}
          fileVersion={aiMC.avatarFileVersion}
          isSpeaking={aiMC.isSpeaking}
          isGenerating={aiMC.isGenerating}
          isMusicPlaying={isMusicPlaying}
          currentEventType={aiMC.currentEventType}
          currentLine={aiMC.currentLine}
          mcName={aiMC.config.mcName}
          getMouthTelemetry={aiMC.getMouthTelemetry}
          compact={!expanded}
          className="w-full h-full"
        />

        {/* Drag Handle & Quick Controls (fade in cleanly on hover so stream stays spotless) */}
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="absolute top-0 inset-x-0 px-2 py-1.5 flex items-center justify-between gap-1 bg-gradient-to-b from-black/75 via-black/40 to-transparent opacity-0 group-hover:opacity-100 transition-opacity cursor-grab active:cursor-grabbing z-30"
        >
          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-gray-200 pl-0.5">
            <GripHorizontal className="w-3.5 h-3.5 text-gray-300" />
            3D MC
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={cycleBackdrop}
              title={`Switch Backdrop (${avatarConfig.backdrop})`}
              className="p-1 rounded-md bg-black/55 hover:bg-emerald-500/80 text-gray-200 hover:text-white transition-colors"
            >
              <Sparkles className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={onPopOutWindow}
              title="Pop out dedicated OBS / TikTok LIVE Avatar window"
              className="p-1 rounded-md bg-black/55 hover:bg-cyan-500/80 text-gray-200 hover:text-white transition-colors"
            >
              <ExternalLink className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => setExpanded((e) => !e)}
              title={expanded ? 'Compact size' : 'Large size'}
              className="p-1 rounded-md bg-black/55 hover:bg-purple-500/80 text-gray-200 hover:text-white transition-colors"
            >
              {expanded ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              title="Upload your photo or customize Live MC Avatar"
              className="p-1 rounded-md bg-black/55 hover:bg-amber-500/80 text-gray-200 hover:text-black transition-colors"
            >
              <Settings2 className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => updateAvatarConfig({ enabled: false })}
              title="Hide floating 3D Avatar (re-enable inside AI MC Studio)"
              className="p-1 rounded-md bg-black/55 hover:bg-red-500/85 text-gray-200 hover:text-white transition-colors"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default FloatingAIMCAvatar;
