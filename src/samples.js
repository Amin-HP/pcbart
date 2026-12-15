// Built-in test images, drawn on a canvas so the app works before you load your own.

function canvas(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = ctx.strokeStyle = '#111';
  ctx.lineCap = 'round';
  draw(ctx);
  return c;
}

function cat() {
  return canvas(640, 480, (ctx) => {
    ctx.beginPath();
    ctx.ellipse(330, 250, 150, 62, -0.05, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(162, 175, 57, 0, Math.PI * 2);
    ctx.fill();
    for (const [a, b, c] of [
      [[122, 148], [117, 76], [160, 125]],
      [[175, 122], [214, 74], [214, 140]],
    ]) {
      ctx.beginPath();
      ctx.moveTo(...a);
      ctx.lineTo(...b);
      ctx.lineTo(...c);
      ctx.fill();
    }
    ctx.lineWidth = 30;
    for (const [x0, y0, x1, y1] of [[220, 280, 214, 420], [265, 290, 272, 425], [400, 285, 394, 420], [446, 268, 458, 414]]) {
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    ctx.lineWidth = 24;
    ctx.beginPath();
    ctx.moveTo(468, 236);
    ctx.bezierCurveTo(565, 215, 570, 120, 520, 66);
    ctx.stroke();
  });
}

// "PCB ART" in heavy letters fading from black to mid grey, over a soft glow: text whose
// shading the textures can follow.
function gradientText() {
  return canvas(960, 520, (ctx) => {
    const glow = ctx.createRadialGradient(480, 250, 40, 480, 250, 430);
    glow.addColorStop(0, '#9a9a9a');
    glow.addColorStop(1, '#ffffff');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 960, 520);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 210px "Arial Black", Impact, sans-serif';
    const fill = ctx.createLinearGradient(0, 120, 0, 340);
    fill.addColorStop(0, '#0a0a0a');
    fill.addColorStop(1, '#6e6e6e');
    ctx.fillStyle = fill;
    ctx.fillText('PCB', 480, 225);
    ctx.font = '900 92px "Arial Black", Impact, sans-serif';
    const sub = ctx.createLinearGradient(160, 0, 800, 0);
    sub.addColorStop(0, '#1a1a1a');
    sub.addColorStop(1, '#8a8a8a');
    ctx.fillStyle = sub;
    ctx.fillText('ART', 480, 395);
  });
}

// A colour scene: sky fading purple → orange, the sun, two mountain ridges and a sea with
// the sun's reflection. Every colour becomes its own grey, so tones and shading show.
function sunset() {
  return canvas(900, 600, (ctx) => {
    const sky = ctx.createLinearGradient(0, 0, 0, 380);
    sky.addColorStop(0, '#2a1650');
    sky.addColorStop(0.55, '#d0567a');
    sky.addColorStop(1, '#ffb36b');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 900, 380);
    const sun = ctx.createRadialGradient(450, 330, 10, 450, 330, 120);
    sun.addColorStop(0, '#fff6c8');
    sun.addColorStop(0.6, '#ffd36b');
    sun.addColorStop(1, 'rgba(255, 180, 90, 0)');
    ctx.fillStyle = sun;
    ctx.fillRect(300, 180, 300, 260);
    const ridge = (pts, top, bottom) => {
      const g = ctx.createLinearGradient(0, 200, 0, 400);
      g.addColorStop(0, top);
      g.addColorStop(1, bottom);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(0, 400);
      for (const [x, y] of pts) ctx.lineTo(x, y);
      ctx.lineTo(900, 400);
      ctx.closePath();
      ctx.fill();
    };
    ridge([[0, 290], [120, 210], [230, 280], [330, 230], [470, 300], [600, 220], [720, 270], [820, 200], [900, 250]], '#7a3d7a', '#5a2a5e');
    ridge([[0, 340], [150, 300], [260, 350], [400, 310], [560, 360], [700, 300], [900, 345]], '#3c1c48', '#24102e');
    const sea = ctx.createLinearGradient(0, 380, 0, 600);
    sea.addColorStop(0, '#5a3a7a');
    sea.addColorStop(1, '#120a24');
    ctx.fillStyle = sea;
    ctx.fillRect(0, 380, 900, 220);
    ctx.fillStyle = 'rgba(255, 210, 120, 0.75)';
    for (let k = 0; k < 9; k++) {
      const w = 170 - k * 16, y = 392 + k * 22;
      ctx.fillRect(450 - w / 2, y, w, 7);
    }
  });
}

// Three coloured spheres lit from the top left, with soft shadows: smooth gradients from
// highlight to dark edge in three different hues.
function orbs() {
  return canvas(900, 560, (ctx) => {
    ctx.fillStyle = '#f2efe8';
    ctx.fillRect(0, 0, 900, 560);
    const orb = (x, y, r, light, mid, dark) => {
      const shadow = ctx.createRadialGradient(x + r * 0.3, y + r * 0.95, 4, x + r * 0.3, y + r * 0.95, r * 1.1);
      shadow.addColorStop(0, 'rgba(0, 0, 0, 0.35)');
      shadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = shadow;
      ctx.beginPath();
      ctx.ellipse(x + r * 0.3, y + r * 0.95, r * 1.1, r * 0.35, 0, 0, Math.PI * 2);
      ctx.fill();
      const g = ctx.createRadialGradient(x - r * 0.4, y - r * 0.45, r * 0.05, x, y, r);
      g.addColorStop(0, light);
      g.addColorStop(0.45, mid);
      g.addColorStop(1, dark);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    };
    orb(220, 240, 150, '#ffb3a3', '#d6402c', '#4a0d08');
    orb(520, 300, 120, '#a8f0e6', '#1f9e8f', '#06302b');
    orb(745, 215, 95, '#fff2a8', '#e0b21f', '#5a4005');
  });
}

// `params` are applied when the sample is picked.
export const SAMPLES = {
  cat: { label: 'Alex', make: cat },
  text: {
    label: 'Gradient text',
    make: gradientText,
    params: { artWidth: 130, tones: 2, autoThresholds: true, style1: 'traces', wMin1: 0.15, wMax1: 0.6, style2: 'silk-dots' },
  },
  sunset: {
    label: 'Sunset (colour)',
    make: sunset,
    params: { tones: 3, autoThresholds: true, style1: 'traces', wMin1: 0.15, wMax1: 0.6, style2: 'via-density', style3: 'silk-hatch', wMin3: 0.15, wMax3: 0.45 },
  },
  orbs: {
    label: 'Colour orbs',
    make: orbs,
    params: { tones: 2, autoThresholds: true, style1: 'traces', wMin1: 0.25, wMax1: 0.65, style2: 'silk-stipple' },
  },
};
