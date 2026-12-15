const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { notFound, errorHandler } = require('../src/middlewares/error.middleware');

function requestJson(baseUrl, pathName) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${baseUrl}${pathName}`, { method: 'GET' }, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(data), raw: data });
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('Production error envelope hygiene (NODE_ENV=production)', () => {
  let server;
  let baseUrl;
  let originalNodeEnv;
  let originalConsoleError;

  before(async () => {
    originalNodeEnv = process.env.NODE_ENV;
    originalConsoleError = console.error;
    console.error = () => {};

    const app = express();
    app.get('/api/boom-fs-error', (_req, _res, next) => {
      const err = new Error('ENOENT: no such file or directory, open C:\\Users\\dev\\ClinicBooking\\backend\\src\\secret.json');
      next(err);
    });
    app.use(notFound);
    app.use(errorHandler);

    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    process.env.NODE_ENV = originalNodeEnv;
    console.error = originalConsoleError;
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('omits stack and machine paths on ROUTE_NOT_FOUND when NODE_ENV=production', async () => {
    process.env.NODE_ENV = 'production';
    const res = await requestJson(baseUrl, '/api/non-existent-route-prod-check');

    assert.equal(res.status, 404);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'ROUTE_NOT_FOUND');
    assert.equal('stack' in res.body, false, 'Production 404 response must not expose stack');
    assert.doesNotMatch(res.raw, /[A-Za-z]:\\|\/Users\/|\/home\/|node_modules|backend\/src/i);
  });

  it('masks unexpected 500 error messages, details, and stack when NODE_ENV=production', async () => {
    process.env.NODE_ENV = 'production';
    const res = await requestJson(baseUrl, '/api/boom-fs-error');

    assert.equal(res.status, 500);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'INTERNAL_SERVER_ERROR');
    assert.equal(res.body.message, 'Đã xảy ra lỗi hệ thống nội bộ');
    assert.deepEqual(res.body.error.details, []);
    assert.equal('stack' in res.body, false, 'Production 500 response must not expose stack');
    assert.doesNotMatch(res.raw, /ENOENT|[A-Za-z]:\\|\/Users\/|secret\.json|backend\\src|node_modules/i);
  });
});
