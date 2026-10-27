// Temporary gaps in the huge-input gate, not permission to swallow errors.
// Exact widget + scenario + budget only; a new designer control inherits none.
// Remove entries as their linked work lands. Past review dates warn; full-file runs reject exemptions that no longer
// reproduce, without breaking unrelated PRs just because a date passed.
export interface HugeInputExemption {
  readonly widget: string;
  readonly cases: readonly string[];
  readonly budget: "shaped" | "nodes";
  readonly issue: number;
  readonly reason: string;
  readonly reviewBy: string;
}
export const HUGE_INPUT_EXEMPTIONS: readonly HugeInputExemption[] = [];
