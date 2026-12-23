// The language the computer's programs speak and the formats they write in,
// where a host lets them be chosen (Linux). Each is a locale of the C library
// (`de_DE.UTF-8`).

export interface LocaleChoice {
  readonly language: string;
  /** For dates, numbers, money, measures and paper. */
  readonly formats: string;
}

export interface SystemLocale extends LocaleChoice {
  /** This login still has others: programs go by these from the next one on. */
  readonly fromNextLogin: boolean;
}

export interface SystemLocaleHost {
  /** Hears them now and at each change; null while they cannot be read. */
  follow(changed: (locale: SystemLocale | null) => void): () => void;
  /** What there is to choose from. */
  choices(): Promise<readonly string[]>;
  /** Resolves with whether it was done: the user may not allow it. It takes a
   *  while where the language has to be made first. */
  set(choice: LocaleChoice): Promise<boolean>;
}

let current: SystemLocaleHost | null = null;

export function bindSystemLocaleHost(host: SystemLocaleHost): () => void {
  if (current) throw new Error("The system locale host is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export const systemLocaleHost = (): SystemLocaleHost | null => current;
