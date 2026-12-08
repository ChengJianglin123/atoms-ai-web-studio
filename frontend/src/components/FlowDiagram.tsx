import type { CSSProperties } from 'react';
import type { Design, DesignElement, DesignTheme } from '@/lib/studio';

const DEFAULT_THEME: DesignTheme = { background: '#f1f5f9', surface: '#ffffff', primary: '#4f46e5', text: '#1e293b', header: '#ffffff' };
const bgStyle = (v: string): CSSProperties => (v.includes('gradient') ? { backgroundImage: v } : { backgroundColor: v });

export type Device = 'desktop' | 'mobile';
export const SIZE_PRESETS: Record<Device, { label: string; w: number; h: number }[]> = {
  desktop: [
    { label: '1920 × 1080 (全高清)', w: 1920, h: 1080 },
    { label: '1440 × 900 (笔记本)', w: 1440, h: 900 },
    { label: '1366 × 768 (常见笔记本)', w: 1366, h: 768 },
    { label: '1280 × 800 (小屏)', w: 1280, h: 800 },
  ],
  mobile: [
    { label: 'iPhone 15 (393 × 852)', w: 393, h: 852 },
    { label: 'iPhone SE (375 × 667)', w: 375, h: 667 },
    { label: 'iPhone Pro Max (430 × 932)', w: 430, h: 932 },
    { label: 'Android (360 × 800)', w: 360, h: 800 },
  ],
};
export const SIZE_LIMITS: Record<Device, [number, number]> = { desktop: [1024, 2560], mobile: [320, 600] };
const SCALE: Record<Device, number> = { desktop: 0.42, mobile: 0.7 };
const NOTE_W = 230, GAP_X = 140, GAP_Y = 60;
const EL_H: Record<string, number> = { input: 44, button: 44, link: 26, text: 30, list: 92, card: 78, modal: 100 };
const elH = (e: DesignElement) => EL_H[e.type] ?? 40;
const mockH = (els: DesignElement[], device: Device) => (device === 'desktop' ? 122 : 110) + els.reduce((s, e) => s + elH(e) + 8, 0);
const noteH = (els: DesignElement[], data = 0) => 40 + els.length * 64 + (data ? 24 + data * 26 : 0);

function Badge({ n }: { n: number }) {
  return <span className="absolute -left-2 -top-2 z-10 flex h-5 w-5 items-center justify-center rounded-full bg-amber-400 text-[10px] font-bold text-black shadow">{n}</span>;
}

