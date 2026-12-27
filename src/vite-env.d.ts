/// <reference types="vite/client" />

interface Window {
  gaziDesktop?: {
    isElectron?: boolean;
    platform?: string;
    setThemeSource?: (mode: 'light' | 'dark' | 'system') => void;
  };
}
