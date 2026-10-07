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

function face() {
  return canvas(480, 600, (ctx) => {
    ctx.fillRect(196, 440, 88, 160);
    ctx.beginPath();
    ctx.ellipse(240, 290, 160, 200, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = ctx.strokeStyle = '#fff';
    for (const x of [178, 302]) {
      ctx.beginPath();
      ctx.ellipse(x, 255, 34, 20, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.lineWidth = 12;
    for (const [x0, x1] of [[140, 214], [266, 340]]) {
      ctx.beginPath();
      ctx.moveTo(x0, 210);
      ctx.quadraticCurveTo((x0 + x1) / 2, 192, x1, 212);
      ctx.stroke();
    }
    ctx.lineWidth = 16;
    ctx.beginPath();
    ctx.arc(240, 330, 85, 0.25 * Math.PI, 0.75 * Math.PI);
    ctx.stroke();
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(240, 280);
    ctx.lineTo(228, 335);
    ctx.lineTo(250, 338);
    ctx.stroke();
    ctx.fillStyle = '#111';
    for (const x of [178, 302]) {
      ctx.beginPath();
      ctx.arc(x, 255, 11, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

function text() {
  return canvas(900, 380, (ctx) => {
    ctx.font = '900 300px "Arial Black", Impact, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PCB', 450, 200);
  });
}

// Three grey levels plus background, for trying tone layers: a light halo, a mid-grey
// figure and a dark face.
function halo() {
  return canvas(520, 640, (ctx) => {
    ctx.fillStyle = '#c4c4c4';
    ctx.beginPath();
    ctx.arc(260, 220, 175, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#7a7a7a';
    ctx.beginPath();
    ctx.moveTo(60, 640);
    ctx.bezierCurveTo(70, 420, 150, 330, 260, 330);
    ctx.bezierCurveTo(370, 330, 450, 420, 460, 640);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(260, 230, 120, 140, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1c1c1c';
    ctx.beginPath();
    ctx.ellipse(260, 250, 72, 92, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(225, 330, 70, 60);
  });
}

// `params` are applied when the sample is picked.
export const SAMPLES = {
  cat: { label: 'Cat', make: cat },
  halo: {
    label: 'Halo (3 tones)',
    make: halo,
    params: { tones: 3, style1: 'traces', style2: 'traces-masked', style3: 'silk-dots' },
  },
  face: { label: 'Face', make: face },
  text: { label: 'Text', make: text },
};
