// Which copy of the app this device is running: the moment it was built
// (set by vite.config.ts). 'dev' when not built.
declare const __APP_VERSION__: string | undefined;

export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