/** Renders one design element as a wireframe widget. */
function Widget({ e, n, t }: { e: DesignElement; n: number; t: DesignTheme }) {
  const h = elH(e);
  const surf = { backgroundColor: t.surface, color: t.text };
  const base = 'relative w-full';
  switch (e.type) {
    case 'input':
      return <div className={base} style={{ height: h }}><Badge n={n} />
        <div className="mb-1 text-[10px] opacity-70" style={{ color: t.text }}>{e.label}</div>
        <div className="h-7 rounded-md border border-slate-300/70 px-2 text-[11px] leading-7 opacity-80" style={surf}>请输入…</div></div>;
    case 'button':
      return <div className={`${base} flex items-center`} style={{ height: h }}><Badge n={n} />
        <div className="w-full rounded-md py-2 text-center text-xs font-medium text-white shadow" style={{ backgroundColor: t.primary }}>{e.label}</div></div>;
    case 'link':
      return <div className={`${base} text-right`} style={{ height: h }}><Badge n={n} />
        <span className="text-[11px] underline" style={{ color: t.primary }}>{e.label}</span></div>;
    case 'text':
      return <div className={base} style={{ height: h }}><Badge n={n} />
        <div className="text-[11px]" style={{ color: t.text }}>{e.label}</div>
        <div className="mt-1 h-1.5 w-2/3 rounded bg-slate-200" /></div>;
    case 'list':
      return <div className={`${base} rounded-md border border-slate-200/70 p-1.5`} style={{ height: h, ...surf }}><Badge n={n} />
        <div className="mb-1 text-[10px] opacity-70">{e.label}</div>
        {[0, 1, 2].map((i) => <div key={i} className="mb-1 flex items-center gap-1.5"><span className="h-3 w-3 rounded border border-slate-300" /><span className="h-2 flex-1 rounded bg-slate-200" /><span className="h-2 w-6 rounded bg-slate-100" /></div>)}</div>;
    case 'card':
      return <div className={`${base} flex gap-2 rounded-md border border-slate-200/70 p-2 shadow-sm`} style={{ height: h, ...surf }}><Badge n={n} />
        <div className="h-full w-14 rounded opacity-30" style={{ backgroundColor: t.primary }} />
        <div className="flex-1"><div className="text-[11px] font-medium">{e.label}</div><div className="mt-1.5 h-1.5 rounded bg-slate-200" /><div className="mt-1 h-1.5 w-2/3 rounded bg-slate-200" /></div></div>;
    case 'modal':
      return <div className={`${base} rounded-md bg-slate-900/30 p-2`} style={{ height: h }}><Badge n={n} />
        <div className="mx-auto h-full w-4/5 rounded-md border border-slate-300/70 p-2 shadow" style={surf}>
          <div className="text-[11px] font-medium">{e.label}</div>
          <div className="mt-1.5 h-5 rounded border border-slate-200" />
          <div className="mt-1.5 flex justify-end gap-1"><span className="h-4 w-10 rounded bg-slate-200" /><span className="h-4 w-10 rounded" style={{ backgroundColor: t.primary }} /></div>
        </div></div>;
    default:
      return <div className={`${base} rounded-md border border-dashed border-slate-300/70 px-2 text-[11px] leading-8`} style={{ height: h, color: t.text }}><Badge n={n} />{e.label}</div>;
  }
}

/** High-fidelity page mockup rendered at its real viewport size, then scaled down. */
function Mock({ html, vp, scale }: { html: string; vp: { w: number; h: number }; scale: number }) {
  return (
    <div className="relative flex-1 overflow-hidden bg-white">
      <iframe title="设计稿" srcDoc={html} sandbox="" className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
        style={{ width: vp.w, height: vp.h, transform: `scale(${scale})` }} />
    </div>
  );
}

