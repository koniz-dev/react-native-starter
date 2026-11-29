/** Serves the exported SPA, including direct links to client-side routes. */
const http = require('http');
const fs = require('fs');
const path = require('path');

const types = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function createWebServer(root) {
  return http.createServer((req, res) => {
    let file;
    try {
      const pathname = decodeURIComponent(
        new URL(req.url, 'http://localhost').pathname
      );
      file = path.resolve(root, `.${pathname}`);
      if (file !== root && !file.startsWith(`${root}${path.sep}`)) {
        res.writeHead(403).end();
        return;
      }
      if (!path.extname(file)) file = path.join(root, 'index.html');
      const data = fs.readFileSync(file);
      res.writeHead(200, {
        'Content-Type': types[path.extname(file)] ?? 'application/octet-stream',
      });
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
}

if (require.main === module) {
  createWebServer(path.resolve('dist/e2e-web')).listen(
    Number(process.argv[2] ?? 4173),
    '127.0.0.1'
  );
}
module.exports = { createWebServer };
