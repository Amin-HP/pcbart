// Getting pixels: files → <img>, and any image source → pixels at the working resolution.

export async function loadImageFile(file) {
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
  return loadImageUrl(url, file.name);
}

export function loadImageUrl(url, label = 'image') {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not read ${label} as an image`));
    img.src = url;
  });
}

// PNG data URL of an image, at most maxDim px on its longest side (for project files).
export function imageToDataUrl(img, maxDim = 2048) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const k = Math.min(1, maxDim / Math.max(iw, ih));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(iw * k));
  canvas.height = Math.max(1, Math.round(ih * k));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

// Scales so the longest side is maxDim px, flattened onto white. `flipX` mirrors the image
// (the bottom side of a board is seen from below). `alpha` is the opacity of each pixel
// (0…255), read from a second, unflattened drawing so the flattened pixels (and the boards
// they make) stay exactly as before; it is null when the image has no transparency.
export function rasterize(img, maxDim, { flipX = false } = {}) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const k = maxDim / Math.max(iw, ih);
  const w = Math.max(1, Math.round(iw * k));
  const h = Math.max(1, Math.round(ih * k));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  if (flipX) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(img, 0, 0, w, h);
  return { imageData: ctx.getImageData(0, 0, w, h), alpha: alphaOf(img, w, h, flipX), width: w, height: h, href: canvas.toDataURL('image/png') };
}

function alphaOf(img, w, h, flipX) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (flipX) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const alpha = new Uint8ClampedArray(w * h);
  let opaque = true;
  for (let i = 0; i < alpha.length; i++) {
    alpha[i] = data[i * 4 + 3];
    if (alpha[i] < 255) opaque = false;
  }
  return opaque ? null : alpha;
}
