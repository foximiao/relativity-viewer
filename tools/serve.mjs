// tools/serve.mjs — zero-dependency static file server for local development.
//
//   node tools/serve.mjs            # http://127.0.0.1:8123/
//   node tools/serve.mjs 9000       # custom port
//   node tools/serve.mjs --port 9000
//
// Binds to 127.0.0.1 only, never sets a cache header, and refuses to serve
// anything outside the repository root.

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = '127.0.0.1';
const DEFAULT_PORT = 8123;

// Escaped here rather than inline so this file stays free of backslash literals.
const BACKSLASH = String.fromCharCode(92);
const NUL = String.fromCharCode(0);
const NL = String.fromCharCode(10);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

function parsePort(argv) {
  const positional = argv.filter((a) => !a.startsWith('--'));
  const flagIndex = argv.indexOf('--port');
  const raw = flagIndex >= 0 && argv[flagIndex + 1] !== undefined
    ? argv[flagIndex + 1]
    : positional[0];

  if (raw === undefined) return DEFAULT_PORT;

  // Accept "8123", "8123/", "http://127.0.0.1:8123/" — take the last :segment.
  const digits = String(raw).split(':').pop().replace(/[^0-9]/g, '');
  const port = Number.parseInt(digits, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('Invalid port "' + raw + '". Falling back to ' + DEFAULT_PORT + '.');
    return DEFAULT_PORT;
  }
  return port;
}

/**
 * Map a request path to a real file inside ROOT.
 * Returns { ok: true, file, stat } or { ok: false, status }.
 */
async function resolveRequestPath(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return { ok: false, status: 400 }; // malformed percent-encoding
  }
  if (decoded.includes(NUL)) return { ok: false, status: 400 };

  // Split on both separators, drop empties and ".", and reject any "..".
  const segments = decoded
    .split('/')
    .flatMap((part) => part.split(BACKSLASH))
    .filter((s) => s.length > 0 && s !== '.');
  if (segments.some((s) => s === '..')) return { ok: false, status: 403 };

  const file = path.resolve(ROOT, segments.join(path.sep) || '.');
  const rootWithSep = ROOT.endsWith(path.sep) ? ROOT : ROOT + path.sep;
  if (file !== ROOT && !file.startsWith(rootWithSep)) return { ok: false, status: 403 };

  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    return { ok: false, status: 404 };
  }

  if (stat.isDirectory()) {
    // Directory index -> index.html, with a redirect so relative URLs resolve.
    if (!urlPath.endsWith('/')) return { ok: false, status: 301 };
    const index = path.join(file, 'index.html');
    try {
      const indexStat = await fsp.stat(index);
      if (indexStat.isFile()) return { ok: true, file: index, stat: indexStat };
    } catch { /* fall through to 404 */ }
    return { ok: false, status: 404 };
  }

  if (!stat.isFile()) return { ok: false, status: 404 };
  return { ok: true, file, stat };
}

function baseHeaders(extra = {}) {
  return {
    // No caching, ever: this is a dev server and stale modules waste hours.
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  };
}

function sendError(res, status, method) {
  const body = String(status) + ' ' + (http.STATUS_CODES[status] ?? 'Error') + NL;
  res.writeHead(status, baseHeaders({
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  }));
  res.end(method === 'HEAD' ? undefined : body);
}

const server = http.createServer(async (req, res) => {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, baseHeaders({
      Allow: 'GET, HEAD',
      'Content-Type': 'text/plain; charset=utf-8',
    }));
    res.end('405 Method Not Allowed' + NL);
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://' + HOST).pathname);
  } catch {
    sendError(res, 400, method);
    return;
  }
  // The URL parser already resolves most dot segments; resolveRequestPath does
  // the authoritative containment check after decoding.
  pathname = pathname.split(BACKSLASH).join('/');

  const resolved = await resolveRequestPath(pathname);

  if (!resolved.ok) {
    if (resolved.status === 301) {
      // Directory without a trailing slash: redirect so relative imports work.
      const location = pathname + '/';
      res.writeHead(301, baseHeaders({
        Location: location,
        'Content-Type': 'text/plain; charset=utf-8',
      }));
      res.end(method === 'HEAD' ? undefined : '301 Moved Permanently -> ' + location + NL);
      return;
    }
    sendError(res, resolved.status, method);
    return;
  }

  const { file, stat } = resolved;
  const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';

  res.writeHead(200, baseHeaders({
    'Content-Type': type,
    'Content-Length': stat.size,
    'Last-Modified': stat.mtime.toUTCString(),
  }));

  if (method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(file);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
});

const port = parsePort(process.argv.slice(2));

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('Port ' + port + ' is already in use. Try: node tools/serve.mjs ' + (port + 1));
  } else {
    console.error('Server error: ' + err.message);
  }
  process.exitCode = 1;
});

server.listen(port, HOST, () => {
  console.log('relativity-viewer dev server');
  console.log('  root : ' + ROOT);
  console.log('  url  : http://' + HOST + ':' + port + '/');
  console.log('  stop : Ctrl+C');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
    // Do not hang on keep-alive sockets.
    setTimeout(() => process.exit(0), 500).unref();
  });
}
