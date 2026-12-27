import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Game, type Hud, type Phase } from './game/Game';
import type { Quality } from './game/pipeline';
import HudView, { formatTime } from './ui/Hud';

const CONTROLS: [string, string][] = [
  ['W / ↑', 'Accelerate'], ['S / ↓', 'Brake, then reverse'], ['A D / ← →', 'Steer'], ['Space', 'Handbrake drift'],
  ['R', 'Reset to road'], ['C', 'Change camera'], ['L', 'Headlights'], ['H', 'Show controls'], ['Esc / P', 'Pause'],
];

function Controls({ wide }: { wide?: boolean }) {
  return (
    <div className={`grid items-center gap-x-3 gap-y-1.5 text-sm ${wide ? 'grid-cols-[auto_1fr_auto_1fr]' : 'grid-cols-[auto_1fr]'}`}>
      {CONTROLS.map(([k, v]) => (
        <div key={k} className="contents">
          <kbd className="rounded-md border border-white/25 bg-white/10 px-2 py-0.5 text-center font-mono text-xs">{k}</kbd>
          <span className="text-slate-200">{v}</span>
        </div>
      ))}
    </div>
  );
}

function Button({ children, onClick, primary }: { children: ReactNode; onClick: () => void; primary?: boolean }) {
  return (
    <button
      onClick={(e) => {
        e.currentTarget.blur();
        onClick();
      }}
      className={`cursor-pointer rounded-full px-6 py-2.5 text-sm font-bold tracking-wide transition hover:scale-[1.03] ${primary ? 'bg-amber-400 text-slate-950 hover:bg-amber-300' : 'border border-white/25 bg-white/10 text-white hover:bg-white/20'}`}
    >
      {children}
    </button>
  );
}

function QualityPicker({ value, onChange }: { value: Quality; onChange: (q: Quality) => void }) {
  return (
    <div className="inline-flex rounded-full border border-white/20 bg-black/30 p-1">
      {(['low', 'medium', 'high'] as Quality[]).map((q) => (
        <button
          key={q}
          onClick={(e) => {
            e.currentTarget.blur();
            onChange(q);
          }}
          className={`cursor-pointer rounded-full px-4 py-1 text-xs font-bold uppercase ${value === q ? 'bg-white text-slate-900' : 'text-slate-300 hover:text-white'}`}
        >
          {q}
        </button>
      ))}
    </div>
  );
}

