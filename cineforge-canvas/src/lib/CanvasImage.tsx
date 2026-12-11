import type { ImgHTMLAttributes } from 'react';

type Props = ImgHTMLAttributes<HTMLImageElement> & { fill?: boolean; unoptimized?: boolean; priority?: boolean };

export default function CanvasImage({ fill, unoptimized: _unoptimized, priority, style, ...props }: Props) {
  return <img {...props} style={fill ? { position: 'absolute', inset: 0, width: '100%', height: '100%', ...style } : style}
    fetchPriority={priority ? 'high' : props.fetchPriority} />;
}
