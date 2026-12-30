import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useSeasonal } from '../../contexts/SeasonalContext';
import { useTheme } from '../../contexts/ThemeContext';
import { isClinicalStaffRoute, type SeasonId } from '../../utils/seasonalThemes';

interface Particle {
  x: number;
  y: number;
  size: number;
  vx: number;
  vy: number;
  angle: number;
  spin: number;
  swayAmp: number;
  swayFreq: number;
  swayPhase: number;
  opacity: number;
  variant: number;
  color: string;
}

interface FireworkSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
) {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function pickPalette(season: SeasonId, isDark: boolean): string[] {
  switch (season) {
    case 'christmas':
      return isDark
        ? ['#f8fafc', '#e0f2fe', '#bae6fd', '#93c5fd']
        : ['#3b82f6', '#60a5fa', '#38bdf8', '#0284c7'];
    case 'new_year':
      return isDark
        ? ['#fde68a', '#fbbf24', '#38bdf8', '#f472b6', '#e2e8f0']
        : ['#d97706', '#f59e0b', '#0284c7', '#e11d48', '#7c3aed'];
    case 'tet':
      // Hoa đào hồng phớt + hoa mai vàng rực rỡ
      return isDark
        ? ['#f9a8d4', '#f472b6', '#fde047', '#facc15', '#fbcfe8']
        : ['#f472b6', '#ec4899', '#eab308', '#f59e0b', '#fb7185'];
    case 'doctors_day':
      return isDark
        ? ['#34d399', '#5eead4', '#38bdf8', '#a7f3d0']
        : ['#059669', '#0d9488', '#0284c7', '#10b981'];
    case 'womens_day':
      return isDark
        ? ['#f9a8d4', '#f472b6', '#fda4af', '#fbcfe8']
        : ['#ec4899', '#f43f5e', '#f472b6', '#fb7185'];
    case 'mid_autumn':
      return isDark
        ? ['#fb923c', '#f59e0b', '#fde047', '#fca5a5']
        : ['#ea580c', '#d97706', '#f59e0b', '#dc2626'];
    case 'national_day':
      return isDark
        ? ['#facc15', '#fde047', '#f87171', '#fbbf24']
        : ['#eab308', '#d97706', '#dc2626', '#f59e0b'];
    case 'autumn':
      return isDark
        ? ['#fb923c', '#f59e0b', '#f87171', '#fcd34d']
        : ['#ea580c', '#d97706', '#dc2626', '#b45309'];
  }
}

function isRisingSeason(season: SeasonId): boolean {
  return season === 'mid_autumn' || season === 'doctors_day';
}

function createParticle(
  season: SeasonId,
  width: number,
  height: number,
  palette: string[],
  isDark: boolean,
  speedScale: number,
  randomY: boolean,
): Particle {
  const rising = isRisingSeason(season);
  const color = palette[Math.floor(Math.random() * palette.length)];
  const depth = Math.random(); // 0 = far/small, 1 = near/crisp
  const baseOpacity = isDark ? randomBetween(0.28, 0.62) : randomBetween(0.26, 0.56);

  let size = 6 + depth * 8;
  let vy = (0.38 + depth * 0.72) * speedScale;
  let vx = randomBetween(-0.22, 0.34) * speedScale;

  if (season === 'christmas') {
    size = 4.5 + depth * 8.5;
    vy = (0.42 + depth * 0.78) * speedScale;
    vx = randomBetween(-0.25, 0.3) * speedScale;
  } else if (season === 'tet' || season === 'womens_day') {
    size = 6.5 + depth * 7.5;
    vy = (0.45 + depth * 0.65) * speedScale;
    vx = randomBetween(-0.35, 0.45) * speedScale;
  } else if (season === 'mid_autumn') {
    size = 8 + depth * 9;
    vy = -(0.32 + depth * 0.52) * speedScale;
    vx = randomBetween(-0.18, 0.22) * speedScale;
  } else if (season === 'doctors_day') {
    size = 5.5 + depth * 7;
    vy = -(0.35 + depth * 0.55) * speedScale;
    vx = randomBetween(-0.16, 0.16) * speedScale;
  } else if (season === 'new_year') {
    size = 3.5 + depth * 5.5;
    vy = (0.35 + depth * 0.55) * speedScale;
    vx = randomBetween(-0.25, 0.25) * speedScale;
  } else if (season === 'national_day') {
    size = 5 + depth * 7;
    vy = (0.35 + depth * 0.58) * speedScale;
    vx = randomBetween(-0.2, 0.26) * speedScale;
  } else if (season === 'autumn') {
    size = 7.5 + depth * 8.5;
    vy = (0.5 + depth * 0.72) * speedScale;
    vx = randomBetween(-0.25, 0.52) * speedScale;
  }

  return {
    x: randomBetween(-20, width + 20),
    y: randomY ? randomBetween(0, height) : rising ? height + size * 2 : -size * 2,
    size,
    vx,
    vy,
    angle: randomBetween(0, Math.PI * 2),
    spin: randomBetween(-0.022, 0.022) * speedScale,
    swayAmp: randomBetween(0.25, 0.95),
    swayFreq: randomBetween(0.006, 0.018),
    swayPhase: randomBetween(0, Math.PI * 2),
    opacity: baseOpacity,
    variant: Math.floor(Math.random() * 3),
    color,
  };
}

function drawSnowflake(ctx: CanvasRenderingContext2D, p: Particle) {
  if (p.variant === 0) {
    // Soft bokeh snow dot for depth
    ctx.beginPath();
    ctx.arc(0, 0, p.size * 0.42, 0, Math.PI * 2);
    ctx.fillStyle = p.color;
    ctx.fill();
    return;
  }
  // Crisp 6-arm crystalline snowflake
  const r = p.size * 0.78;
  ctx.strokeStyle = p.color;
  ctx.lineWidth = Math.max(1, p.size * 0.12);
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i += 1) {
    ctx.rotate(Math.PI / 3);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -r);
    if (p.size >= 7.5) {
      ctx.moveTo(0, -r * 0.58);
      ctx.lineTo(r * 0.24, -r * 0.78);
      ctx.moveTo(0, -r * 0.58);
      ctx.lineTo(-r * 0.24, -r * 0.78);
    }
    ctx.stroke();
  }
}

