// Random retro-PC hostnames for the net-fs layer. The hostname is what
// other peers see for this machine in the /Network folder.
//
// Format: <model>-<4hex>  e.g. "PowerMac-A3F1". ~65k suffixes × dozens
// of models is overkill for collision avoidance in practice — the suffix
// alone is fine, the model is just flavor.

const MODELS = [
  'PowerMac', 'Pentium', 'Amiga', 'ThinkPad', 'iMac',
  'Atari', 'Performa', 'Tandy', 'PowerBook', 'Quadra',
  'IIgs', 'Compaq', 'Gateway', 'Cyrix', 'AppleII',
];

function hex4() {
  const buf = new Uint8Array(2);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function randomHostname() {
  const model = MODELS[Math.floor(Math.random() * MODELS.length)];
  return model + '-' + hex4();
}
