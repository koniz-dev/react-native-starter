/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { get, type Server, type IncomingHttpHeaders } from 'http';
import type { AddressInfo } from 'net';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createWebServer } = require('../../scripts/e2e/web/server.js') as {
  createWebServer(root: string): Server;
};

let directory: string;
let server: Server;
let baseURL: string;
function request(url: string) {
  return new Promise<{
    status?: number;
    headers: IncomingHttpHeaders;
    body: string;
  }>((resolve, reject) => {
    get(url, response => {
      let body = '';
      response.on('data', chunk => {
        body += String(chunk);
      });
      response.on('end', () =>
        resolve({
          status: response.statusCode,
          headers: response.headers,
          body,
        })
      );
      response.on('error', reject);
    }).on('error', reject);
  });
}
beforeAll(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'web-export-'));
  fs.writeFileSync(
    path.join(directory, 'index.html'),
    '<title>Exported app</title>'
  );
  fs.writeFileSync(path.join(directory, 'bundle.js'), 'window.loaded = true;');
  server = createWebServer(directory);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close(error => (error ? reject(error) : resolve()))
  );
  fs.rmSync(directory, { recursive: true, force: true });
});
it('serves the exported app for direct client-side links', async () => {
  const response = await request(`${baseURL}/profile`);
  expect(response.status).toBe(200);
  expect(response.headers['content-type']).toBe('text/html');
  expect(response.body).toContain('Exported app');
});
it('serves assets with their content type and does not mask missing assets', async () => {
  const response = await request(`${baseURL}/bundle.js`);
  expect(response.headers['content-type']).toBe('application/javascript');
  expect(response.body).toContain('loaded');
  expect((await request(`${baseURL}/missing.js`)).status).toBe(404);
});
it('refuses paths escaping the export and malformed encodings', async () => {
  expect((await request(`${baseURL}/..%2fprivate.txt`)).status).toBe(403);
  expect((await request(`${baseURL}/bad%zz`)).status).toBe(404);
});
