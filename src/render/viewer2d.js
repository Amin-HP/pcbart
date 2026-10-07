// Shows an SVG board with wheel-zoom (around the cursor) and drag-pan.
// The view is { x, y, k }: top-left corner in mm and mm-per-screen-pixel.
// Elements with class "comp" and a data-ref can be dragged (onPartMove) and
// double-clicked (onPartRotate); everywhere else drags pan and double-click fits.
// When the window resizes, a fitted view fits again; a panned or zoomed one keeps its
// centre.

export class Viewer2D {
  constructor(el, { onPartMove, onPartRotate } = {}) {
    this.el = el;
    this.svg = null;
    this.board = null;
    this.view = null;
    this.drag = null;
    this.onPartMove = onPartMove;
    this.onPartRotate = onPartRotate;

    el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    el.addEventListener('pointerdown', (e) => this.onDown(e));
    el.addEventListener('pointermove', (e) => this.onMove(e));
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointercancel', () => this.onUp(null));
    el.addEventListener('dblclick', (e) => {
      const part = e.target.closest?.('.comp');
      if (part && this.onPartRotate) this.onPartRotate(part.dataset.ref);
      else this.fit();
    });
    this.fitted = false;
    this.size = [el.clientWidth, el.clientHeight];
    new ResizeObserver(() => this.onResize()).observe(el);
  }

  show(svgMarkup, board, refit) {
    this.el.innerHTML = svgMarkup;
    this.svg = this.el.querySelector('svg');
    this.board = board;
    if (refit || !this.view) this.fit();
    else this.apply();
  }

  fit() {
    if (!this.board) return;
    const { width: W, height: H } = this.board;
    const cw = this.el.clientWidth || 1, ch = this.el.clientHeight || 1;
    const pad = 0.06 * Math.max(W, H);
    const k = Math.max((W + 2 * pad) / cw, (H + 2 * pad) / ch);
    this.view = { x: W / 2 - (cw * k) / 2, y: H / 2 - (ch * k) / 2, k };
    this.fitted = true;
    this.apply();
  }

  onResize() {
    const [w0, h0] = this.size;
    const w = this.el.clientWidth, h = this.el.clientHeight;
    this.size = [w, h];
    if (!this.view || !w || !h) return;
    if (this.fitted) return this.fit();
    const { x, y, k } = this.view;
    this.view = { x: x + ((w0 - w) * k) / 2, y: y + ((h0 - h) * k) / 2, k };
    this.apply();
  }

  apply() {
    if (!this.svg || !this.view) return;
    const { x, y, k } = this.view;
    this.svg.setAttribute('viewBox', `${x} ${y} ${this.el.clientWidth * k} ${this.el.clientHeight * k}`);
  }

  onWheel(e) {
    if (!this.view) return;
    e.preventDefault();
    const r = this.el.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const { x, y, k } = this.view;
    const k2 = Math.min(Math.max(k * Math.exp(e.deltaY * 0.0015), 0.0005), 5);
    this.view = { x: x + px * (k - k2), y: y + py * (k - k2), k: k2 };
    this.fitted = false;
    this.apply();
  }

  onDown(e) {
    if (!this.view || e.button !== 0) return;
    this.el.setPointerCapture(e.pointerId);
    const part = this.onPartMove ? e.target.closest?.('.comp') : null;
    this.drag = { sx: e.clientX, sy: e.clientY, x: this.view.x, y: this.view.y, part };
    this.el.classList.add(part ? 'moving' : 'dragging');
  }

  onMove(e) {
    if (!this.drag) return;
    const { k } = this.view;
    const dx = (e.clientX - this.drag.sx) * k, dy = (e.clientY - this.drag.sy) * k;
    if (this.drag.part) {
      // Only the part's group moves while dragging; the board regenerates on release.
      this.drag.part.setAttribute('transform', `translate(${dx} ${dy})`);
      return;
    }
    this.view = { k, x: this.drag.x - dx, y: this.drag.y - dy };
    if (dx || dy) this.fitted = false;
    this.apply();
  }

  onUp(e) {
    const drag = this.drag;
    this.drag = null;
    this.el.classList.remove('dragging', 'moving');
    if (!drag?.part || !e) return;
    const { k } = this.view;
    const dx = (e.clientX - drag.sx) * k, dy = (e.clientY - drag.sy) * k;
    if (Math.hypot(dx, dy) > 2 * k) this.onPartMove(drag.part.dataset.ref, dx, dy);
    else drag.part.removeAttribute('transform');
  }
}