const isTouch = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [load, setLoad] = useState({ p: 0, msg: 'Starting' });
  const [hud, setHud] = useState<Hud | null>(null);
  const [toast, setToast] = useState<{ msg: string; id: number } | null>(null);
  const [quality, setQuality] = useState<Quality>(isTouch ? 'low' : 'medium');
  const [help, setHelp] = useState(false);
  const [pauseTab, setPauseTab] = useState<'main' | 'controls' | 'quality'>('main');
  const [map, setMap] = useState<{ path: [number, number][]; cps: [number, number][] }>({ path: [], cps: [] });
  const [error, setError] = useState('');
  const [finishCard, setFinishCard] = useState(false);
  const helpTimer = useRef(0);
  const prevPhase = useRef<Phase>('loading');

  const showHelp = useCallback((ms: number) => {
    window.clearTimeout(helpTimer.current);
    setHelp(true);
    helpTimer.current = window.setTimeout(() => setHelp(false), ms);
  }, []);

  useEffect(() => {
    let toastTimer = 0;
    // a fresh canvas per instance keeps React strict mode from reusing a disposed GL context
    const host = canvasRef.current!.parentElement!;
    const canvas = document.createElement('canvas');
    canvas.className = 'absolute inset-0 block h-full w-full';
    host.prepend(canvas);
    let game: Game;
    try {
      game = new Game(canvas, {
        loading: (p, msg) => setLoad({ p, msg }),
        phase: (p) => setPhase(p),
        hud: setHud,
        toast: (msg) => {
          setToast({ msg, id: Date.now() });
          window.clearTimeout(toastTimer);
          toastTimer = window.setTimeout(() => setToast(null), 2600);
        },
      }, isTouch ? 'low' : 'medium');
    } catch (e) {
      console.error(e);
      setError('This game needs WebGL 2. Try a recent desktop browser with hardware acceleration enabled.');
      canvas.remove();
      return;
    }
    gameRef.current = game;
    game.init().then(
      () => setMap({ path: game.minimapPath, cps: game.checkpointPositions }),
      (e) => {
        console.error(e);
        setError(String(e));
      },
    );
    return () => {
      game.dispose();
      canvas.remove();
      window.clearTimeout(toastTimer);
    };
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.code !== 'KeyH') return;
      window.clearTimeout(helpTimer.current);
      setHelp((h) => !h);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  // show the controls for a few seconds at the start of a run
  useEffect(() => {
    if (prevPhase.current === 'ready' && phase === 'playing') showHelp(9000);
    prevPhase.current = phase;
  }, [phase, showHelp]);

  useEffect(() => {
    if (phase !== 'paused') setPauseTab('main');
    if (phase !== 'finished') {
      setFinishCard(false);
      return;
    }
    const t = window.setTimeout(() => setFinishCard(true), 6000);
    return () => window.clearTimeout(t);
  }, [phase]);

  const game = gameRef.current;
  const changeQuality = (q: Quality) => {
    setQuality(q);
    game?.setQuality(q);
  };
  const touch = (code: string, label: string) => (
    <button
      className="h-16 w-16 touch-none rounded-full border border-white/30 bg-slate-950/45 text-xl font-bold text-white active:bg-amber-400/70"
      onPointerDown={() => game?.setKey(code, true)}
      onPointerUp={() => game?.setKey(code, false)}
      onPointerLeave={() => game?.setKey(code, false)}
      onPointerCancel={() => game?.setKey(code, false)}
    >
      {label}
    </button>
  );

  return (
    <div className="fixed inset-0 overflow-hidden bg-slate-950 font-sans text-white">
      <div className="absolute inset-0">
        <canvas ref={canvasRef} className="hidden" />
      </div>

      {hud && (phase === 'playing' || phase === 'finished') && <HudView hud={hud} path={map.path} cps={map.cps} finished={phase === 'finished'} />}

      {phase === 'playing' && (
        <div className="absolute top-3 right-3 flex gap-2">
          <button className="cursor-pointer rounded-lg border border-white/15 bg-slate-950/60 px-3 py-1.5 text-xs font-semibold" onClick={(e) => { e.currentTarget.blur(); game?.cycleCamera(); }}>Camera</button>
          <button className="cursor-pointer rounded-lg border border-white/15 bg-slate-950/60 px-3 py-1.5 text-xs font-semibold" onClick={(e) => { e.currentTarget.blur(); game?.resetCar(); }}>Reset</button>
          <button className="cursor-pointer rounded-lg border border-white/15 bg-slate-950/60 px-3 py-1.5 text-xs font-semibold" onClick={() => game?.pause()}>❚❚ Pause</button>
        </div>
      )}

      {phase === 'playing' && help && (
        <div className="pointer-events-auto absolute top-44 left-3 rounded-xl border border-white/10 bg-slate-950/70 p-4 backdrop-blur">
          <Controls />
          <button className="mt-3 cursor-pointer text-xs text-slate-400 hover:text-white" onClick={() => setHelp(false)}>Hide (H)</button>
        </div>
      )}

      {phase === 'playing' && isTouch && (
        <div className="absolute inset-x-3 bottom-44 flex justify-between">
          <div className="flex gap-3">{touch('KeyA', '◀')}{touch('KeyD', '▶')}</div>
          <div className="flex gap-3">{touch('Space', 'HB')}{touch('KeyS', '▼')}{touch('KeyW', '▲')}</div>
        </div>
      )}

      {toast && phase === 'playing' && (
        <div key={toast.id} className="pointer-events-none absolute top-[22%] left-1/2 -translate-x-1/2 rounded-full border border-amber-200/30 bg-slate-950/65 px-6 py-2 text-sm font-semibold whitespace-nowrap">
          {toast.msg}
        </div>
      )}

      {phase === 'loading' && !error && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-b from-slate-950 via-slate-900 to-slate-800">
          <h1 className="text-4xl font-black tracking-[0.25em] sm:text-6xl">EVEREST ASCENT</h1>
          <div className="mt-8 h-1.5 w-64 overflow-hidden rounded-full bg-white/10">
            <div className="h-full bg-amber-400 transition-all" style={{ width: `${load.p * 100}%` }} />
          </div>
          <p className="mt-3 text-sm text-slate-400">{load.msg}…</p>
        </div>
      )}

      {phase === 'ready' && (
        <div className="absolute inset-0 flex items-end bg-gradient-to-r from-slate-950/80 via-slate-950/30 to-transparent sm:items-center">
          <div className="max-h-full overflow-auto p-6 sm:p-12">
            <p className="text-xs font-semibold tracking-[0.4em] text-amber-300">HIMALAYAN HILL CLIMB</p>
            <h1 className="mt-2 text-5xl leading-none font-black tracking-tight sm:text-7xl">EVEREST<br />ASCENT</h1>
            <p className="mt-4 max-w-md text-slate-200">Reach the summit viewpoint. Seven checkpoints, tight switchbacks and wet hairpins stand between you and the roof of the world.</p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <Button primary onClick={() => game?.start()}>START ENGINE</Button>
              <QualityPicker value={quality} onChange={changeQuality} />
            </div>
            <div className="mt-6 hidden max-w-md sm:block"><Controls wide /></div>
          </div>
        </div>
      )}

      {phase === 'paused' && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm">
          <div className="flex w-80 flex-col gap-3 rounded-2xl border border-white/15 bg-slate-900/90 p-6 text-center">
            <h2 className="text-2xl font-black tracking-widest">PAUSED</h2>
            {pauseTab === 'main' && (
              <>
                <Button primary onClick={() => game?.resume()}>Resume</Button>
                <Button onClick={() => game?.restart()}>Restart</Button>
                <Button onClick={() => setPauseTab('controls')}>Controls</Button>
                <Button onClick={() => setPauseTab('quality')}>Quality settings</Button>
              </>
            )}
            {pauseTab === 'controls' && <div className="text-left"><Controls /></div>}
            {pauseTab === 'quality' && (
              <>
                <QualityPicker value={quality} onChange={changeQuality} />
                <p className="text-xs leading-relaxed text-slate-400">
                  Low: no ambient occlusion, road reflections, light rays or motion blur.<br />
                  Medium: all effects, balanced.<br />
                  High: full resolution, sharper shadows and reflections.
                </p>
              </>
            )}
            {pauseTab !== 'main' && <Button onClick={() => setPauseTab('main')}>Back</Button>}
          </div>
        </div>
      )}

      {phase === 'finished' && hud && (
        <div className={`absolute inset-x-0 bottom-0 flex justify-center p-5 transition-opacity duration-1000 ${finishCard ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
          <div className="rounded-2xl border border-white/15 bg-slate-950/70 px-8 py-5 text-center backdrop-blur">
            <p className="text-xs font-semibold tracking-[0.4em] text-amber-300">SUMMIT VIEWPOINT REACHED</p>
            <h2 className="mt-1 text-3xl font-black">Mount Everest · 8,849 m</h2>
            <p className="mt-2 text-sm text-slate-300">
              Your time <b className="text-white tabular-nums">{formatTime(hud.time)}</b> · Altitude <b className="text-white">{hud.altitude.toLocaleString()} m</b> · Checkpoints <b className="text-white">{hud.checkpoint}/{hud.total}</b>
            </p>
            <div className="mt-4"><Button primary onClick={() => game?.restart()}>Drive again</Button></div>
          </div>
        </div>
      )}

      {error && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-950 p-8 text-center">{error}</div>
      )}
    </div>
  );
}
