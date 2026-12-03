// 3D board view (Three.js). The board is a 1.6 mm slab with real drill holes; its top
// face (and bottom face, on two-layer boards) is painted with maps rendered from the same
// board model as the 2D view:
// colour (the realistic render), metalness (white only where copper is exposed) and a
// bump map (copper and silkscreen stand slightly proud). Parts are simple 3D bodies.
// Board coordinates (mm, Y down) map to world X = x, Y = -y, Z up.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { renderSVG } from './svg2d.js';
import { MASK_COLORS } from '../board/colors.js';
import { pointInPolys, islands } from '../geom/clip.js';

const THICKNESS = 1.6;
const COPPER = 0.035;
const MAX_TEXTURE = 3072;

export class Viewer3D {
  constructor(el) {
    this.el = el;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    // Neutral tone mapping keeps mask and gold colours close to the 2D render.
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    el.append(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#070707'); // --stage in style.css
    this.scene.environment = new THREE.PMREMGenerator(this.renderer).fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;

    this.camera = new THREE.PerspectiveCamera(35, 1, 0.5, 5000);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;

    this.sun = new THREE.DirectionalLight('#ffffff', 1.5);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    // A soft light from below so the bottom side reads when the board is turned over.
    const under = new THREE.DirectionalLight('#ffffff', 1.1);
    under.position.set(0, 0, -1);
    this.scene.add(this.sun, this.sun.target, under, new THREE.HemisphereLight('#dfe8ff', '#3a3a3a', 0.25));

    this.materials = partMaterials();
    this.group = null;
    this.partsGroup = null;
    this.showParts = true;
    this.board = null;
    this.side = 'top';
    this.token = 0;
    new ResizeObserver(() => this.resize()).observe(el);
  }

  // Rebuilds the scene for a board. Texture rendering is async; a newer call wins.
  async show(board, { finish, maskColor, refit }) {
    const token = ++this.token;
    const [maps, bottomMaps] = await Promise.all([
      boardMaps(board, finish, maskColor, 'top'),
      board.layers === 2 ? boardMaps(board, finish, maskColor, 'bottom') : null,
    ]);
    const all = [maps, bottomMaps].filter(Boolean);
    if (token !== this.token) {
      for (const m of all) Object.values(m).forEach((t) => t.dispose());
      return;
    }
    for (const m of all) m.color.anisotropy = m.metal.anisotropy = this.renderer.capabilities.getMaxAnisotropy();

    const group = boardMesh(board, maps, bottomMaps, maskColor);
    this.partsGroup = partMeshes(board, this.materials);
    this.partsGroup.visible = this.showParts;
    group.add(this.partsGroup);

    if (this.group) {
      this.scene.remove(this.group);
      disposeTree(this.group, this.materials);
    }
    this.group = group;
    this.scene.add(group);

    const firstBoard = !this.board;
    this.board = board;
    this.placeSun();
    if (refit || firstBoard) this.fit(this.side);
  }

  setPartsVisible(visible) {
    this.showParts = visible;
    if (this.partsGroup) this.partsGroup.visible = visible;
  }

  // Frames the board from above (`side` 'top') or from below ('bottom').
  fit(side = this.side) {
    this.side = side;
    if (!this.board) return;
    const { width: W, height: H } = this.board;
    const size = Math.max(W, H);
    const cx = W / 2, cy = -H / 2;
    const d = size * 1.7;
    // The bottom art is mirrored left-right (the board turned over like a book), so the
    // camera looks at it from the far side to keep it upright.
    if (side === 'bottom') this.camera.position.set(cx, cy + d * 0.7, -d * 0.8);
    else this.camera.position.set(cx, cy - d * 0.7, d * 0.8);
    this.camera.near = size / 40;
    this.camera.far = size * 30;
    this.camera.updateProjectionMatrix();
    this.controls.target.set(cx, cy, THICKNESS);
    this.controls.update();
  }

  placeSun() {
    const { width: W, height: H } = this.board;
    const size = Math.max(W, H);
    this.sun.position.set(W / 2 - size * 0.5, -H / 2 + size * 0.6, size * 1.2);
    this.sun.target.position.set(W / 2, -H / 2, 0);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -size * 0.8;
    cam.right = cam.top = size * 0.8;
    cam.near = 1;
    cam.far = size * 4;
    cam.updateProjectionMatrix();
  }

  start() {
    this.resize();
    this.renderer.setAnimationLoop(() => {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    });
  }

  stop() {
    this.renderer.setAnimationLoop(null);
  }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}

// The board as a standalone model, for 3D export (export/glb.js). File formats have no
// polygon offset, so the painted faces lie exactly on the slab, which drops its own caps.
export async function boardModel(board, { finish, maskColor, parts = true }) {
  const [maps, bottomMaps] = await Promise.all([
    boardMaps(board, finish, maskColor, 'top'),
    board.layers === 2 ? boardMaps(board, finish, maskColor, 'bottom') : null,
  ]);
  const group = boardMesh(board, maps, bottomMaps, maskColor, { solid: true });
  if (parts) group.add(partMeshes(board, partMaterials()));
  return group;
}

export const disposeModel = (root) => disposeTree(root, {});

// ---- board -------------------------------------------------------------

// Maps for one side, in board coordinates (not mirrored): the bottom face's UVs use the
// same mapping, so the art lands where it belongs when seen from below.
async function boardMaps(board, finish, maskColor, side) {
  const k = Math.min(MAX_TEXTURE / board.width, MAX_TEXTURE / board.height, 30); // px per mm
  const size = (s) => [Math.round(board.width * k * s), Math.round(board.height * k * s)];
  const layers = { parts: false, drill: false, shape: false, source: false };
  const base = { mode: 'real', layers, finish, maskColor, forExport: true, side, mirror: false };
  const flat = { substrate: '#000', mask: '#000', tintOpacity: 0 };

  const [color, metal, bump] = await Promise.all([
    rasterize(renderSVG(board, { ...base, pixelSize: size(1) })),
    rasterize(renderSVG(board, { ...base, pixelSize: size(0.5), palette: { ...flat, copper: '#fff', maskOpacity: 1, silk: '#000' } })),
    rasterize(renderSVG(board, { ...base, pixelSize: size(0.5), palette: { ...flat, copper: '#808080', maskOpacity: 0, silk: '#fff' } })),
  ]);

  // Polished exposed metal, satin solder mask.
  const rough = document.createElement('canvas');
  rough.width = metal.width;
  rough.height = metal.height;
  const src = metal.getContext('2d').getImageData(0, 0, metal.width, metal.height);
  for (let i = 0; i < src.data.length; i += 4) {
    const v = Math.round(255 * (0.6 - 0.35 * (src.data[i] / 255)));
    src.data[i] = src.data[i + 1] = src.data[i + 2] = v;
  }
  rough.getContext('2d').putImageData(src, 0, 0);

  const colorTex = new THREE.CanvasTexture(color);
  colorTex.colorSpace = THREE.SRGBColorSpace;
  return {
    color: colorTex,
    metal: new THREE.CanvasTexture(metal),
    rough: new THREE.CanvasTexture(rough),
    bump: new THREE.CanvasTexture(bump),
  };
}

function rasterize(svg) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      c.getContext('2d').drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      resolve(c);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not rasterise board texture'));
    };
    img.src = url;
  });
}

