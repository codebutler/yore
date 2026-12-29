// Machines the computer runs itself, for the program that shows them. Null
// where it cannot: there the program has emulators of its own.
export {
  machineHost,
  type MachineDisk,
  type MachineSpec,
  type RunningMachine,
  type MachineWire,
} from "../../platform/machine-host.ts";
