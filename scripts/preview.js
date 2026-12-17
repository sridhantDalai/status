import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { buildConfig } from '../src/config.js';

function parseArgs(argv) {
  const options = { open: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-open') {
      options.open = false;
    } else if (arg === '--port' || arg === '-p') {
      options.port = Number(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      options.port = Number(arg.slice('--port='.length));
    }
  }
  return options;
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '""', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // Non-fatal: user can still open the printed URL manually.
  }
}

function listenWithFallback(server, host, startPort, maxAttempts = 10) {
  return new Promise((resolve, reject) => {
    let attempt = 0;

    function tryPort(port) {
      server.once('error', (err) => {
        if (err.code === 'EADDRINUSE' && attempt < maxAttempts) {
          attempt += 1;
          tryPort(port + 1);
        } else {
          reject(err);
        }
      });

      server.listen(port, host, () => {
        const address = server.address();
        resolve(typeof address === 'object' && address ? address.port : port);
      });
    }

    tryPort(startPort);
  });
}

async function main() {
  const config = buildConfig();
  const args = parseArgs(process.argv.slice(2));
  const rootDir = process.cwd();
  const previewIndex = path.resolve(rootDir, config.paths.previewDir, 'index.html');
  const dataFile = path.resolve(rootDir, config.paths.dataFile);

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      const pathname = reqUrl.pathname;

      if (pathname === '/' || pathname === '/index.html' || pathname === '/preview' || pathname === '/preview/' || pathname === '/preview/index.html') {
        const html = await fs.readFile(previewIndex, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }

      if (pathname === '/data/contributions.json') {
        try {
          const json = await fs.readFile(dataFile, 'utf8');
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(json);
        } catch (err) {
          if (err.code === 'ENOENT') {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'data/contributions.json not found. Run "npm run generate" first.' }));
            return;
          }
          throw err;
        }
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Server error: ${err.message}`);
    }
  });

  const host = config.preview.host;
  const preferredPort = Number.isInteger(args.port) && args.port > 0 ? args.port : config.preview.port;
  const activePort = await listenWithFallback(server, host, preferredPort);
  const url = `http://${host}:${activePort}/`;

  console.log(`Preview server running at ${url}`);
  console.log('Serving simulated contribution calendar from data/contributions.json');
  console.log('Press Ctrl+C to stop.');

  if (args.open) {
    openBrowser(url);
  }
}

main().catch((err) => {
  console.error(`Failed to start preview server: ${err.message}`);
  process.exitCode = 1;
});
