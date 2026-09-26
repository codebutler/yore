// Retained Select value contract (#950).

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly trailingIcon?: string;
}

export interface SelectHeader {
  readonly header: string;
}

export type SelectEntry = SelectOption | SelectHeader;

export function isSelectOption(entry: SelectEntry): entry is SelectOption {
  return "value" in entry;
}
