// 3D model export: the board as the 3D view shows it (painted faces, drill holes, parts)
// as binary glTF (.glb), which Blender, Windows 3D Viewer, online glTF viewers and most
// 3D tools open. glTF is Y-up in metres and the board model is Z-up in mm, so the model is
// turned and scaled on the way out; it is centred, with the board's bottom on the ground.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { boardModel, disposeModel } from '../render/viewer3d.js';

export async function boardGLB(board, { finish, maskColor, parts, name }) {
  const model = await boardModel(board, { finish, maskColor, parts });
  model.position.set(-board.width / 2, board.height / 2, 0);
  const root = new THREE.Group();
  root.name = name;
  root.rotation.x = -Math.PI / 2;
  root.scale.setScalar(0.001);
  root.add(model);
  try {
    return await new GLTFExporter().parseAsync(root, { binary: true });
  } finally {
    disposeModel(model);
  }
}
