export function narrowFonts(): Record<string, string>;
export function useVietnameseFonts(name: string, bytes: Uint8Array, fonts: Record<string, string>): Uint8Array | null;
export function patchLayoutEngineFonts(source: string, fonts?: Record<string, string>): string;
