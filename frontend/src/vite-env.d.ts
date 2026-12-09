/// <reference types="vite/client" />

declare const __WEBDESK_IS_EXTENSION__: boolean;
declare const __WEBDESK_APP_VERSION__: string;

declare module '@presets/presets.json' {
  const presets: Record<string, unknown>;
  export default presets;
}
