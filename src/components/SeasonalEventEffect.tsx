import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  getActiveSeasonalEvent,
  getMsUntilNextIstMidnight,
} from '../lib/seasonalEvents.ts';
import type { ActiveSeasonalEvent, SeasonalEffectStyle } from '../lib/seasonalEvents.ts';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rotation: number;
  vRot: number;
  color: string;
  alpha: number;
  shape: 'ribbon' | 'circle' | 'star' | 'diamond';
  swayPhase: number;
  swayAmp: number;
}

interface BurstSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
}

const DISMISS_PREFIX = 'rackstock_seasonal_dismissed_';

function isOccurrenceDismissed(occurrenceKey: string): boolean {
  try {
    return window.sessionStorage.getItem(`${DISMISS_PREFIX}${occurrenceKey}`) === '1';
  } catch {
    return false;
  }
}

function setOccurrenceDismissed(occurrenceKey: string): void {
  try {
    window.sessionStorage.setItem(`${DISMISS_PREFIX}${occurrenceKey}`, '1');
  } catch {
    // Ignore restricted sessionStorage
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function createParticle(
  width: number,
  height: number,
  colors: string[],
  style: SeasonalEffectStyle,
  randomY: boolean
): Particle {
  const color = colors[Math.floor(Math.random() * colors.length)] ?? '#f59e0b';
  const isSnow = style === 'snow';
  const isNewYear = style === 'new_year';
  const shapePool: Particle['shape'][] = isSnow
    ? ['circle', 'star']
    : isNewYear
      ? ['ribbon', 'star', 'diamond', 'circle']
      : ['ribbon', 'diamond', 'circle'];
  const shape = shapePool[Math.floor(Math.random() * shapePool.length)] ?? 'ribbon';

  return {
    x: Math.random() * Math.max(width, 320),
    y: randomY ? Math.random() * Math.max(height, 480) : -12 - Math.random() * 80,
    vx: (Math.random() - 0.5) * (isSnow ? 0.3 : 0.6),
    vy: isSnow ? 0.45 + Math.random() * 0.7 : 0.7 + Math.random() * 1.15,
    size: isSnow ? 2.2 + Math.random() * 2.8 : 3.5 + Math.random() * 4.5,
    rotation: Math.random() * Math.PI * 2,
    vRot: (Math.random() - 0.5) * 0.055,
    color,
    alpha: isSnow ? 0.45 + Math.random() * 0.35 : 0.38 + Math.random() * 0.34,
    shape,
    swayPhase: Math.random() * Math.PI * 2,
    swayAmp: isSnow ? 0.4 + Math.random() * 0.6 : 0.3 + Math.random() * 0.8,
  };
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  radius: number
): void {
  const inner = radius * 0.34;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? radius : inner;
    const angle = (i * Math.PI) / 4;
    const px = Math.cos(angle) * r;
    const py = Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

export function SeasonalEventEffect() {
  const [event, setEvent] = useState<ActiveSeasonalEvent | null>(() => {
    if (typeof window === 'undefined') return null;
    const active = getActiveSeasonalEvent();
    return active && !isOccurrenceDismissed(active.occurrenceKey) ? active : null;
  });
  const [showPill, setShowPill] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Re-evaluate automatically at IST midnight and when returning to the tab
  useEffect(() => {
    let timerId: number | undefined;

    const refresh = () => {
      const active = getActiveSeasonalEvent();
      if (active && !isOccurrenceDismissed(active.occurrenceKey)) {
        setEvent((prev) => {
          if (prev?.occurrenceKey !== active.occurrenceKey) {
            setShowPill(true);
          }
          return active;
        });
      } else {
        setEvent(null);
      }

      if (timerId !== undefined) window.clearTimeout(timerId);
      timerId = window.setTimeout(refresh, getMsUntilNextIstMidnight());
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refresh();
      }
    };

    timerId = window.setTimeout(refresh, getMsUntilNextIstMidnight());
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      if (timerId !== undefined) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  // Auto-hide the floating greeting pill after 10s so workspace stays uncluttered
  useEffect(() => {
    if (!event || !showPill) return;
    const hideTimer = window.setTimeout(() => setShowPill(false), 10_000);
    return () => window.clearTimeout(hideTimer);
  }, [event, showPill]);

  // Hardware-friendly sparse canvas particle loop
  useEffect(() => {
    if (!event || prefersReducedMotion()) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener('resize', resize);

    const count = width < 640 ? 26 : 42;
    const particles: Particle[] = Array.from({ length: count }, () =>
      createParticle(width, height, event.colors, event.style, true)
    );
    const sparks: BurstSpark[] = [];
    let nextBurstAt = event.style === 'new_year' ? performance.now() + 900 : Infinity;

    const spawnNewYearBurst = (now: number) => {
      // Keep firework bursts subtle near the top edges so center tables stay crisp
      const side = Math.random() < 0.5 ? 0.14 + Math.random() * 0.16 : 0.7 + Math.random() * 0.16;
      const cx = width * side;
      const cy = height * (0.1 + Math.random() * 0.14);
      const sparkCount = width < 640 ? 12 : 18;
      const color = event.colors[Math.floor(Math.random() * event.colors.length)] ?? '#fbbf24';

      for (let i = 0; i < sparkCount; i++) {
        const angle = (Math.PI * 2 * i) / sparkCount + (Math.random() - 0.5) * 0.2;
        const speed = 0.7 + Math.random() * 1.45;
        sparks.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          size: 1.6 + Math.random() * 1.8,
          color,
          life: 0,
          maxLife: 46 + Math.floor(Math.random() * 24),
        });
      }

      nextBurstAt = now + 2600 + Math.random() * 2400;
    };

    let tick = 0;
    const draw = (now: number) => {
      if (document.hidden) {
        rafId = window.requestAnimationFrame(draw);
        return;
      }

      tick += 1;
      ctx.clearRect(0, 0, width, height);

      if (event.style === 'new_year' && now >= nextBurstAt) {
        spawnNewYearBurst(now);
      }

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i]!;
        p.x += p.vx + Math.sin(tick * 0.025 + p.swayPhase) * p.swayAmp;
        p.y += p.vy;
        p.rotation += p.vRot;

        if (p.y > height + 18 || p.x < -24 || p.x > width + 24) {
          particles[i] = createParticle(width, height, event.colors, event.style, false);
        }

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.globalAlpha = p.alpha;
        ctx.fillStyle = p.color;

        if (p.shape === 'ribbon') {
          ctx.fillRect(-p.size * 0.9, -p.size * 0.32, p.size * 1.8, p.size * 0.64);
        } else if (p.shape === 'diamond') {
          ctx.beginPath();
          ctx.moveTo(0, -p.size * 0.7);
          ctx.lineTo(p.size * 0.5, 0);
          ctx.lineTo(0, p.size * 0.7);
          ctx.lineTo(-p.size * 0.5, 0);
          ctx.closePath();
          ctx.fill();
        } else if (p.shape === 'star') {
          drawFourPointStar(ctx, p.size * 0.9);
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.45, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.restore();
      }

      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i]!;
        s.life += 1;
        if (s.life >= s.maxLife) {
          sparks.splice(i, 1);
          continue;
        }
        s.x += s.vx;
        s.y += s.vy;
        s.vy += 0.022;
        s.vx *= 0.98;
        const progress = s.life / s.maxLife;
        ctx.save();
        ctx.globalAlpha = (1 - progress) * 0.68;
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.size * (1 - progress * 0.35), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [event]);

  if (!event) return null;

  const handleDismiss = () => {
    setOccurrenceDismissed(event.occurrenceKey);
    setEvent(null);
  };

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="fixed inset-0 z-[60] pointer-events-none print:hidden"
      />
      {showPill && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-14 lg:top-16 left-1/2 -translate-x-1/2 z-[61] pointer-events-auto print:hidden max-w-[calc(100vw-24px)]"
        >
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/90 dark:bg-slate-900/90 border border-slate-200/90 dark:border-slate-700/80 shadow-sm backdrop-blur-md text-xs font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap">
            <span aria-hidden="true">{event.emoji}</span>
            <span>{event.title}</span>
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Hide event effect"
              title="Hide effect"
              className="ml-0.5 p-0.5 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
