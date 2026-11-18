// Retained Select value contract (#950).

/** One choice of a drop-down list: the value it stands for and the text it
 *  shows. */
export interface SelectOption {
  /** The value the option stands for. */
  readonly value: string;
  /** The text the option shows. */
  readonly label: string;
  /** An icon shown after the label. */
  readonly trailingIcon?: string;
  /** Shown dimmed: still picked like any other, but not what the list
   *  suggests (a binding source that does not fit its row). */
  readonly muted?: boolean;
}

export interface SelectHeader {
  /** A header's text (a row that cannot be picked). */
  readonly header: string;
}

/** One entry of a drop-down list: an option (a value and its label) or a header. */
export type SelectEntry = SelectOption | SelectHeader;

export function isSelectOption(entry: SelectEntry): entry is SelectOption {
  return "value" in entry;
}
