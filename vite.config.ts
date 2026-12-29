import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  envPrefix: 'VITE_OPENAI_BASE_URL',
  plugins: [
    react(), tailwindcss(),
    {
      name: 'gazi-content-security-policy',
      apply: 'build',
      transformIndexHtml() {
        return [{
          tag: 'meta',
          injectTo: 'head-prepend',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: [
              "default-src 'self'",
              "base-uri 'none'",
              "object-src 'none'",
              "frame-src 'none'",
              "form-action 'none'",
              "style-src 'self' 'unsafe-inline'",
              "font-src 'self' data:",
              "img-src 'self' data: blob:",
              "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
            ].join('; '),
          },
        }];
      },
    },
  ],
  server: {
    port: 5173,
    strictPort: true,
  },
});
