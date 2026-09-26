// Peak memory of each e2e scenario, in MB, for run-parallel's memory budget:
// the anonymous RSS of the scenario's whole process tree (node script plus
// browser), measured on an arm64 noble replica and rounded up. run-parallel
// prints every job's measured peak and names any job that outgrows its number
// here; raise it then.
//
// These live beside the scripts, not in e2e.yml, because `pull_request_target`
// runs the DEFAULT branch's workflow file for every PR (whatever the PR's
// base), while the scripts come from the PR head. Numbers in the workflow
// only reached a PR once they landed on main (#1132 ran every job at the
// default estimate).
//
// A label not listed gets run-parallel's DEFAULT_JOB_MB.
export const MEMORY_ESTIMATES_MB = {
  // QEMU: a 512 MB guest plus a 500 MB TB cache (measured 1.8–2.0 GB).
  "qemu-vnet": 2200,
  "qemu-audio": 2300,
  // v86 (measured 0.7–1.0 GB).
  "guest-services": 1000,
  "v86-mouse-abs": 1000,
  "v86-clipboard": 1100,
  "v86-vsock": 1000,
  "v86-audio": 600,
  // TinyEMU (measured ~0.7 GB).
  "tinyemu-ctl": 800,
  "tinyemu-9p": 800,
  // Browser-only vnet scenarios.
  "keyed-prefix-slaac": 400,
  "keyed-lan-cross-pc": 700,
};
