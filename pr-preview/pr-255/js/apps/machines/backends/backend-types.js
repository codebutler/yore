// backend-types.js — the contract every Machines backend implements.
// The manager/index never see emulator specifics; they only call
// catalog() + boot() and use the returned VmHandle.

/** @typedef {Object} Profile
 *  @property {string} id            stable gallery key
 *  @property {string} name          display name
 *  @property {string} description   one-line gallery blurb
 *  @property {string} icon          px-* glyph class
 *  @property {Object} config        backend-private boot config
 */

/** @typedef {Object} VmHandle
 *  @property {() => void} pause
 *  @property {() => void} resume
 *  @property {() => void} reset
 *  @property {() => Promise<Blob>} saveState   snapshot for persistence
 *  @property {() => Promise<void>} destroy     full power-off teardown
 */

/** @typedef {Object} Backend
 *  @property {string} id
 *  @property {string} label
 *  @property {boolean} exclusive   true => only one running instance (acquire emscripten-slot)
 *  @property {() => Profile[]} catalog
 *  @property {(container: HTMLElement, profile: Profile, savedState?: Blob) => Promise<VmHandle>} boot
 */

export {};
