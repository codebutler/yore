// The graph never owns device output or encoded-file decoding. Hosts supply
// those capabilities explicitly, outside the vendored DSP implementation.
export async function decodeAudioData() {
  throw new Error('The audio host must supply decodeAudioData');
}
export function evaluateWorkletModule(code, scope) {
  new Function('_s', 'with(_s){return (function(){"use strict";\n' + code + '\n}).call(undefined)}')(scope);
}
export default async function readWorkletModule() {
  throw new Error('The audio host must supply worklet module loading');
}