function drawBlossom(ctx: CanvasRenderingContext2D, p: Particle) {
  if (p.variant === 0) {
    // Single floating petal
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.ellipse(0, 0, p.size * 0.65, p.size * 0.34, 0, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  // 5-petal Hoa Mai / Hoa Đào blossom
  const r = p.size * 0.52;
  ctx.fillStyle = p.color;
  for (let i = 0; i < 5; i += 1) {
    ctx.rotate((Math.PI * 2) / 5);
    ctx.beginPath();
    ctx.ellipse(0, -r * 0.72, r * 0.42, r * 0.64, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // Center stamen
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.26, 0, Math.PI * 2);
  ctx.fillStyle = '#fef08a';
  ctx.fill();
}

function drawPetal(ctx: CanvasRenderingContext2D, p: Particle) {
  const s = p.size * 0.72;
  ctx.fillStyle = p.color;
  ctx.beginPath();
  ctx.moveTo(0, -s);
  ctx.bezierCurveTo(s * 0.85, -s * 0.4, s * 0.7, s * 0.75, 0, s);
  ctx.bezierCurveTo(-s * 0.7, s * 0.75, -s * 0.85, -s * 0.4, 0, -s);
  ctx.fill();
}

function drawLantern(ctx: CanvasRenderingContext2D, p: Particle) {
  if (p.variant === 0) {
    // Warm rising firefly glow orb
    const grad = ctx.createRadialGradient(0, 0, 0.5, 0, 0, p.size * 0.7);
    grad.addColorStop(0, '#fef08a');
    grad.addColorStop(0.5, p.color);
    grad.addColorStop(1, 'rgba(251, 146, 60, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, p.size * 0.7, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  // Mini sky lantern silhouette with warm glowing flame inside
  const w = p.size * 0.68;
  const h = p.size * 0.88;
  ctx.fillStyle = p.color;
  ctx.beginPath();
  traceRoundedRect(ctx, -w / 2, -h / 2, w, h, w * 0.35);
  ctx.fill();
  // Soft inner flame
  ctx.fillStyle = '#fef9c3';
  ctx.beginPath();
  ctx.arc(0, h * 0.14, w * 0.22, 0, Math.PI * 2);
  ctx.fill();
}

function drawDoctorsDaySymbol(ctx: CanvasRenderingContext2D, p: Particle) {
  const s = p.size * 0.62;
  ctx.fillStyle = p.color;
  if (p.variant === 0) {
    // Minimalist rounded medical cross
    const arm = s * 0.34;
    ctx.beginPath();
    traceRoundedRect(ctx, -arm / 2, -s, arm, s * 2, arm * 0.35);
    traceRoundedRect(ctx, -s, -arm / 2, s * 2, arm, arm * 0.35);
    ctx.fill();
    return;
  }
  if (p.variant === 1) {
    // Minimalist heart
    ctx.beginPath();
    ctx.moveTo(0, s * 0.75);
    ctx.bezierCurveTo(-s * 1.1, s * 0.05, -s * 0.95, -s * 0.95, 0, -s * 0.35);
    ctx.bezierCurveTo(s * 0.95, -s * 0.95, s * 1.1, s * 0.05, 0, s * 0.75);
    ctx.fill();
    return;
  }
  // Soft vitality orb
  ctx.beginPath();
  ctx.arc(0, 0, s * 0.55, 0, Math.PI * 2);
  ctx.fill();
}

function drawStar(ctx: CanvasRenderingContext2D, p: Particle) {
  if (p.variant === 0) {
    // 4-point diamond sparkle
    const r = p.size * 0.65;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.quadraticCurveTo(0, 0, 0, r);
    ctx.quadraticCurveTo(0, 0, -r, 0);
    ctx.quadraticCurveTo(0, 0, 0, -r);
    ctx.fill();
    return;
  }
  // 5-point crisp star
  const outer = p.size * 0.72;
  const inner = outer * 0.42;
  ctx.fillStyle = p.color;
  ctx.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i * Math.PI) / 5 - Math.PI / 2;
    const px = Math.cos(a) * r;
    const py = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

function drawAutumnLeaf(ctx: CanvasRenderingContext2D, p: Particle) {
  const s = p.size * 0.78;
  ctx.fillStyle = p.color;
  ctx.beginPath();
  ctx.moveTo(0, -s);
  ctx.quadraticCurveTo(s * 0.9, -s * 0.25, s * 0.42, s * 0.6);
  ctx.lineTo(0, s * 0.95);
  ctx.lineTo(-s * 0.42, s * 0.6);
  ctx.quadraticCurveTo(-s * 0.9, -s * 0.25, 0, -s);
  ctx.closePath();
  ctx.fill();
  // Subtle center leaf vein
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.lineWidth = 0.85;
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.65);
  ctx.lineTo(0, s * 0.85);
  ctx.stroke();
}

function drawNewYearSparkle(ctx: CanvasRenderingContext2D, p: Particle) {
  if (p.variant === 0) {
    // Shimmering confetti ribbon
    ctx.fillStyle = p.color;
    ctx.fillRect(-p.size * 0.5, -p.size * 0.2, p.size, p.size * 0.4);
    return;
  }
  drawStar(ctx, p);
}

export default function SeasonalCanvas() {
  const { activeTheme, enabled, prefersReducedMotion } = useSeasonal();
  const { isDark } = useTheme();
  const location = useLocation();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const shouldRender = enabled && !isClinicalStaffRoute(location.pathname);

  useEffect(() => {
    if (!shouldRender) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const season = activeTheme.id;
    const palette = pickPalette(season, isDark);
    const speedScale = prefersReducedMotion ? 0.35 : 1;
    const rising = isRisingSeason(season);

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

    const isMobile = width < 768;
    const baseCount =
      season === 'new_year'
        ? isMobile
          ? 20
          : 34
        : season === 'mid_autumn'
          ? isMobile
            ? 16
            : 26
          : isMobile
            ? 24
            : 44;

    const particles: Particle[] = Array.from({ length: baseCount }, () =>
      createParticle(season, width, height, palette, isDark, speedScale, true),
    );

    const fireworkSparks: FireworkSpark[] = [];
    let lastBurstAt = 0;

    const spawnGentleFireworkBurst = (now: number) => {
      // Spawn subtle radial firework in upper corners / top sky band (never blinding)
      const inLeftCorner = Math.random() < 0.5;
      const cx = inLeftCorner
        ? randomBetween(width * 0.08, width * 0.32)
        : randomBetween(width * 0.68, width * 0.92);
      const cy = randomBetween(height * 0.12, height * 0.34);
      const burstColor = palette[Math.floor(Math.random() * palette.length)];
      const count = isMobile ? 14 : 22;
      for (let i = 0; i < count; i += 1) {
        const theta = (Math.PI * 2 * i) / count + randomBetween(-0.12, 0.12);
        const speed = randomBetween(0.75, 2.2) * speedScale;
        fireworkSparks.push({
          x: cx,
          y: cy,
          vx: Math.cos(theta) * speed,
          vy: Math.sin(theta) * speed,
          life: 0,
          maxLife: randomBetween(55, 90),
          size: randomBetween(1.6, 3.0),
          color: burstColor,
        });
      }
      lastBurstAt = now;
    };

    let rafId = 0;
    let frame = 0;
    let paused = document.hidden;

    const tick = (now: number) => {
      if (paused) return;
      frame += 1;
      ctx.clearRect(0, 0, width, height);

      // Periodic subtle firework bursts for New Year
      if (season === 'new_year' && !prefersReducedMotion) {
        if (lastBurstAt === 0 || now - lastBurstAt > (isMobile ? 3400 : 2400)) {
          if (fireworkSparks.length < 70) {
            spawnGentleFireworkBurst(now);
          }
        }
      }

      // Draw & update primary seasonal particles
      for (let i = 0; i < particles.length; i += 1) {
        const p = particles[i];
        p.x += p.vx + Math.sin(frame * p.swayFreq + p.swayPhase) * p.swayAmp * 0.45;
        p.y += p.vy;
        p.angle += p.spin;

        const outOfBounds = rising
          ? p.y < -p.size * 3
          : p.y > height + p.size * 3;
        if (outOfBounds || p.x < -p.size * 4 || p.x > width + p.size * 4) {
          particles[i] = createParticle(season, width, height, palette, isDark, speedScale, false);
          continue;
        }

        ctx.save();
        ctx.globalAlpha = p.opacity;
        ctx.translate(p.x, p.y);
        if (season !== 'mid_autumn') {
          ctx.rotate(p.angle);
        }

        switch (season) {
          case 'christmas':
            drawSnowflake(ctx, p);
            break;
          case 'tet':
            drawBlossom(ctx, p);
            break;
          case 'womens_day':
            drawPetal(ctx, p);
            break;
          case 'mid_autumn':
            drawLantern(ctx, p);
            break;
          case 'doctors_day':
            drawDoctorsDaySymbol(ctx, p);
            break;
          case 'national_day':
            drawStar(ctx, p);
            break;
          case 'autumn':
            drawAutumnLeaf(ctx, p);
            break;
          case 'new_year':
            drawNewYearSparkle(ctx, p);
            break;
        }
        ctx.restore();
      }

      // Draw & update gentle firework sparks for New Year
      for (let i = fireworkSparks.length - 1; i >= 0; i -= 1) {
        const sp = fireworkSparks[i];
        sp.life += 1;
        if (sp.life >= sp.maxLife) {
          fireworkSparks.splice(i, 1);
          continue;
        }
        sp.vx *= 0.975;
        sp.vy = sp.vy * 0.975 + 0.018 * speedScale;
        sp.x += sp.vx;
        sp.y += sp.vy;

        const progress = sp.life / sp.maxLife;
        const alpha = (1 - progress) * (isDark ? 0.62 : 0.5);

        ctx.save();
        ctx.globalAlpha = Math.max(0, alpha);
        ctx.fillStyle = sp.color;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sp.size * (1 - progress * 0.35), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const handleVisibility = () => {
      paused = document.hidden;
      if (!paused) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        window.cancelAnimationFrame(rafId);
      }
    };

    window.addEventListener('resize', resize, { passive: true });
    document.addEventListener('visibilitychange', handleVisibility);
    if (!paused) {
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [shouldRender, activeTheme.id, isDark, prefersReducedMotion]);

  if (!shouldRender) return null;

  return (
    <canvas
      ref={canvasRef}
      className="seasonal-canvas"
      aria-hidden="true"
    />
  );
}
