/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Dev only: the headset posts perf logs here (through adb reverse tcp:5173) and they
 * are written to perf-logs/ in this project on the laptop.
 */
function perfLogs(): Plugin {
  return {
    name: 'qforge-perf-logs',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__perf/save', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end();
          return;
        }
        let body = '';
        req.setEncoding('utf8');
        req.on('data', (c: string) => {
          body += c;
          if (body.length > 50_000_000) req.destroy();
        });
        req.on('end', () => {
          try {
            const { stamp, csv, png, summary } = JSON.parse(body) as { stamp: string; csv: string; png: string; summary: string };
            const safe = String(stamp).replace(/[^0-9A-Za-z-]/g, '');
            const dir = join(server.config.root, 'perf-logs');
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, `perf-${safe}.csv`), csv);
            writeFileSync(join(dir, `perf-${safe}.json`), summary);
            const b64 = String(png).replace(/^data:image\/png;base64,/, '');
            writeFileSync(join(dir, `perf-${safe}.png`), Buffer.from(b64, 'base64'));
            server.config.logger.info(`[perf] wrote perf-logs/perf-${safe}.{csv,json,png}`);
            res.statusCode = 200;
            res.end('ok');
          } catch (e) {
            res.statusCode = 400;
            res.end(String(e));
          }
        });
      });
    },
  };
}

/** Dev only: save a demo recording or screenshot posted by the page into media/. */
function mediaSave(): Plugin {
  return {
    name: 'qforge-media-save',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__media/save', (req, res) => {
        const name = new URL(req.url ?? '', 'http://x').searchParams.get('name') ?? '';
        if (req.method !== 'POST' || !/^[\w.-]+\.(webm|png|mp4)$/.test(name)) {
          res.statusCode = 400;
          res.end();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (c: Buffer) => {
          size += c.length;
          if (size > 300_000_000) req.destroy();
          else chunks.push(c);
        });
        req.on('end', () => {
          const dir = join(server.config.root, 'media');
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, name), Buffer.concat(chunks));
          server.config.logger.info(`[media] wrote media/${name}`);
          res.statusCode = 200;
          res.end('ok');
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [perfLogs(), mediaSave()],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 1500, // three.js alone is ~600 kB; served locally over USB
    rollupOptions: {
      input: {
        main: 'index.html',
        assets: 'assets.html',
      },
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
