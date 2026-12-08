import { useEffect, useRef } from 'react';

interface Star { x: number; y: number; r: number; a: number; tw: number }
interface Particle { angle: number; radius: number; speed: number; size: number; hue: number }

/** Animated starfield with a glowing black hole and swirling accretion disk. */
export default function CosmosBackground() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    let w = 0, h = 0, raf = 0;
    let stars: Star[] = [];
    let disk: Particle[] = [];
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      stars = Array.from({ length: Math.floor((w * h) / 2600) }, () => ({
        x: Math.random() * w, y: Math.random() * h, r: Math.random() * 1.3 + 0.2,
        a: Math.random() * 0.8 + 0.2, tw: Math.random() * Math.PI * 2,
      }));
      const base = Math.min(w, h) * 0.13;
      disk = Array.from({ length: 900 }, () => {
        const radius = base * (1.15 + Math.random() * 2.6);
        return { angle: Math.random() * Math.PI * 2, radius, speed: (0.9 / Math.sqrt(radius)) * 0.09,
          size: Math.random() * 1.6 + 0.4, hue: 18 + Math.random() * 40 };
      });
    };

    const draw = (t: number) => {
      ctx.fillStyle = '#03040b';
      ctx.fillRect(0, 0, w, h);
      const neb = ctx.createRadialGradient(w * 0.15, h * 0.2, 0, w * 0.15, h * 0.2, w * 0.6);
      neb.addColorStop(0, 'rgba(99,102,241,0.18)'); neb.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = neb; ctx.fillRect(0, 0, w, h);
      const neb2 = ctx.createRadialGradient(w * 0.9, h * 0.85, 0, w * 0.9, h * 0.85, w * 0.5);
      neb2.addColorStop(0, 'rgba(236,72,153,0.12)'); neb2.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = neb2; ctx.fillRect(0, 0, w, h);

      for (const s of stars) {
        const a = s.a * (0.6 + 0.4 * Math.sin(t / 900 + s.tw));
        ctx.fillStyle = `rgba(255,255,255,${a})`;
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fill();
      }

      const cx = w * 0.78, cy = h * 0.3, core = Math.min(w, h) * 0.13;
      const halo = ctx.createRadialGradient(cx, cy, core * 0.9, cx, cy, core * 4);
      halo.addColorStop(0, 'rgba(255,170,90,0.35)'); halo.addColorStop(0.35, 'rgba(168,85,247,0.15)'); halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = halo; ctx.fillRect(0, 0, w, h);

      ctx.save(); ctx.translate(cx, cy); ctx.rotate(-0.35);
      ctx.globalCompositeOperation = 'lighter';
      for (const p of disk) {
        if (!reduce) p.angle += p.speed;
        const x = Math.cos(p.angle) * p.radius, y = Math.sin(p.angle) * p.radius * 0.28;
        const behind = Math.sin(p.angle) < 0 && Math.abs(x) < core;
        if (behind) continue;
        const fade = 1 - (p.radius - core) / (core * 3);
        ctx.fillStyle = `hsla(${p.hue},100%,${60 + fade * 20}%,${0.25 + fade * 0.6})`;
        ctx.beginPath(); ctx.arc(x, y, p.size, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();

      const ring = ctx.createRadialGradient(cx, cy, core * 0.85, cx, cy, core * 1.25);
      ring.addColorStop(0, 'rgba(255,200,140,0)'); ring.addColorStop(0.5, 'rgba(255,190,120,0.75)'); ring.addColorStop(1, 'rgba(255,120,60,0)');
      ctx.fillStyle = ring; ctx.beginPath(); ctx.arc(cx, cy, core * 1.25, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(cx, cy, core * 0.92, 0, Math.PI * 2); ctx.fill();

      if (!reduce) raf = requestAnimationFrame(draw);
    };

    resize();
    raf = requestAnimationFrame(draw);
    window.addEventListener('resize', resize);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize); };
  }, []);

  return <canvas ref={ref} aria-hidden className="pointer-events-none fixed inset-0 -z-10" />;
}
