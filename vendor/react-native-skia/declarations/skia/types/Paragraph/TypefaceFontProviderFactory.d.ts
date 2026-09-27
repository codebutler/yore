import type { SkTypefaceFontProvider } from "./TypefaceFontProvider.js";
export interface TypefaceFontProviderFactory {
    Make(): SkTypefaceFontProvider;
}
