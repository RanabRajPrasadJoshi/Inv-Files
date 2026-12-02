/* 子織 Baccabiu — felt background
 * Soft wool felt balls drift behind the page, roll away from the cursor and float with the scroll.
 * On a computer a little felt ball follows the mouse, trailing a strand of yarn.
 * Turns itself off for "reduce motion" users and pauses when the tab is hidden.
 */
(function () {
  const canvas = document.getElementById('feltCanvas');
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext('2d');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = window.matchMedia('(pointer: fine)').matches;

  // felt colours (Taiwanese "soft craft" palette: oat, terracotta, sage, rose, mustard, teal)
  const COLOURS = ['#D8C4BD', '#A68478', '#C2BCAE', '#D9CBB8', '#B3AEA4', '#E4D9CE', '#EBDDD8', '#9C8B80'];
  let W = 0, H = 0, DPR = 1, balls = [], sprites = {};
  const mouse = { x: -9999, y: -9999, active: false };
  let scrollY = window.scrollY;

  /** a felt ball drawn once onto its own small canvas: soft shading + hundreds of tiny wool fibres */
  function makeSprite(colour, r) {
    const key = colour + r;
    if (sprites[key]) return sprites[key];
    const s = document.createElement('canvas');
    const pad = Math.ceil(r * 0.25);
    s.width = s.height = (r + pad) * 2;
    const g = s.getContext('2d');
    const c = r + pad;
    // body
    const grad = g.createRadialGradient(c - r * 0.35, c - r * 0.4, r * 0.1, c, c, r);
    grad.addColorStop(0, shade(colour, 28));
    grad.addColorStop(0.65, colour);
    grad.addColorStop(1, shade(colour, -22));
    g.fillStyle = grad;
    g.beginPath(); g.arc(c, c, r, 0, Math.PI * 2); g.fill();
    // fibres: short curved strokes inside and a fuzzy halo at the edge
    const fibres = Math.round(r * 9);
    for (let i = 0; i < fibres; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = Math.sqrt(Math.random()) * r * (i % 4 === 0 ? 1.12 : 0.98);
      const x = c + Math.cos(a) * d, y = c + Math.sin(a) * d;
      const len = 2 + Math.random() * r * 0.18;
      const ang = Math.random() * Math.PI * 2;
      g.strokeStyle = Math.random() < 0.5 ? shade(colour, 35) + '66' : shade(colour, -30) + '55';
      g.lineWidth = 0.5 + Math.random() * 0.7;
      g.beginPath();
      g.moveTo(x, y);
      g.quadraticCurveTo(x + Math.cos(ang + 1) * len * 0.6, y + Math.sin(ang + 1) * len * 0.6, x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      g.stroke();
    }
    sprites[key] = { canvas: s, half: c };
    return sprites[key];
  }

  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.max(0, Math.min(255, (n >> 16) + amt));
    const gg = Math.max(0, Math.min(255, ((n >> 8) & 255) + amt));
    const b = Math.max(0, Math.min(255, (n & 255) + amt));
    return '#' + ((1 << 24) + (r << 16) + (gg << 8) + b).toString(16).slice(1);
  }

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = W * DPR; canvas.height = H * DPR;
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    const count = W < 700 ? 9 : 15;
    if (balls.length !== count) {
      balls = [];
      for (let i = 0; i < count; i++) {
        const r = Math.round((W < 700 ? 18 : 26) + Math.random() * (W < 700 ? 34 : 54));
        const colour = COLOURS[i % COLOURS.length];
        balls.push({
          x: Math.random() * W, y: Math.random() * H, baseY: 0,
          r: r, colour: colour, sprite: makeSprite(colour, r),
          vx: 0, vy: 0, phase: Math.random() * Math.PI * 2,
          drift: 0.15 + Math.random() * 0.35, depth: 0.15 + Math.random() * 0.55,   // depth: how much it moves with the scroll
          rot: Math.random() * Math.PI * 2, spin: (Math.random() - 0.5) * 0.004, alpha: 0.35 + Math.random() * 0.35
        });
      }
    }
  }

  // ---- yarn cursor (computer only) ----
  const yarn = [];
  const YARN_POINTS = 26;
  for (let i = 0; i < YARN_POINTS; i++) yarn.push({ x: -100, y: -100 });
  const cursorBall = { x: -100, y: -100 };
  

  window.addEventListener('pointermove', e => {
    mouse.x = e.clientX; mouse.y = e.clientY; mouse.active = true;
    if (yarn[0].x < -50) yarn.forEach(p => { p.x = e.clientX; p.y = e.clientY; });
  }, { passive: true });
  window.addEventListener('pointerleave', () => { mouse.active = false; });
  document.addEventListener('mouseleave', () => { mouse.active = false; });
  window.addEventListener('scroll', () => { scrollY = window.scrollY; }, { passive: true });
  window.addEventListener('resize', resize);

  let t = 0, running = true;
  document.addEventListener('visibilitychange', () => { running = !document.hidden; if (running) requestAnimationFrame(frame); });

  function frame() {
    if (!running) return;
    t += 1;
    ctx.clearRect(0, 0, W, H);

    // felt balls
    for (const b of balls) {
      // gentle wander
      b.vx += Math.cos(t * 0.004 * b.drift + b.phase) * 0.012;
      b.vy += Math.sin(t * 0.005 * b.drift + b.phase * 1.3) * 0.012;
      // roll away from the cursor
      if (mouse.active) {
        const sy = b.y - scrollY * b.depth;
        const dx = b.x - mouse.x, dy = wrapY(sy) - mouse.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const reach = b.r + 120;
        if (dist < reach && dist > 0.1) {
          const f = (1 - dist / reach) * 1.1;
          b.vx += (dx / dist) * f; b.vy += (dy / dist) * f;
        }
      }
      b.vx *= 0.94; b.vy *= 0.94;
      b.x += b.vx; b.y += b.vy;
      b.rot += b.spin + b.vx * 0.01;
      // wrap around the edges
      if (b.x < -b.r * 2) b.x = W + b.r; if (b.x > W + b.r * 2) b.x = -b.r;
      const y = wrapY(b.y - scrollY * b.depth);
      ctx.save();
      ctx.globalAlpha = b.alpha;
      ctx.translate(b.x, y);
      ctx.rotate(b.rot);
      ctx.drawImage(b.sprite.canvas, -b.sprite.half, -b.sprite.half);
      ctx.restore();
    }

    // yarn cursor: each point follows the one before it, like a loose strand of wool
    if (finePointer && mouse.active) {
      cursorBall.x += (mouse.x - cursorBall.x) * 0.5;
      cursorBall.y += (mouse.y - cursorBall.y) * 0.5;
      yarn[0].x = cursorBall.x; yarn[0].y = cursorBall.y;
      for (let i = 1; i < yarn.length; i++) {
        yarn[i].x += (yarn[i - 1].x - yarn[i].x) * 0.42;
        yarn[i].y += (yarn[i - 1].y - yarn[i].y) * 0.42 + 0.35;   // a little gravity
      }
      drawYarn('#A68478', 2, 0);
      drawYarn('#D8C4BD', 1, 0.9);
    }
    requestAnimationFrame(frame);
  }

  function wrapY(y) {
    const span = H + 240;
    return ((y + 120) % span + span) % span - 120;
  }

  function drawYarn(colour, width, offset) {
    ctx.save();
    ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.moveTo(yarn[0].x + offset, yarn[0].y);
    for (let i = 1; i < yarn.length - 1; i++) {
      const mx = (yarn[i].x + yarn[i + 1].x) / 2, my = (yarn[i].y + yarn[i + 1].y) / 2;
      ctx.quadraticCurveTo(yarn[i].x + Math.sin(i * 1.7) * offset, yarn[i].y, mx, my);
    }
    ctx.stroke();
    ctx.restore();
  }

  resize();
  if (reduce) {            // still picture for people who prefer less motion
    running = false;
    ctx.clearRect(0, 0, W, H);
    for (const b of balls) { ctx.globalAlpha = b.alpha; ctx.drawImage(b.sprite.canvas, b.x - b.sprite.half, b.y - b.sprite.half); }
    return;
  }
  requestAnimationFrame(frame);
})();
