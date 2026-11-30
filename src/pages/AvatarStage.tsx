import React, { useEffect, useRef, useState } from 'react';
import { Subtitles } from 'lucide-react';
import AIMCAvatar3D from '@/components/virtualDJ/AIMCAvatar3D';
import type { AIMCEventType } from '@/lib/playServerApi';
import type { LiveMouthTelemetry } from '@/lib/geminiLiveMC';
import {
  createAvatarSyncChannel,
  loadSavedAvatarConfig,
  saveAvatarConfig,
  type AIMCAvatarConfig,
  type AvatarBackdropMode,
  type AvatarCameraFraming,
  type AvatarSyncMessage,
} from '@/lib/avatarStore';

const BACKDROP_OPTIONS: Array<{ value: AvatarBackdropMode; label: string }> = [
  { value: 'club', label: 'Club' },
  { value: 'green', label: 'Green Key' },
  { value: 'blue', label: 'Blue Key' },
  { value: 'dark', label: 'Dark' },
];

const FRAMING_OPTIONS: Array<{ value: AvatarCameraFraming; label: string }> = [
  { value: 'closeup', label: 'Close' },
  { value: 'bust', label: 'Bust' },
  { value: 'upper', label: 'Upper' },
];

const AvatarStage: React.FC = () => {
  const [avatarConfig, setAvatarConfig] = useState<AIMCAvatarConfig>(() => loadSavedAvatarConfig());
  const [fileVersion, setFileVersion] = useState(0);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isMusicPlaying, setIsMusicPlaying] = useState(false);
  const [eventType, setEventType] = useState<AIMCEventType | null>(null);
  const [currentLine, setCurrentLine] = useState('');
  const [mcName, setMcName] = useState('MC Tino');
  const [connectedToDJ, setConnectedToDJ] = useState(false);

  const externalTelemetryRef = useRef<LiveMouthTelemetry>({
    rms: 0,
    low: 0,
    mid: 0,
    high: 0,
    active: false,
  });

  useEffect(() => {
    document.title = 'PlayMyJam 3D AI MC Avatar — OBS / TikTok Stage';
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const channel = createAvatarSyncChannel();
    if (!channel) {
      return () => {
        document.body.style.overflow = prevOverflow;
      };
    }

    channel.onmessage = (ev: MessageEvent<AvatarSyncMessage>) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      setConnectedToDJ(true);

      if (msg.type === 'config') {
        setAvatarConfig(msg.config);
        setFileVersion(msg.fileVersion || 0);
      } else if (msg.type === 'telemetry') {
        externalTelemetryRef.current = msg.telemetry;
        setIsSpeaking(msg.isSpeaking);
        setIsGenerating(msg.isGenerating);
        setEventType(msg.eventType);
        setCurrentLine(msg.currentLine);
        if (msg.mcName) setMcName(msg.mcName);
        setIsMusicPlaying(msg.isMusicPlaying);
      }
    };

    // Announce ourselves to the main VirtualDJ window so it immediately pushes config & telemetry
    channel.postMessage({ type: 'hello' });
    const helloRetry = setInterval(() => {
      channel.postMessage({ type: 'hello' });
    }, 3000);

    const handleBeforeUnload = () => {
      try {
        channel.postMessage({ type: 'bye' });
      } catch {
        // ignore
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      clearInterval(helloRetry);
      try {
        channel.postMessage({ type: 'bye' });
      } catch {
        // ignore
      }
      channel.close();
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  const updateLocalStageConfig = (patch: Partial<AIMCAvatarConfig>) => {
    setAvatarConfig((prev) => {
      const next = { ...prev, ...patch };
      saveAvatarConfig(next);
      return next;
    });
  };

  return (
    <div className="relative w-screen h-screen overflow-hidden group select-none">
      <AIMCAvatar3D
        config={avatarConfig}
        fileVersion={fileVersion}
        isSpeaking={isSpeaking}
        isGenerating={isGenerating}
        isMusicPlaying={isMusicPlaying}
        currentEventType={eventType}
        currentLine={currentLine}
        mcName={mcName}
        externalTelemetryRef={externalTelemetryRef}
        allowBackgroundRender={true}
        className="w-full h-full"
      />

      {/* Hover-Only OBS / TikTok Stage Quick Toolbar (completely invisible when mouse leaves window!) */}
      <div className="absolute top-3 inset-x-3 flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-black/85 border border-white/15 opacity-0 group-hover:opacity-100 transition-opacity z-30 text-[11px] text-white font-montserrat-light">
        <div className="flex items-center gap-1.5">
          <span
            className={`w-2 h-2 rounded-full ${
              connectedToDJ ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
            }`}
          />
          <span className="font-semibold">
            {connectedToDJ ? 'Synced with Virtual DJ' : 'Waiting for Virtual DJ...'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {BACKDROP_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => updateLocalStageConfig({ backdrop: opt.value })}
              className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold transition-colors ${
                avatarConfig.backdrop === opt.value
                  ? 'bg-emerald-500/30 border-emerald-400 text-emerald-200'
                  : 'bg-white/5 border-white/15 text-gray-300 hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}

          <span className="text-white/25">|</span>

          {FRAMING_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => updateLocalStageConfig({ framing: opt.value })}
              className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold transition-colors ${
                avatarConfig.framing === opt.value
                  ? 'bg-purple-500/30 border-purple-400 text-purple-200'
                  : 'bg-white/5 border-white/15 text-gray-300 hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}

          <button
            type="button"
            onClick={() => updateLocalStageConfig({ showSubtitles: !avatarConfig.showSubtitles })}
            title="Toggle Live Captions"
            className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold inline-flex items-center gap-1 transition-colors ${
              avatarConfig.showSubtitles
                ? 'bg-cyan-500/30 border-cyan-400 text-cyan-200'
                : 'bg-white/5 border-white/15 text-gray-400 hover:text-white'
            }`}
          >
            <Subtitles className="w-3 h-3" />
            CC
          </button>
        </div>
      </div>
    </div>
  );
};

export default AvatarStage;
