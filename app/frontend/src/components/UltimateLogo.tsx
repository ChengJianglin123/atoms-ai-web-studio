/** Animated "Born for the Ultimate" brand logo: orbiting emblem + shimmering wordmark. */
export default function UltimateLogo({ size = 'lg' }: { size?: 'sm' | 'lg' }) {
  const big = size === 'lg';
  const s = big ? 96 : 34;
  return (
    <div className={`flex items-center ${big ? 'flex-col gap-4' : 'gap-2.5'}`} role="img" aria-label="Born for the Ultimate">
      <svg width={s} height={s} viewBox="0 0 100 100" className="ul-glow shrink-0" aria-hidden>
        <defs>
          <linearGradient id="ulg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#fde68a" /><stop offset="0.5" stopColor="#fb923c" /><stop offset="1" stopColor="#d946ef" />
          </linearGradient>
          <radialGradient id="ulc"><stop offset="0.55" stopColor="#000" /><stop offset="0.8" stopColor="#fb923c" stopOpacity="0.9" /><stop offset="1" stopColor="#fb923c" stopOpacity="0" /></radialGradient>
        </defs>
        <g className="ul-spin">
          <ellipse cx="50" cy="50" rx="46" ry="16" fill="none" stroke="url(#ulg)" strokeWidth="2.5" transform="rotate(-25 50 50)" />
          <circle cx="92" cy="40" r="3.5" fill="#fde68a" transform="rotate(-25 50 50)" />
        </g>
        <g className="ul-spin-rev">
          <ellipse cx="50" cy="50" rx="40" ry="12" fill="none" stroke="url(#ulg)" strokeWidth="1.2" strokeDasharray="4 6" transform="rotate(35 50 50)" />
        </g>
        <circle cx="50" cy="50" r="24" fill="url(#ulc)" />
        <path d="M50 30 L62 62 H38 Z" fill="none" stroke="url(#ulg)" strokeWidth="3" strokeLinejoin="round" />
        <path d="M43 52 H57" stroke="url(#ulg)" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
      <div className={big ? 'text-center' : ''}>
        <div className={`ul-shimmer bg-clip-text font-black uppercase text-transparent ${big ? 'text-3xl tracking-[0.25em] md:text-5xl' : 'text-sm tracking-[0.18em]'}`}
          style={{ fontFamily: '"Orbitron", "Segoe UI", sans-serif' }}>
          Born for the Ultimate
        </div>
        {big && <div className="mt-2 text-[11px] tracking-[0.6em] text-amber-200/70">ATOMS · AI WEB STUDIO</div>}
      </div>
    </div>
  );
}
