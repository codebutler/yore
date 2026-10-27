import { configureCoreCodeFont, configureCoreMonoFont } from "../sdk/platform/font-assets.ts";
import { codeFontId, monoFontId } from "../sdk/platform/mono-font-prefs.ts";

configureCoreMonoFont(monoFontId());
configureCoreCodeFont(codeFontId());