export default function FlowDiagram({ design, device = 'desktop', viewport }: { design: Design; device?: Device; viewport?: { w: number; h: number } }) {
  const desk = device === 'desktop';
  const theme = { ...DEFAULT_THEME, ...(design.theme || {}) };
  const vp = viewport ?? SIZE_PRESETS[device][desk ? 1 : 0];
  const MOCK_W = Math.round(vp.w * SCALE[device]), NODE_W = MOCK_W + NOTE_W + 12;
  const minH = Math.round(vp.h * SCALE[device]);
  const level: Record<string, number> = {};
  const first = design.pages[0]?.id;
  if (first) {
    level[first] = 0;
    const q = [first];
    while (q.length) {
      const cur = q.shift()!;
      design.transitions.filter((t) => t.from === cur && level[t.to] === undefined).forEach((t) => { level[t.to] = level[cur] + 1; q.push(t.to); });
    }
  }
  const maxL = Math.max(0, ...Object.values(level));
  design.pages.forEach((p) => { if (level[p.id] === undefined) level[p.id] = maxL + 1; });

  const colY: Record<number, number> = {};
  const pos: Record<string, { x: number; y: number; h: number; mh: number }> = {};
  design.pages.forEach((p) => {
    const l = level[p.id], mh = p.html ? minH + (desk ? 52 : 0) : Math.max(minH, mockH(p.elements, device)), h = Math.max(mh, noteH(p.elements, p.data?.length)) + 30, y = colY[l] ?? 0;
    pos[p.id] = { x: 50 + l * (NODE_W + GAP_X), y: 50 + y, h, mh };
    colY[l] = y + h + GAP_Y;
  });
  const width = Math.max(...Object.values(pos).map((p) => p.x + NODE_W)) + 80;
  const height = Math.max(...Object.values(pos).map((p) => p.y + p.h)) + 120;
  const idx: Record<string, number> = {};
  design.pages.forEach((p, i) => { idx[p.id] = i + 1; });

  return (
    <div className="relative" style={{ width, height }}>
      {design.pages.map((p) => {
        const ps = pos[p.id];
        return (
          <div key={p.id} className="absolute flex gap-3" style={{ left: ps.x, top: ps.y, width: NODE_W }}>
            <div style={{ width: MOCK_W }}>
              <div className="mb-1.5 text-sm font-semibold text-white">{idx[p.id]}. {p.name}</div>
              {desk ? (
                <div className="flex flex-col overflow-hidden rounded-md border border-slate-400/60 shadow-2xl" style={{ height: ps.mh, ...bgStyle(p.background || theme.background) }}>
                  <div className="flex items-center bg-[#f3f3f3] pl-3 text-[11px] text-slate-600">
                    <span className="mr-2 h-3 w-3 rounded-sm bg-gradient-to-br from-sky-400 to-blue-600" />
                    <span className="flex-1 truncate">{p.name} - {design.title}</span>
                    <span className="px-3 py-1.5">—</span><span className="px-3 py-1.5">☐</span><span className="px-3 py-1.5 hover:bg-red-500 hover:text-white">✕</span>
                  </div>
                  <div className="flex items-center gap-2 border-b border-slate-200 bg-white px-3 py-1.5 text-[10px] text-slate-400">
                    <span>←</span><span>→</span><span>⟳</span>
                    <span className="flex-1 truncate rounded-full bg-slate-100 px-3 py-0.5">https://app.example.com/{p.id}</span><span className="text-slate-400">{vp.w}×{vp.h}</span>
                  </div>
                  {p.html ? <Mock html={p.html} vp={vp} scale={SCALE[device]} /> : <>
                  <div className="flex items-center justify-between border-b border-black/5 px-4 py-1.5 text-[11px] shadow-sm" style={{ ...bgStyle(theme.header), color: theme.text }}>
                    <span className="flex items-center gap-1.5 font-semibold"><span className="h-3 w-3 rounded" style={{ backgroundColor: theme.primary }} />{design.title}</span>
                    <span className="flex gap-3 opacity-60"><span className="font-medium opacity-100" style={{ color: theme.primary }}>{p.name}</span><span className="h-2 w-10 self-center rounded bg-slate-200" /><span className="h-2 w-10 self-center rounded bg-slate-200" /></span>
                  </div>
                  <div className="mx-auto w-full flex-1" style={{ maxWidth: Math.min(MOCK_W - 40, 520) }}>
                <div className="space-y-2 p-3">
                  {p.elements.map((e, j) => <Widget key={j} e={e} n={j + 1} t={theme} />)}
                </div>
                  </div>
                  <div className="border-t border-black/5 px-4 py-1.5 text-center text-[9px] opacity-60" style={{ ...bgStyle(theme.header), color: theme.text }}>© {design.title}</div></>}
                </div>
              ) : (
                <div className="flex flex-col overflow-hidden rounded-[28px] border-[6px] border-slate-800 shadow-2xl" style={{ height: ps.mh, ...bgStyle(p.background || theme.background) }}>
                  {p.html ? <Mock html={p.html} vp={vp} scale={SCALE[device]} /> : <>
                  <div className="relative flex items-center justify-between px-4 pb-1 pt-1.5 text-[9px] font-semibold" style={{ ...bgStyle(theme.header), color: theme.text }}>
                    <span>9:41</span><span className="absolute left-1/2 top-1 h-3.5 w-16 -translate-x-1/2 rounded-full bg-slate-800" /><span>▂▄▆ ▮</span>
                  </div>
                  <div className="border-b border-black/5 px-3 py-1.5 text-center text-[11px] font-semibold" style={{ ...bgStyle(theme.header), color: theme.text }}>{p.name}<span className="ml-1 font-normal text-slate-400">{vp.w}×{vp.h}</span></div>
                  <div className="flex-1 space-y-2 p-3">
                    {p.elements.map((e, j) => <Widget key={j} e={e} n={j + 1} t={theme} />)}
                  </div>
                  <div className="flex justify-around border-t border-black/5 py-1.5" style={bgStyle(theme.header)}>
                    {[0, 1, 2, 3].map((i) => <span key={i} className="h-3 w-3 rounded" style={{ backgroundColor: i === 0 ? theme.primary : theme.text, opacity: i === 0 ? 1 : 0.25 }} />)}
                  </div></>}
                </div>
              )}
            </div>
            <div className="pt-6" style={{ width: NOTE_W }}>
              <div className="rounded-lg border border-white/10 bg-[#0b0d1a]/85 p-2.5 backdrop-blur">
                <div className="mb-1.5 line-clamp-2 text-[11px] text-slate-400">{p.description}</div>
                {!!p.data?.length && <div className="mb-1.5 rounded bg-sky-500/10 p-1.5 text-[10px] leading-snug text-sky-200"><div className="font-semibold">数据</div>{p.data.map((x) => <div key={x} className="line-clamp-2">· {x}</div>)}</div>}
                <ul className="space-y-1.5">
                  {p.elements.map((e, j) => (
                    <li key={j} className="text-[11px] leading-snug">
                      <div className="flex items-center gap-1 font-medium text-slate-100"><span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-amber-400 text-[9px] font-bold text-black">{j + 1}</span><span className="truncate">{e.label}</span></div>
                      <div className="line-clamp-2 pl-5 text-slate-400" title={e.action}>{e.action}</div>
                      {e.states.length > 0 && <div className="flex flex-wrap gap-1 pl-5 pt-0.5">{e.states.slice(0, 4).map((s) => <span key={s} className="rounded bg-emerald-500/15 px-1 text-[9px] text-emerald-300">{s}</span>)}</div>}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        );
      })}
      <svg className="pointer-events-none absolute inset-0 z-20 overflow-visible" width={width} height={height}>
        <defs><marker id="arr" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#fbbf24" /></marker></defs>
        {design.transitions.map((t, i) => {
          const a = pos[t.from], b = pos[t.to];
          const self = t.from === t.to;
          const back = !self && b.x <= a.x;
          let d: string, mx: number, my: number;
          if (self) {
            const x = a.x + MOCK_W / 2, y = a.y + 36 + a.mh;
            d = `M${x - 30},${y} C${x - 60},${y + 60} ${x + 60},${y + 60} ${x + 30},${y + 4}`; mx = x; my = y + 46;
          } else if (back) {
            const x1 = a.x + MOCK_W / 2, y1 = a.y + 36 + a.mh, x2 = b.x + MOCK_W / 2 + 30, y2 = b.y + 36 + b.mh, low = Math.max(y1, y2) + 46;
            d = `M${x1},${y1} C${x1},${low} ${x2},${low} ${x2},${y2 + 4}`; mx = (x1 + x2) / 2; my = low - 18;
          } else {
            const x1 = a.x + NODE_W, y1 = a.y + 30 + Math.min(a.mh - 20, 60 + (i % 3) * 26), x2 = b.x, y2 = b.y + 30 + 60;
            const mid = (x1 + x2) / 2;
            d = `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2 - 4},${y2}`; mx = mid; my = (y1 + y2) / 2 - 10;
          }
          return (
            <g key={i}>
              <path d={d} stroke="#0b0d1a" strokeWidth="5" fill="none" strokeOpacity="0.75" />
              <path d={d} stroke="#fbbf24" strokeWidth="1.8" fill="none" markerEnd="url(#arr)" strokeDasharray={back || self ? '6 5' : undefined} />
              <foreignObject x={mx - 70} y={my - 14} width="140" height="44">
                <div className="mx-auto w-fit max-w-[140px] rounded-md border border-amber-300/60 bg-[#140f04] px-2 py-0.5 text-center text-[11px] leading-tight text-amber-100 shadow-lg">{t.trigger}</div>
              </foreignObject>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
