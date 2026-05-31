// Endo SES shim. Importing 'ses' installs lockdown/Compartment as globals
// immediately; `harden` is only installed AFTER lockdown() runs. We re-export
// lockdown/Compartment as direct bindings and harden as a call-time delegate
// so it resolves the global that lockdown() installs later.
import "ses";
export const lockdown = globalThis.lockdown;
export const Compartment = globalThis.Compartment;
export const harden = (x) => globalThis.harden(x);
