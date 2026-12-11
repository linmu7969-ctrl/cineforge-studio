// Blender: Z up. glTF/Three.js: Y up. Quaternions use [x, y, z, w].
export const blenderToWebPosition = ([x, y, z]) => [x, z, -y];
export const webToBlenderPosition = ([x, y, z]) => [x, -z, y];
export const blenderToWebQuaternion = ([x, y, z, w]) => [x, z, -y, w];
export const webToBlenderQuaternion = ([x, y, z, w]) => [x, -z, y, w];
export const blenderToWebScale = ([x, y, z]) => [x, z, y];
export const webToBlenderScale = ([x, y, z]) => [x, z, y];

// Blender's glTF exporter applies a local-axis correction to camera nodes.
export const blenderCameraToWebQuaternion = ([x, y, z, w]) => {
  const c = Math.SQRT1_2;
  return [c * (x - w), c * (y + z), c * (z - y), c * (w + x)];
};
export const webCameraToBlenderQuaternion = ([x, y, z, w]) => {
  const c = Math.SQRT1_2;
  return [c * (x + w), c * (y - z), c * (z + y), c * (w - x)];
};
