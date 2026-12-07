import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    directory: {
      type: 'string',
      default: resolve(import.meta.dirname, 'fixture'),
    },
    port: { type: 'string', default: '8765' },
  },
});
const root = await realpath(resolve(values.directory));
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Invalid port.');
}
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

async function requestedFile(url) {
  const pathname = decodeURIComponent(
    new URL(url, 'http://localhost').pathname,
  );
  const requested =
    pathname === '/' ? 'grids/revogrid.html' : pathname.slice(1);
  const file = await realpath(resolve(root, requested));
  const child = relative(root, file);
  if (
    !child ||
    child === '..' ||
    child.startsWith(`..${sep}`) ||
    isAbsolute(child)
  ) {
    throw new Error('Path is outside the fixture directory.');
  }
  return file;
}

async function serve(request, response) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' });
    response.end();
    return;
  }
  try {
    const file = await requestedFile(request.url);
    const info = await stat(file);
    if (!info.isFile()) {
      throw new Error('Not a file.');
    }
    response.writeHead(200, {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': 'no-store',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    if (request.method === 'HEAD') {
      response.end();
    } else {
      const stream = createReadStream(file);
      stream.on('error', () => response.destroy());
      response.on('close', () => stream.destroy());
      stream.pipe(response);
    }
  } catch {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Fixture file not found.');
  }
}

const server = createServer(
  (request, response) => void serve(request, response),
);
server.listen(port, '127.0.0.1', () => {
  console.log(
    `CompareGrids fixture: http://127.0.0.1:${port}/grids/revogrid.html`,
  );
});
