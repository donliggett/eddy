// The swirl: a small picture of the mood. Nothing here affects the sound.
//
// Particles circle a center like water in an eddy. Energy is how fast they turn,
// density how many there are, space how far out they reach, brightness how light they
// are, tension how unevenly they move, and pulse makes the whole thing breathe on the
// beat. The output level sets how strongly it glows.

const COUNT = 280;

export function startSwirl(canvas, read) {
  const context = canvas.getContext('2d');
  const light = window.matchMedia('(prefers-color-scheme: light)');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const particles = [];
  for (let i = 0; i < COUNT; i++) {
    particles.push({
      angle: Math.random() * Math.PI * 2,
      radius: Math.random() ** 0.7,
      speed: 0.6 + Math.random() * 0.8,
      size: 0.6 + Math.random() * 1.6,
      wobble: Math.random() * Math.PI * 2,
      warm: Math.random() < 0.18,
    });
  }

  let width = 0;
  let height = 0;
  function resize() {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const box = canvas.getBoundingClientRect();
    width = Math.max(1, Math.round(box.width * ratio));
    height = Math.max(1, Math.round(box.height * ratio));
    canvas.width = width;
    canvas.height = height;
  }
  resize();
  window.addEventListener('resize', resize);

  let glow = 0;
  let last = performance.now();
  function frame(now) {
    const elapsed = Math.min(0.1, (now - last) / 1000);
    last = now;
    const { controls, level, beat, playing } = read();
    glow += ((playing ? 0.35 + level * 0.65 : 0.12) - glow) * Math.min(1, elapsed * 4);

    // Fade what was drawn instead of clearing it, so particles leave short trails.
    context.globalCompositeOperation = 'destination-out';
    context.fillStyle = `rgba(0, 0, 0, ${still.matches ? 1 : 0.16})`;
    context.fillRect(0, 0, width, height);
    context.globalCompositeOperation = 'source-over';

    const cx = width / 2;
    const cy = height * 0.52;
    const reach = Math.min(width * 0.46, height * 0.9) * (0.5 + 0.5 * controls.space);
    const visible = Math.round(36 + controls.density * (COUNT - 36));
    const turn = (0.12 + 0.9 * controls.energy) * elapsed * (playing ? 1 : 0.15);
    const breathe = 1 + 0.05 * controls.pulse * Math.max(0, 1 - beat * 3);
    const lightness = light.matches ? 22 + 22 * controls.brightness : 46 + 34 * controls.brightness;

    for (let i = 0; i < visible; i++) {
      const p = particles[i];
      if (!still.matches) {
        // Faster near the center, and slowly drawn inward, like a real eddy.
        p.angle += turn * p.speed * (1.5 - p.radius);
        p.radius -= elapsed * 0.012 * (0.3 + controls.energy) * p.speed;
        p.wobble += elapsed * (0.5 + 3 * controls.tension);
        if (p.radius < 0.04) {
          p.radius = 1;
          p.angle = Math.random() * Math.PI * 2;
        }
      }
      const r = p.radius * reach * breathe + Math.sin(p.wobble) * reach * 0.06 * controls.tension;
      const x = cx + Math.cos(p.angle) * r;
      const y = cy + Math.sin(p.angle) * r * 0.62;
      const hue = p.warm ? 34 + 10 * controls.tension : 172 - 14 * controls.tension;
      const alpha = glow * (0.35 + 0.65 * (1 - p.radius)) * (p.warm ? 0.35 + 0.65 * controls.melody : 1);
      context.fillStyle = `hsla(${hue}, ${p.warm ? 78 : 52}%, ${lightness}%, ${alpha})`;
      context.beginPath();
      context.arc(x, y, p.size * (width / 640) * (p.warm ? 1.3 : 1), 0, Math.PI * 2);
      context.fill();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
