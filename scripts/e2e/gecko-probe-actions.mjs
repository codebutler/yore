// Composited dialogs can enter the AX tree before their opening/closing
// transition makes them hit-testable. Keep the driver's normal occlusion guard;
// never inject focus, bypass hit testing, or force a paint to make a test pass.
/** @template T
 * @param {(args:string[])=>T} command
 * @param {string[]} args
 * @param {Record<string,unknown>&{hostActionWaits?:{args:string[],waits:number}[]}} report
 * @returns {T}
 */
export function hostAction(command, args, report) {
  const deadline = Date.now() + 5000;
  let waits = 0;
  for (;;) {
    try {
      const result = command(args);
      if (waits) (report.hostActionWaits ??= []).push({ args, waits });
      return result;
    } catch (error) {
      if (!String(error).includes("is covered by") || Date.now() >= deadline) throw error;
      waits++;
      command(["wait", "100"]);
    }
  }
}
