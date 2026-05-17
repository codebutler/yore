// Arkanoid / Breakout. Paddle follows pointer position, ball bounces
// off the playfield edges, paddle, and host-provided obstacles.
//
// Host wiring lets the same logic run as a desktop wallpaper (where the
// obstacles are visible cb-windows, dock, etc — those become bricks and
// also get nudged on hit) or as a windowed app (where the obstacle list
// is empty and there are no bricks; the game is just "keep the ball
// alive bouncing between the walls and your paddle").

const BALL_R = 4;
const PADDLE_W = 90;
const PADDLE_H = 8;
const PADDLE_BOTTOM_PX = 30;
const INITIAL_SPEED_PX_S = 320;
const MAX_SPEED_PX_S = 720;
const SPEED_GAIN_PER_BOUNCE = 1.025;
const PADDLE_MAX_ANGLE_RAD = Math.PI / 3;
const NUDGE_PX = 20;
const EDGE_MARGIN_PX = 30;

export function createGame(host) {
  let paused = false;
  let game = null;
  let rafId = null;
  let lastT = 0;
  let destroyed = false;

  function resetGame() {
    const W = host.getWidth();
    const H = host.getHeight();
    game = {
      phase: 'aim',                 // 'aim' | 'play' | 'gameover'
      paddleX: W / 2 - PADDLE_W / 2,
      ball: {
        x: W / 2,
        y: H - PADDLE_BOTTOM_PX - PADDLE_H - BALL_R - 2,
        vx: 0, vy: 0, speed: INITIAL_SPEED_PX_S,
      },
      score: 0,
    };
  }

  function pointerToLocal(e) {
    // Wallpaper host: clientX/Y is already in viewport pixels which
    // matches the canvas. Windowed host: convert relative to the
    // canvas's bounding rect.
    const r = host.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onMove(e) {
    if (!game) return;
    const W = host.getWidth();
    const p = pointerToLocal(e);
    game.paddleX = Math.max(0, Math.min(W - PADDLE_W, p.x - PADDLE_W / 2));
    if (game.phase === 'aim') game.ball.x = game.paddleX + PADDLE_W / 2;
  }

  function onDown(e) {
    if (!game) return;
    // Wallpaper mode: clicks on real desktop chrome (windows, dock,
    // buttons) should go to those elements, not the game.
    if (e.target && e.target.closest && e.target.closest(
      'cb-window, cb-taskbar, cb-desktop-icon, a, button, input, textarea, select, label'
    )) {
      // Exception: in windowed mode the canvas itself is the click target,
      // and clicks on it should always launch.
      if (e.target !== host.canvas) return;
    }
    if (game.phase === 'aim') {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI / 3;
      const s = game.ball.speed;
      game.ball.vx = Math.cos(a) * s;
      game.ball.vy = Math.sin(a) * s;
      game.phase = 'play';
    } else if (game.phase === 'gameover') {
      resetGame();
    }
  }

  function nudgeCluster(el, dx, dy) {
    const group = el.getAttribute('group');
    const members = group
      ? [...document.querySelectorAll(`cb-window[group="${group}"]:not([data-detached])`)]
      : [el];
    const W = window.innerWidth;
    const H = window.innerHeight;
    for (const m of members) {
      const left = parseFloat(m.style.left) || 0;
      const top = parseFloat(m.style.top) || 0;
      const newLeft = Math.max(-m.offsetWidth + EDGE_MARGIN_PX,
                               Math.min(W - EDGE_MARGIN_PX, left + dx));
      const newTop = Math.max(0,
                              Math.min(H - EDGE_MARGIN_PX, top + dy));
      m.style.left = newLeft + 'px';
      m.style.top = newTop + 'px';
    }
  }

  function hitObstacle(el, b) {
    if (el.tagName !== 'CB-WINDOW') return;
    if (typeof el.toggleCollapse === 'function') el.toggleCollapse();
    const speed = Math.hypot(b.vx, b.vy);
    if (speed > 0) nudgeCluster(el, (b.vx / speed) * NUDGE_PX, (b.vy / speed) * NUDGE_PX);
  }

  function rectsOverlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function reflectOffPaddle(b, paddleX) {
    const hit = (b.x - (paddleX + PADDLE_W / 2)) / (PADDLE_W / 2);
    const clamped = Math.max(-1, Math.min(1, hit));
    const angle = -Math.PI / 2 + clamped * PADDLE_MAX_ANGLE_RAD;
    b.speed = Math.min(b.speed * SPEED_GAIN_PER_BOUNCE, MAX_SPEED_PX_S);
    b.vx = Math.cos(angle) * b.speed;
    b.vy = Math.sin(angle) * b.speed;
  }

  function update(dt) {
    if (!game || game.phase !== 'play' || paused) return;
    const W = host.getWidth();
    const H = host.getHeight();
    const b = game.ball;
    const paddleY = H - PADDLE_BOTTOM_PX - PADDLE_H;

    let nx = b.x + b.vx * dt;
    let ny = b.y + b.vy * dt;

    if (nx - BALL_R < 0) { nx = BALL_R; b.vx = -b.vx; }
    else if (nx + BALL_R > W) { nx = W - BALL_R; b.vx = -b.vx; }
    if (ny - BALL_R < 0) { ny = BALL_R; b.vy = -b.vy; }

    if (ny - BALL_R > H) {
      b.x = nx; b.y = ny;
      game.phase = 'gameover';
      return;
    }

    const ballRect = {
      left: nx - BALL_R, right: nx + BALL_R,
      top: ny - BALL_R, bottom: ny + BALL_R,
    };
    const paddleRect = {
      left: game.paddleX, right: game.paddleX + PADDLE_W,
      top: paddleY, bottom: paddleY + PADDLE_H,
    };
    if (b.vy > 0 && rectsOverlap(ballRect, paddleRect)) {
      ny = paddleY - BALL_R - 1;
      reflectOffPaddle(b, game.paddleX);
      game.score++;
    } else {
      // Brick (window) collisions. The windowed host returns an empty
      // array here so this whole block becomes a no-op in app mode.
      const obstacles = host.getObstacleRects();
      let hitObs = null;
      for (let i = 0; i < obstacles.length; i++) {
        if (rectsOverlap(ballRect, obstacles[i])) { hitObs = obstacles[i]; break; }
      }
      if (hitObs) {
        const r = hitObs;
        const oL = ballRect.right - r.left;
        const oR = r.right - ballRect.left;
        const oT = ballRect.bottom - r.top;
        const oB = r.bottom - ballRect.top;
        const min = Math.min(oL, oR, oT, oB);
        const now = performance.now();
        if (r.el !== b.lastHitEl || now - (b.lastHitT || 0) > 200) {
          hitObstacle(r.el, b);
          game.score++;
          b.lastHitT = now;
        }
        b.lastHitEl = r.el;
        if (min === oL)      { nx = r.left - BALL_R;   if (b.vx > 0) b.vx = -b.vx; }
        else if (min === oR) { nx = r.right + BALL_R;  if (b.vx < 0) b.vx = -b.vx; }
        else if (min === oT) { ny = r.top - BALL_R;    if (b.vy > 0) b.vy = -b.vy; }
        else                  { ny = r.bottom + BALL_R; if (b.vy < 0) b.vy = -b.vy; }
      }

      if (nx - BALL_R < 0)  { nx = BALL_R;     if (b.vx < 0) b.vx = -b.vx; }
      if (nx + BALL_R > W)  { nx = W - BALL_R; if (b.vx > 0) b.vx = -b.vx; }
      if (ny - BALL_R < 0)  { ny = BALL_R;     if (b.vy < 0) b.vy = -b.vy; }
    }

    b.x = nx;
    b.y = ny;
  }

  function render() {
    const ctx = host.ctx;
    const W = host.getWidth();
    const H = host.getHeight();
    const dark = host.isDark();
    const accent = dark ? 'rgba(220, 240, 255, 1)' : 'rgba(20, 50, 120, 1)';
    const panelBg = dark ? 'rgba(20, 30, 50, 0.85)' : 'rgba(242, 246, 250, 0.9)';
    const panelBorder = dark ? 'rgba(140, 195, 255, 0.6)' : 'rgba(40, 70, 140, 0.55)';
    const text = dark ? 'rgba(200, 225, 255, 0.95)' : 'rgba(40, 60, 120, 0.9)';

    ctx.clearRect(0, 0, W, H);

    const paddleY = H - PADDLE_BOTTOM_PX - PADDLE_H;
    ctx.fillStyle = accent;
    ctx.fillRect(game.paddleX, paddleY, PADDLE_W, PADDLE_H);

    ctx.beginPath();
    ctx.arc(game.ball.x, game.ball.y, BALL_R, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = panelBg;
    ctx.fillRect(20, 20, 240, 36);
    ctx.strokeStyle = panelBorder;
    ctx.strokeRect(20.5, 20.5, 240, 36);
    ctx.fillStyle = text;
    ctx.font = '20px "VT323", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('ARKANOID · SCORE ' + game.score, 32, 38);

    if (game.phase === 'gameover') {
      ctx.fillStyle = dark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(255, 255, 255, 0.55)';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = text;
      ctx.textAlign = 'center';
      ctx.font = '64px "VT323", monospace';
      ctx.fillText('GAME OVER', W / 2, H / 2 - 30);
      ctx.font = '28px "VT323", monospace';
      ctx.fillText('Score: ' + game.score, W / 2, H / 2 + 16);
      ctx.font = '20px "VT323", monospace';
      ctx.fillText('Click to restart  ·  ESC to quit', W / 2, H / 2 + 56);
    } else if (game.phase === 'aim') {
      ctx.fillStyle = text;
      ctx.textAlign = 'center';
      ctx.font = '20px "VT323", monospace';
      ctx.fillText('Move to aim · Click to launch', W / 2, H / 2);
    }
  }

  function loop(now) {
    if (destroyed) return;
    const dt = Math.min((now - lastT) / 1000, 0.033);
    lastT = now;
    update(dt);
    render();
    rafId = requestAnimationFrame(loop);
  }

  resetGame();
  host.onResize(() => { if (!destroyed) resetGame(); });
  host.registerKeyHandler('arkanoid', (e) => {
    if (e.key === 'Escape') { host.requestQuit?.(); return true; }
    if (e.key === ' ' && game) { paused = !paused; return true; }
    return false;
  });
  host.addPointerListener('mousemove', onMove);
  host.addPointerListener('mousedown', onDown);

  lastT = performance.now();
  rafId = requestAnimationFrame(loop);

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
      game = null;
    },
  };
}
