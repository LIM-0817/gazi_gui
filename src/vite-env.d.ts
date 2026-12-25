/// <reference types="vite/client" />

interface Window {
  gaziDesktop?: {
    isElectron?: boolean;
    platform?: string;
  };
}
