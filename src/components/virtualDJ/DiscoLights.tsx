import React from 'react';
import { Star, Music } from 'lucide-react';

interface DiscoLightsProps {
  isPlaying: boolean;
  deckId: 'A' | 'B';
  children: React.ReactNode;
  className?: string;
  enabled?: boolean;
}

const DiscoLights: React.FC<DiscoLightsProps> = React.memo(({
  isPlaying,
  deckId,
  children,
  className = '',
  enabled = true
}) => {
  // Don't render if disabled or not playing
  if (!enabled || !isPlaying) {
    return <div className={className}>{children}</div>;
  }

  // Disco colors for each deck
  const deckAColors = ['#FF0080', '#8000FF', '#FF8000', '#0080FF'];
  const deckBColors = ['#00FF80', '#0080FF', '#FF4000', '#00C0FF'];

  const colors = deckId === 'A' ? deckAColors : deckBColors;

  // Create 4 floating icons (2 stars, 2 music notes) - pure GPU transform/opacity (no per-frame filter blur)
  const icons = [
    { Icon: Star, position: 'top-4 left-4', delay: '0s', color: colors[0] },
    { Icon: Music, position: 'top-4 right-4', delay: '0.5s', color: colors[1] },
    { Icon: Star, position: 'bottom-4 left-4', delay: '1s', color: colors[2] },
    { Icon: Music, position: 'bottom-4 right-4', delay: '1.5s', color: colors[3] }
  ];

  return (
    <div className={`relative ${className}`}>
      {icons.map((icon, index) => (
        <div
          key={index}
          className={`absolute ${icon.position} pointer-events-none z-20 w-8 h-8 rounded-full flex items-center justify-center`}
          style={{
            backgroundColor: `${icon.color}20`,
            border: `1px solid ${icon.color}`,
            animation: 'discoFloat 2s ease-in-out infinite',
            animationDelay: icon.delay,
          }}
        >
          <icon.Icon
            size={20}
            style={{
              color: icon.color,
              animation: 'discoSpin 3s linear infinite',
              animationDelay: icon.delay,
            }}
          />
        </div>
      ))}

      {/* Content */}
      <div className="relative z-10 h-full">
        {children}
      </div>
    </div>
  );
});

DiscoLights.displayName = 'DiscoLights';

export default DiscoLights;
