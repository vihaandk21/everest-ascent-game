import { useMemo } from 'react';
import type { Hud } from '../game/Game';

export const formatTime = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

function Speedometer({ hud }: { hud: Hud }) {
  const max = 200, start = 135, sweep = 270, r = 70;
  const pt = (deg: number, rad: number) => [90 + Math.cos((deg * Math.PI) / 180) * rad, 90 + Math.sin((deg * Math.PI) / 180) * rad];
  const arc = (from: number, to: number, rad: number) => {
    const [x0, y0] = pt(from, rad), [x1, y1] = pt(to, rad);
    return `M ${x0} ${y0} A ${rad} ${rad} 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
  };
  const v = Math.min(1, hud.speed / max);
  return (
    <svg viewBox="0 0 180 180" className="h-[min(12rem,30vh)] w-[min(12rem,30vh)] drop-shadow-lg">
      <circle cx="90" cy="90" r="86" fill="rgba(6,10,18,0.58)" stroke="rgba(255,255,255,0.14)" />
      <path d={arc(start, start + sweep, r)} stroke="rgba(255,255,255,0.12)" strokeWidth="7" fill="none" />
      {v > 0.003 && <path d={arc(start, start + sweep * v, r)} stroke="#ffb454" strokeWidth="7" fill="none" />}
      <path d={arc(start, start + sweep, 59)} stroke="rgba(255,255,255,0.08)" strokeWidth="3" fill="none" />
      <path d={arc(start, start + sweep * Math.max(0.02, hud.rpm), 59)} stroke={hud.rpm > 0.85 ? '#ff4d3d' : '#7dd3fc'} strokeWidth="3" fill="none" />
      {Array.from({ length: 11 }, (_, i) => {
        const a = start + (sweep * i) / 10;
        const [x0, y0] = pt(a, 78), [x1, y1] = pt(a, 83);
        return <line key={i} x1={x0} y1={y0} x2={x1} y2={y1} stroke="rgba(255,255,255,0.5)" />;
      })}
      <text x="90" y="92" textAnchor="middle" fontSize="42" fontWeight="800" fill="#fff" className="tabular-nums">{hud.speed}</text>
      <text x="90" y="110" textAnchor="middle" fontSize="11" fill="#cbd5e1" letterSpacing="2">KM/H</text>
      <rect x="73" y="124" width="34" height="34" rx="8" fill="rgba(255,255,255,0.1)" />
      <text x="90" y="149" textAnchor="middle" fontSize="23" fontWeight="800" fill={hud.gear === 'R' ? '#ff6b5a' : '#ffb454'}>{hud.gear}</text>
    </svg>
  );
}

function MiniMap({ path, cps, hud }: { path: [number, number][]; cps: [number, number][]; hud: Hud }) {
  const { d, box } = useMemo(() => {
    const xs = path.map((p) => p[0]), zs = path.map((p) => p[1]);
    const minX = Math.min(...xs) - 40, minZ = Math.min(...zs) - 90;
    return {
      d: path.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join(''),
      box: `${minX} ${minZ} ${Math.max(...xs) + 40 - minX} ${Math.max(...zs) + 40 - minZ}`,
    };
  }, [path]);
  const [x, z, h] = hud.car;
  const end = path[path.length - 1];
  return (
    <svg viewBox={box} className="h-[min(14rem,32vh)] w-[min(9rem,21vh)] rounded-xl border border-white/10 bg-slate-950/50">
      <path d={d} fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth="11" strokeLinejoin="round" />
      {cps.map(([cx, cz], i) => (
        <circle key={i} cx={cx} cy={cz} r="14" fill={i < hud.checkpoint ? '#34d399' : '#fbbf24'} />
      ))}
      <text x={end[0]} y={end[1] - 34} fontSize="56" textAnchor="middle" fill="#fff">▲</text>
      <g transform={`translate(${x} ${z}) rotate(${180 - (h * 180) / Math.PI})`}>
        <path d="M0 -34 L22 22 L0 10 L-22 22 Z" fill="#ff4d3d" stroke="#fff" strokeWidth="5" />
      </g>
    </svg>
  );
}

const panel = 'rounded-xl border border-white/10 bg-slate-950/50 px-4 py-2 backdrop-blur-sm';
const label = 'text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-300';

export default function HudView({ hud, path, cps, finished }: { hud: Hud; path: [number, number][]; cps: [number, number][]; finished: boolean }) {
  const ev = hud.everest;
  return (
    <div className="pointer-events-none absolute inset-0 select-none text-white">
      {ev && (
        <div className="absolute -translate-x-1/2 text-center" style={{ left: `${ev.x * 100}%`, top: `max(${ev.x < 0.4 || ev.x > 0.68 ? '9.5rem' : '4rem'}, calc(${ev.y * 100}% - 3.6rem))` }}>
          <div className="rounded-full border border-amber-200/40 bg-slate-950/55 px-3 py-1 text-xs font-semibold whitespace-nowrap text-amber-100">
            ⛰ Mount Everest · 8,849 m
          </div>
          <div className="mx-auto h-4 w-px bg-amber-100/60" />
        </div>
      )}
      {finished ? null : (
        <>
          <div className="absolute top-3 left-3 space-y-2">
            <div className={panel}>
              <div className={label}>Objective</div>
              <div className="text-sm font-semibold">Reach the summit viewpoint.</div>
            </div>
            <div className={`${panel} flex gap-5`}>
              <div>
                <div className={label}>Altitude</div>
                <div className="text-xl font-bold tabular-nums">{hud.altitude.toLocaleString()} <span className="text-xs font-medium">m</span></div>
              </div>
              <div>
                <div className={label}>Checkpoint</div>
                <div className="text-xl font-bold tabular-nums">{hud.checkpoint}<span className="text-sm text-slate-300"> / {hud.total}</span></div>
              </div>
              <div>
                <div className={label}>Time</div>
                <div className="text-xl font-bold tabular-nums">{formatTime(hud.time)}</div>
              </div>
            </div>
          </div>
          <div className="absolute top-3 left-1/2 hidden w-72 -translate-x-1/2 lg:block xl:w-96">
            <div className={panel}>
              <div className="flex justify-between">
                <span className={label}>Summit route</span>
                <span className="text-xs font-semibold tabular-nums">{hud.remaining.toLocaleString()} m to go</span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-white/15">
                <div className="h-full rounded-full bg-gradient-to-r from-sky-400 to-amber-300" style={{ width: `${hud.progress * 100}%` }} />
              </div>
            </div>
          </div>
          <div className="absolute top-16 right-3 flex flex-col items-end gap-2">
            <MiniMap path={path} cps={cps} hud={hud} />
            <div className={`${panel} text-xs lg:hidden`}>{hud.remaining.toLocaleString()} m to summit</div>
            <div className={`${panel} text-xs ${ev ? 'text-amber-200' : 'text-slate-400'}`}>
              {ev ? '● Everest visible' : '○ Everest hidden'}
            </div>
          </div>
          <div className="absolute right-3 bottom-3 flex flex-col items-end">
            <Speedometer hud={hud} />
          </div>
          <div className="absolute bottom-3 left-3 flex gap-2 text-xs">
            <div className={panel}>📷 {hud.camera}</div>
            <div className={panel}>💡 {hud.lights ? 'On' : 'Off'}</div>
            {hud.surface !== 'asphalt' && <div className={`${panel} text-sky-200 uppercase`}>{hud.surface}</div>}
            {hud.drifting && <div className={`${panel} font-bold text-amber-300`}>DRIFT</div>}
          </div>
        </>
      )}
    </div>
  );
}
