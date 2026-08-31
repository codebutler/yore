// Retained Select value contract (#950).

export interface RSelectOption {
  readonly value: string;
  readonly label: string;
  readonly trailingIcon?: string;
}

export interface RSelectHeader {
  readonly header: string;
}

export type RSelectEntry = RSelectOption | RSelectHeader;

export function isSelectOption(entry: RSelectEntry): entry is RSelectOption {
  return "value" in entry;
}
