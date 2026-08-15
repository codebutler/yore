/** Browser extensions missing from TypeScript's standard DOM library. */
export type LegacyAudioWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
};

export interface NavigatorUAData {
  readonly mobile: boolean;
  readonly platform: string;
  readonly brands: { brand: string; version: string }[];
}

export type ClientHintNavigator = Navigator & {
  userAgentData?: NavigatorUAData;
};
