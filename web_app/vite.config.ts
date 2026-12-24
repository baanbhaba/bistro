import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const LOCAL_DB_PATH = path.resolve(__dirname, 'db', 'bistro.db');

function localDbPlugin(): Plugin {
  return {
    name: 'bistro-local-db',
    configureServer(server) {
      server.middlewares.use('/api/local-db', (req, res, next) => {
        if (req.method === 'GET') {
          if (!fs.existsSync(LOCAL_DB_PATH)) {
            res.statusCode = 404;
            res.end();
            return;
          }
          const data = fs.readFileSync(LOCAL_DB_PATH);
          res.setHeader('Content-Type', 'application/octet-stream');
          res.end(data);
          return;
        }
        if (req.method === 'POST') {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => chunks.push(chunk));
          req.on('end', () => {
            const buf = Buffer.concat(chunks);
            fs.mkdirSync(path.dirname(LOCAL_DB_PATH), { recursive: true });
            const tmp = `${LOCAL_DB_PATH}.tmp`;
            fs.writeFileSync(tmp, buf);
            fs.renameSync(tmp, LOCAL_DB_PATH);
            res.statusCode = 204;
            res.end();
          });
          return;
        }
        next();
      });
    },
  };
}

const pkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')
);

export default defineConfig({
  base: './',
  plugins: [react(), localDbPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version || '1.0.0'),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