function boardMesh(board, maps, bottomMaps, maskColor, { solid = false } = {}) {
  const { width: W, height: H } = board;
  // An outline can have cut-outs (a PNG's transparent holes): one shape per island.
  const pieces = islands(board.outline);
  const toV = (poly) => poly.map(([x, y]) => new THREE.Vector2(x, -y));
  const shapes = pieces.map(({ outer, holes }) => {
    const shape = new THREE.Shape(toV(outer));
    shape.holes.push(...holes.map((h) => new THREE.Path(toV(h))));
    return shape;
  });
  for (const v of [...board.vias, ...(board.holes ?? [])]) {
    const i = pieces.findIndex(({ outer, holes }) => pointInPolys(v.x, v.y, [outer, ...holes]));
    if (i >= 0) shapes[i].holes.push(new THREE.Path().absarc(v.x, -v.y, v.drill / 2, 0, Math.PI * 2, true));
  }

  const group = new THREE.Group();
  group.name = 'PCB';
  const maskMaterial = () => new THREE.MeshStandardMaterial({ name: 'Solder mask', color: MASK_COLORS[maskColor], roughness: 0.45 });

  // Laminate: bottom solder mask on the caps, FR4 on the edges and hole walls.
  const slabGeo = new THREE.ExtrudeGeometry(shapes, { depth: THICKNESS, bevelEnabled: false, curveSegments: 10 });
  if (solid) slabGeo.groups = slabGeo.groups.filter((g) => g.materialIndex === 1);
  const slab = new THREE.Mesh(slabGeo, [maskMaterial(), new THREE.MeshStandardMaterial({ name: 'FR4', color: '#b3a473', roughness: 0.8 })]);
  slab.name = 'Laminate';
  // Only parts cast shadows: the slab shadowing its own top face (2 µm below) causes acne.
  slab.receiveShadow = true;
  group.add(slab);

  // The surfaces carry the rendered layers; UVs map board mm onto the textures.
  const surface = (name, material, z, down) => {
    const geo = new THREE.ShapeGeometry(shapes, 10);
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / W, 1 + pos.getY(i) / H);
    if (down) faceDown(geo);
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = name;
    mesh.position.z = z;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  const painted = (name, m) =>
    new THREE.MeshStandardMaterial({
      name,
      map: m.color,
      metalnessMap: m.metal,
      metalness: 1,
      roughnessMap: m.rough,
      roughness: 1,
      bumpMap: m.bump,
      bumpScale: 0.6,
      // In the view the faces are drawn over the slab's own, 2 µm away: without an
      // offset the two z-fight into streaks.
      polygonOffset: !solid,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
  const lift = solid ? 0 : 0.002;
  surface('Top', painted('Top layers', maps), THICKNESS + lift, false);
  if (bottomMaps) surface('Bottom', painted('Bottom layers', bottomMaps), -lift, true);
  else if (solid) surface('Bottom', maskMaterial(), 0, true);
  return group;
}

// Turns a flat geometry over to face -Z (reversed winding, normals down), keeping its UVs.
function faceDown(geo) {
  const idx = geo.index.array;
  for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
  const n = geo.attributes.normal;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 0, -1);
}

// ---- parts -------------------------------------------------------------

function partMaterials() {
  const m = {
    epoxy: new THREE.MeshStandardMaterial({ color: '#1b1c1f', roughness: 0.55 }),
    tin: new THREE.MeshStandardMaterial({ color: '#d4d7dc', metalness: 1, roughness: 0.3 }),
    ceramic: new THREE.MeshStandardMaterial({ color: '#b48a58', roughness: 0.65 }),
    resistor: new THREE.MeshStandardMaterial({ color: '#151515', roughness: 0.5 }),
    can: new THREE.MeshStandardMaterial({ color: '#c9cdd2', metalness: 1, roughness: 0.25 }),
  };
  for (const [name, mat] of Object.entries(m)) mat.name = name; // shown in 3D apps after export
  return m;
}

function partMeshes(board, m) {
  const group = new THREE.Group();
  group.name = 'Parts';
  const z0 = THICKNESS + COPPER;
  let part = null; // each part's boxes go in a group named by its reference (U1, R3…)
  // Axis-aligned box from board-coordinate bounds (x0..x1, y0..y1) and height range.
  const box = (x0, y0, x1, y1, zA, zB, mat) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(x1 - x0), Math.abs(y1 - y0), zB - zA), mat);
    mesh.position.set((x0 + x1) / 2, -(y0 + y1) / 2, (zA + zB) / 2);
    mesh.castShadow = true;
    part.add(mesh);
  };

  for (const c of board.components) {
    part = new THREE.Group();
    part.name = c.ref;
    group.add(part);
    const swap = c.rotation % 180 !== 0;
    const bw = swap ? c.body.h : c.body.w;
    const bh = swap ? c.body.w : c.body.h;
    const x0 = c.x - bw / 2, x1 = c.x + bw / 2, y0 = c.y - bh / 2, y1 = c.y + bh / 2;
    const top = z0 + c.body.height;
    const pads = board.pads.filter((pd) => pd.ref === c.ref);

    switch (c.kind) {
      case 'gullwing':
        box(x0, y0, x1, y1, z0 + 0.15, top, m.epoxy);
        for (const pd of pads) {
          if (!pd.dir) continue;
          const [dx, dy] = pd.dir;
          if (dx) {
            const from = c.x + dx * (bw / 2), to = pd.x + dx * pd.w * 0.25, w = pd.h * 0.7;
            box(Math.min(from, to), pd.y - w / 2, Math.max(from, to), pd.y + w / 2, z0, z0 + 0.15, m.tin);
          } else {
            const from = c.y + dy * (bh / 2), to = pd.y + dy * pd.h * 0.25, w = pd.w * 0.7;
            box(pd.x - w / 2, Math.min(from, to), pd.x + w / 2, Math.max(from, to), z0, z0 + 0.15, m.tin);
          }
        }
        break;
      case 'qfn':
        box(x0, y0, x1, y1, z0, top, m.epoxy);
        break;
      case 'resistor':
      case 'capacitor': {
        const bodyMat = c.kind === 'resistor' ? m.resistor : m.ceramic;
        if (bw >= bh) {
          const cap = bw * 0.18;
          box(x0, y0, x0 + cap, y1, z0, top, m.tin);
          box(x0 + cap, y0, x1 - cap, y1, z0, top, bodyMat);
          box(x1 - cap, y0, x1, y1, z0, top, m.tin);
        } else {
          const cap = bh * 0.18;
          box(x0, y0, x1, y0 + cap, z0, top, m.tin);
          box(x0, y0 + cap, x1, y1 - cap, z0, top, bodyMat);
          box(x0, y1 - cap, x1, y1, z0, top, m.tin);
        }
        break;
      }
      case 'crystal':
        box(x0, y0, x1, y1, z0, top, m.can);
        break;
      default:
        box(x0, y0, x1, y1, z0, top, m.epoxy);
    }
  }
  return group;
}

// Frees GPU memory of a replaced board, keeping the shared part materials.
function disposeTree(root, shared) {
  const keep = new Set(Object.values(shared));
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry.dispose();
    for (const mat of [].concat(o.material)) {
      if (keep.has(mat)) continue;
      for (const key of ['map', 'metalnessMap', 'roughnessMap', 'bumpMap']) mat[key]?.dispose();
      mat.dispose();
    }
  });
}
