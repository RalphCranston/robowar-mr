import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

const certDir = path.resolve(__dirname, 'certs');
const keyPath = path.join(certDir, 'dev-key.pem');
const certPath = path.join(certDir, 'dev-cert.pem');

export default defineConfig({
  base: './',
  server: {
    host: true,
    port: 5173,
    https: fs.existsSync(keyPath) && fs.existsSync(certPath)
      ? {
          key: fs.readFileSync(keyPath),
          cert: fs.readFileSync(certPath),
        }
      : undefined,
  },
});
