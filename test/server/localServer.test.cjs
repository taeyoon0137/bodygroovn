'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const UPNG = require('upng-js');

const { LIMITS, createServer, validSplitName } = require('../../bundle/server/main');
const { crc32 } = require('../../bundle/server/pngWorker');

function pngChunk(type, data) {
  const name = Buffer.from(type);
  const output = Buffer.alloc(data.length + 12);
  output.writeUInt32BE(data.length, 0);
  name.copy(output, 4);
  data.copy(output, 8);
  output.writeUInt32BE(crc32(Buffer.concat([name, data])), data.length + 8);
  return output;
}

function syntheticPng(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', Buffer.alloc(0)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function fixture(options = {}) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'bodygroovn-server-'));
  const controller = await createServer({ tempRoot: root, ...options });
  const connection = controller.getConnection();
  const request = (pathname, options = {}) => fetch(`http://127.0.0.1:${connection.port}${pathname}`, { ...options, headers: { ...(options.headers || {}), 'X-Bodygroovn-Token': connection.token } });
  return { root, controller, connection, request };
}

test('binds ephemerally, authenticates, rotates tokens, and exposes only allowed routes', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  assert.notEqual(f.connection.port, 24801);
  assert.match(f.connection.token, /^[0-9a-f]{64}$/);
  assert.equal((await fetch(`http://127.0.0.1:${f.connection.port}/ping`)).status, 401);
  assert.equal((await fetch(`http://127.0.0.1:${f.connection.port}/ping`, { headers: { 'X-Bodygroovn-Token': 'é'.repeat(64) } })).status, 401);
  assert.equal((await f.request('/')).status, 404);
  assert.equal((await f.request('/ping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 405);
  assert.equal((await fetch(`http://127.0.0.1:${f.connection.port}/ping`, { method: 'OPTIONS' })).status, 204);
  const oldToken = f.connection.token;
  assert.notEqual(f.controller.rotateToken(), oldToken);
  assert.equal((await f.request('/ping')).status, 401);
});

test('uses the exact server limits and HTTP timeout contract', async (t) => {
  assert.deepEqual(LIMITS, {
    envelope: 32 * 1024,
    encodeFile: 128 * 1024 * 1024,
    typeRead: 8192,
    imageFile: 256 * 1024 * 1024,
    imagePixels: 64 * 1024 * 1024,
    imageDecoded: 1024 * 1024 * 1024,
    splitFile: 64 * 1024 * 1024,
    splitCount: 1000,
    pathBytes: 4096,
    workerQueue: 4,
    workerTimeout: 60 * 1000,
    requestTimeout: 75 * 1000,
  });
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  assert.equal(f.controller.server.requestTimeout, 75 * 1000);
  assert.equal(f.controller.server.keepAliveTimeout, 5 * 1000);
  assert.equal(f.controller.server.headersTimeout, 10 * 1000);
});

test('enforces envelopes, content type, registered roots, and symlink realpaths', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const source = path.join(f.root, 'asset.bin');
  await fs.promises.writeFile(source, 'bodygroovn');
  assert.equal((await f.request('/encode', { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await f.request('/encode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ padding: 'x'.repeat(33000) }) })).status, 413);
  const encoded = await f.request('/encode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: encodeURIComponent(source) }) });
  assert.deepEqual(await encoded.json(), { ok: true, data: { base64: Buffer.from('bodygroovn').toString('base64') } });
  const outside = path.join(path.dirname(f.root), `${path.basename(f.root)}-outside`);
  await fs.promises.writeFile(outside, 'outside');
  t.after(() => fs.promises.rm(outside, { force: true }));
  const link = path.join(f.root, 'escape');
  await fs.promises.symlink(outside, link);
  assert.equal((await f.request('/encode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: encodeURIComponent(link) }) })).status, 403);
  const overlongPath = `/${'a'.repeat(LIMITS.pathBytes)}`;
  const overlongResponse = await f.request('/encode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: encodeURIComponent(overlongPath) }) });
  assert.equal(overlongResponse.status, 400);
  assert.equal((await overlongResponse.json()).error.code, 'INVALID_PATH');
});

test('requires every parsed POST body to be a JSON object', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  for (const body of [null, [], 'path', 1, true]) {
    const response = await f.request('/encode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((await response.json()).error.code, 'INVALID_BODY');
  }
});

test('rejects invalid route field types without coercion', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const pathname = path.join(f.root, 'image.png');
  await fs.promises.writeFile(pathname, syntheticPng(1, 1));
  const post = (route, body) => f.request(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  for (const route of ['/encode', '/getType', '/processImage']) {
    for (const invalidPath of [null, true, 1, [], {}]) {
      const response = await post(route, { path: invalidPath, paletteColors: 0 });
      assert.equal(response.status, 400, `${route}: ${JSON.stringify(invalidPath)}`);
      assert.equal((await response.json()).error.code, 'INVALID_PATH');
    }
  }
  for (const paletteColors of [null, true, false, '0', '32', [], {}]) {
    const response = await post('/processImage', { path: encodeURIComponent(pathname), paletteColors });
    assert.equal(response.status, 400, JSON.stringify(paletteColors));
    assert.equal((await response.json()).error.code, 'INVALID_PALETTE');
  }
  const encodedRoot = encodeURIComponent(f.root);
  for (const [field, value, code] of [
    ['origin', null, 'INVALID_PATH'],
    ['destination', [], 'INVALID_PATH'],
    ['fileName', true, 'INVALID_FILE_NAME'],
    ['time', '1', 'INVALID_TIME'],
    ['time', true, 'INVALID_TIME'],
  ]) {
    const body = { origin: encodedRoot, destination: encodedRoot, fileName: 'animation', time: 1, [field]: value };
    const response = await post('/splitAnimation', body);
    assert.equal(response.status, 400, `${field}: ${JSON.stringify(value)}`);
    assert.equal((await response.json()).error.code, code);
  }
});

test('rejects non-PNG input when palette processing is disabled', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const pathname = path.join(f.root, 'not-an-image.bin');
  await fs.promises.writeFile(pathname, 'not a png');
  const response = await f.request('/processImage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: encodeURIComponent(pathname), paletteColors: 0 }) });
  assert.equal(response.status, 415);
  assert.equal((await response.json()).error.code, 'INVALID_PNG');
});

test('rejects sparse files at the encode and image route limits without reading them', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const encodePath = path.join(f.root, 'oversize-encode.bin');
  const imagePath = path.join(f.root, 'oversize-image.png');
  await fs.promises.truncate(encodePath, LIMITS.encodeFile + 1).catch(async (error) => {
    if (error.code !== 'ENOENT') throw error;
    await fs.promises.writeFile(encodePath, '');
    await fs.promises.truncate(encodePath, LIMITS.encodeFile + 1);
  });
  await fs.promises.writeFile(imagePath, '');
  await fs.promises.truncate(imagePath, LIMITS.imageFile + 1);

  for (const [route, body] of [
    ['/encode', { path: encodeURIComponent(encodePath) }],
    ['/processImage', { path: encodeURIComponent(imagePath), paletteColors: 32 }],
  ]) {
    const response = await f.request(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 413, route);
    assert.equal((await response.json()).error.code, 'FILE_TOO_LARGE');
  }
});

test('validates split basenames without rejecting Unicode or spaces', () => {
  assert.equal(validSplitName('Café animation 01'), true);
  for (const name of ['', '.', '..', 'a/b', 'a\\b', 'bad:name', `bad${String.fromCharCode(0)}name`, `bad${String.fromCharCode(0x85)}name`, `bad${String.fromCharCode(0x9f)}name`, 'x'.repeat(256)]) assert.equal(validSplitName(name), false, JSON.stringify(name));
});

test('rejects a missing split basename instead of treating it as a filename', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const response = await f.request('/splitAnimation', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ origin: encodeURIComponent(f.root), destination: encodeURIComponent(f.root), time: 1 }),
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'INVALID_FILE_NAME');
});

test('writes a Unicode-named split animation inside authorized roots', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const fileName = 'Café animation';
  await fs.promises.writeFile(path.join(f.root, `${fileName}.json`), JSON.stringify({ v: '5.12.0', fr: 30, ip: 0, op: 60, layers: [], assets: [] }));
  const response = await f.request('/splitAnimation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin: encodeURIComponent(f.root), destination: encodeURIComponent(f.root), fileName: encodeURIComponent(fileName), time: 1 }) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data.totalSegments, 0);
  assert.equal(JSON.parse(await fs.promises.readFile(path.join(f.root, `${fileName}.json`), 'utf8')).v, '5.12.0');
});

test('keeps literal percent sequences in split animation basenames', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  for (const fileName of ['progress 100%', 'literal%20name']) {
    await fs.promises.writeFile(path.join(f.root, `${fileName}.json`), JSON.stringify({ v: '5.12.0', fr: 30, ip: 0, op: 60, layers: [], assets: [] }));
    const response = await f.request('/splitAnimation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin: encodeURIComponent(f.root), destination: encodeURIComponent(f.root), fileName: encodeURIComponent(fileName), time: 1 }) });
    assert.equal(response.status, 200, fileName);
    assert.equal(JSON.parse(await fs.promises.readFile(path.join(f.root, `${fileName}.json`), 'utf8')).v, '5.12.0');
  }
});

test('rejects split source and output symlink escapes without modifying outside files', async (t) => {
  const f = await fixture();
  const outsideRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'bodygroovn-split-outside-'));
  t.after(async () => { await f.controller.close(); await Promise.all([f.root, outsideRoot].map((item) => fs.promises.rm(item, { recursive: true, force: true }))); });
  const origin = path.join(f.root, 'origin');
  const destination = path.join(f.root, 'destination');
  await Promise.all([fs.promises.mkdir(origin), fs.promises.mkdir(destination)]);
  const outsideSource = path.join(outsideRoot, 'source.json');
  const animation = JSON.stringify({ v: '5.12.0', fr: 30, ip: 0, op: 60, layers: [], assets: [] });
  await fs.promises.writeFile(outsideSource, animation);
  await fs.promises.symlink(outsideSource, path.join(origin, 'source-escape.json'));
  const sourceResponse = await f.request('/splitAnimation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin: encodeURIComponent(origin), destination: encodeURIComponent(destination), fileName: encodeURIComponent('source-escape'), time: 1 }) });
  assert.equal(sourceResponse.status, 403);
  assert.equal((await sourceResponse.json()).error.code, 'PATH_FORBIDDEN');

  const outsideOutput = path.join(outsideRoot, 'output.json');
  await fs.promises.writeFile(outsideOutput, 'outside remains unchanged');
  await fs.promises.writeFile(path.join(origin, 'output-escape.json'), animation);
  await fs.promises.symlink(outsideOutput, path.join(destination, 'output-escape.json'));
  const outputResponse = await f.request('/splitAnimation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin: encodeURIComponent(origin), destination: encodeURIComponent(destination), fileName: encodeURIComponent('output-escape'), time: 1 }) });
  assert.equal(outputResponse.status, 403);
  assert.equal((await outputResponse.json()).error.code, 'PATH_FORBIDDEN');
  assert.equal(await fs.promises.readFile(outsideOutput, 'utf8'), 'outside remains unchanged');
  assert.deepEqual((await fs.promises.readdir(destination)).filter((name) => name.endsWith('.tmp')), []);
});

test('rejects invalid timing and excessive split counts before segmentation', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const requestSplit = async (fileName, animation, time) => {
    await fs.promises.writeFile(path.join(f.root, `${fileName}.json`), JSON.stringify(animation));
    return f.request('/splitAnimation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin: encodeURIComponent(f.root), destination: encodeURIComponent(f.root), fileName: encodeURIComponent(fileName), time }) });
  };
  for (const [fileName, animation] of [
    ['zero-frame-rate', { fr: 0, ip: 0, op: 60, layers: [], assets: [] }],
    ['invalid-in-point', { fr: 30, ip: null, op: 60, layers: [], assets: [] }],
    ['reversed-range', { fr: 30, ip: 60, op: 30, layers: [], assets: [] }],
  ]) {
    const response = await requestSplit(fileName, animation, 1);
    assert.equal(response.status, 422, fileName);
    assert.equal((await response.json()).error.code, 'INVALID_ANIMATION');
  }
  const excessive = await requestSplit('excessive', { fr: 60, ip: 0, op: 120, layers: [], assets: [] }, 0.00001);
  assert.equal(excessive.status, 413);
  assert.equal((await excessive.json()).error.code, 'TOO_MANY_SEGMENTS');
});

test('replaces rather than accumulates the current export destination', async (t) => {
  const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'bodygroovn-temp-'));
  const first = await fs.promises.mkdtemp(path.join(path.dirname(tempRoot), 'bodygroovn-export-a-'));
  const second = await fs.promises.mkdtemp(path.join(path.dirname(tempRoot), 'bodygroovn-export-b-'));
  await fs.promises.writeFile(path.join(first, 'first.bin'), 'first');
  await fs.promises.writeFile(path.join(second, 'second.bin'), 'second');
  const controller = await createServer({ tempRoot });
  t.after(async () => { await controller.close(); await Promise.all([tempRoot, first, second].map((item) => fs.promises.rm(item, { recursive: true, force: true }))); });
  const connection = controller.getConnection();
  const encode = (pathname) => fetch(`http://127.0.0.1:${connection.port}/encode`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bodygroovn-Token': connection.token }, body: JSON.stringify({ path: encodeURIComponent(pathname) }) });
  await controller.setExportDestination(path.join(first, 'animation.json'));
  assert.equal((await encode(path.join(first, 'first.bin'))).status, 200);
  await controller.setExportDestination(path.join(second, 'animation.json'));
  assert.equal((await encode(path.join(first, 'first.bin'))).status, 403);
  assert.equal((await encode(path.join(second, 'second.bin'))).status, 200);
});

test('accepts raw temp and export paths containing percent characters', async (t) => {
  const parent = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'bodygroovn-percent-'));
  const tempRoot = path.join(parent, 'temp%root');
  const exportRoot = path.join(parent, 'export%20literal');
  await Promise.all([
    fs.promises.mkdir(tempRoot),
    fs.promises.mkdir(exportRoot),
  ]);
  const controller = await createServer({ tempRoot });
  t.after(async () => { await controller.close(); await fs.promises.rm(parent, { recursive: true, force: true }); });
  assert.equal(await controller.setExportDestination(path.join(exportRoot, 'animation.json')), await fs.promises.realpath(exportRoot));
});

test('processes a static PNG through the worker and keeps PNG output', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const rgba = new Uint8Array(64 * 64 * 4);
  for (let index = 0; index < rgba.length; index += 4) {
    rgba[index] = (index / 4) % 256;
    rgba[index + 1] = Math.floor(index / 256) % 256;
    rgba[index + 2] = (index / 8) % 256;
    rgba[index + 3] = 255;
  }
  const pathname = path.join(f.root, 'gradient.png');
  await fs.promises.writeFile(pathname, Buffer.from(UPNG.encode([rgba.buffer], 64, 64, 0)));
  const response = await f.request('/processImage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: encodeURIComponent(pathname), paletteColors: 32 }) });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.data.extension, 'png');
  assert.deepEqual(payload.data.warnings, []);
  assert.equal((await fs.promises.readFile(pathname)).subarray(1, 4).toString('ascii'), 'PNG');
});

test('maps corrupt PNG data, CRC, and decoded image overflow to their route errors', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const corruptDataPath = path.join(f.root, 'corrupt-data.png');
  await fs.promises.writeFile(corruptDataPath, syntheticPng(1, 1));
  const corruptPath = path.join(f.root, 'corrupt.png');
  const corrupt = syntheticPng(1, 1);
  corrupt[corrupt.length - 1] ^= 1;
  await fs.promises.writeFile(corruptPath, corrupt);
  const oversizedPath = path.join(f.root, 'decoded-too-large.png');
  await fs.promises.writeFile(oversizedPath, syntheticPng(100000, 100000));

  for (const [pathname, status, code] of [
    [corruptDataPath, 422, 'INVALID_PNG_DATA'],
    [corruptPath, 422, 'INVALID_PNG_CRC'],
    [oversizedPath, 413, 'IMAGE_TOO_LARGE'],
  ]) {
    const response = await f.request('/processImage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: encodeURIComponent(pathname), paletteColors: 32 }) });
    assert.equal(response.status, status, pathname);
    assert.equal((await response.json()).error.code, code);
  }
});

test('limits the single-worker queue and times out stalled work', async (t) => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'bodygroovn-queue-'));
  const workerPath = path.join(root, 'stall.cjs');
  const imagePath = path.join(root, 'image.png');
  await fs.promises.writeFile(workerPath, "'use strict'; setInterval(function () {}, 1000);\n");
  await fs.promises.writeFile(imagePath, 'placeholder');
  const controller = await createServer({ tempRoot: root, workerPath, workerTimeout: 1000 });
  t.after(async () => { await controller.close(); await fs.promises.rm(root, { recursive: true, force: true }); });
  const connection = controller.getConnection();
  const send = () => fetch(`http://127.0.0.1:${connection.port}/processImage`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bodygroovn-Token': connection.token }, body: JSON.stringify({ path: encodeURIComponent(imagePath), paletteColors: 32 }) });
  const requests = [send(), send(), send(), send(), send(), send()];
  const statuses = await Promise.all(requests.map(async request => (await request).status));
  assert.equal(statuses.filter(status => status === 429).length, 1);
  assert.equal(statuses.filter(status => status === 504).length, 5);
});

test('returns explicit 400, 422, and 500 statuses', async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const imagePath = path.join(f.root, 'image.png');
  await fs.promises.writeFile(imagePath, 'placeholder');
  assert.equal((await f.request('/processImage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: encodeURIComponent(imagePath), paletteColors: 12 }) })).status, 400);
  assert.equal((await f.request('/encode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
  const invalidAnimation = path.join(f.root, 'broken.json');
  await fs.promises.writeFile(invalidAnimation, '{');
  assert.equal((await f.request('/splitAnimation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ origin: encodeURIComponent(f.root), destination: encodeURIComponent(f.root), fileName: 'broken', time: 1 }) })).status, 422);

  const crashingWorker = path.join(f.root, 'crash.cjs');
  await fs.promises.writeFile(crashingWorker, "throw new Error('worker crash');\n");
  await fs.promises.writeFile(imagePath, 'placeholder');
  const failed = await createServer({ tempRoot: f.root, workerPath: crashingWorker });
  t.after(() => failed.close());
  const failedConnection = failed.getConnection();
  const failedResponse = await fetch(`http://127.0.0.1:${failedConnection.port}/processImage`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bodygroovn-Token': failedConnection.token }, body: JSON.stringify({ path: encodeURIComponent(imagePath), paletteColors: 32 }) });
  assert.equal(failedResponse.status, 500);
});

test('reads at most 8192 bytes for type detection without an encode-size ceiling and accepts every palette value', async (t) => {
  let detectedLength = 0;
  const f = await fixture({ fileTypeDetector: async (buffer) => { detectedLength = buffer.length; return { ext: 'test', mime: 'application/x-test' }; } });
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const pathname = path.join(f.root, 'large.bin');
  await fs.promises.writeFile(pathname, Buffer.alloc(20000));
  await fs.promises.truncate(pathname, LIMITS.encodeFile + 1);
  const typeResponse = await f.request('/getType', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: encodeURIComponent(pathname) }) });
  assert.equal(typeResponse.status, 200);
  assert.equal(detectedLength, 8192);

  const echoWorker = path.join(f.root, 'echo.cjs');
  await fs.promises.writeFile(echoWorker, "const { parentPort, workerData } = require('worker_threads'); parentPort.postMessage({ ok: true, data: { changed: false, path: workerData.pathname, extension: 'png', warnings: [] } });\n");
  const palettePath = path.join(f.root, 'palette.png');
  await fs.promises.writeFile(palettePath, syntheticPng(1, 1));
  const palettes = await createServer({ tempRoot: f.root, workerPath: echoWorker });
  t.after(() => palettes.close());
  const connection = palettes.getConnection();
  for (const paletteColors of [0, 32, 64, 128, 256]) {
    const response = await fetch(`http://127.0.0.1:${connection.port}/processImage`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bodygroovn-Token': connection.token }, body: JSON.stringify({ path: encodeURIComponent(palettePath), paletteColors }) });
    assert.equal(response.status, 200, paletteColors);
  }
});

test('detects ASF files with an object too small to hold its header without hanging', { timeout: 10000 }, async (t) => {
  const f = await fixture();
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const pathname = path.join(f.root, 'media.wmv');
  const asf = (...objects) => Buffer.concat([Buffer.from('3026b2758e66cf11a6d900aa0062ce6c', 'hex'), Buffer.alloc(14), ...objects, Buffer.alloc(64)]);
  const object = (id, size, body = '') => { const header = Buffer.alloc(24); header.write(id, 'hex'); header.writeBigUInt64LE(BigInt(size), 16); return Buffer.concat([header, Buffer.from(body, 'hex')]); };
  const video = object('9107dcb7b7a9cf118ee600c00c205365', 40, 'c0ef19bc4d5bcf11a8fd00805f5c442b');
  const padding = object('74d40618dfca0945a4ba9aabcb96aae8', 24);
  const id3 = (length) => Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, length >> 7, length & 0x7f]), Buffer.alloc(length)]);
  const generic = 'application/vnd.ms-asf';
  // The zero-size cases must not reach file-type, so a regression would block this process.
  for (const [name, content, mime] of [
    ['zero size', asf(object('00', 0)), generic],
    ['zero size after a valid object', asf(padding, object('00', 0)), generic],
    ['zero size after an ID3 tag', Buffer.concat([id3(0), asf(object('00', 0))]), generic],
    ['zero size after two ID3 tags', Buffer.concat([id3(200), id3(5), asf(object('00', 0))]), generic],
    ['valid video after an ID3 tag', Buffer.concat([id3(200), asf(video)]), 'video/x-ms-asf'],
    ['size below the header', asf(object('00', 23)), generic],
    ['valid video', asf(video), 'video/x-ms-asf'],
    ['valid video after another object', asf(padding, video), 'video/x-ms-asf'],
    ['object larger than the file', asf(object('00', 2 ** 40)), generic],
    ['truncated', asf().subarray(0, 32), generic],
  ]) {
    await fs.promises.writeFile(pathname, content);
    const response = await f.request('/getType', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: encodeURIComponent(pathname) }) });
    assert.equal(response.status, 200, name);
    assert.deepEqual((await response.json()).data.fileType, { ext: 'asf', mime }, name);
  }
  assert.equal((await f.request('/ping')).status, 200);
});

test('answers 408 when the request body stops and 504 when the work takes too long', { timeout: 10000 }, async (t) => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'bodygroovn-timeout-'));
  const workerPath = path.join(root, 'stall.cjs');
  const imagePath = path.join(root, 'image.png');
  await fs.promises.writeFile(workerPath, "'use strict'; setInterval(function () {}, 1000);\n");
  await fs.promises.writeFile(imagePath, 'placeholder');
  const controller = await createServer({ tempRoot: root, workerPath, requestTimeout: 100 });
  t.after(async () => { await controller.close(); await fs.promises.rm(root, { recursive: true, force: true }); });
  const { port, token } = controller.getConnection();
  const send = (pathname, headers, body, end) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path: pathname, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bodygroovn-Token': token, ...headers } }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, code: JSON.parse(text).error.code }));
    });
    request.on('error', reject);
    request.write(body);
    if (end) request.end();
  });
  assert.deepEqual(await send('/encode', { 'Content-Length': 100 }, '{', false), { status: 408, code: 'REQUEST_TIMEOUT' });
  assert.deepEqual(await send('/processImage', {}, JSON.stringify({ path: encodeURIComponent(imagePath), paletteColors: 32 }), true), { status: 504, code: 'REQUEST_TIMEOUT' });
});

test('closes the connection when the client stops reading a response', { timeout: 30000 }, async (t) => {
  const f = await fixture({ requestTimeout: 3000 });
  t.after(async () => { await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const pathname = path.join(f.root, 'large.bin');
  await fs.promises.writeFile(pathname, Buffer.alloc(32 * 1024 * 1024));
  const closed = new Promise((resolve) => { f.controller.server.once('connection', (socket) => socket.once('close', resolve)); });
  const request = http.request({ hostname: '127.0.0.1', port: f.connection.port, path: '/encode', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Bodygroovn-Token': f.connection.token } });
  t.after(() => request.destroy());
  const response = new Promise((resolve, reject) => { request.once('response', resolve); request.on('error', reject); });
  request.end(JSON.stringify({ path: encodeURIComponent(pathname) }));
  const stalled = await response;
  stalled.on('error', () => { /* The server drops this response on purpose. */ });
  assert.equal(stalled.statusCode, 200);
  await closed;
});

test('starts no image worker after the server has closed', { timeout: 10000 }, async (t) => {
  const f = await fixture({ requestTimeout: 100, workerTimeout: 1000 });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  t.after(async () => { release(); await f.controller.close(); await fs.promises.rm(f.root, { recursive: true, force: true }); });
  const imagePath = path.join(f.root, 'image.png');
  await fs.promises.writeFile(imagePath, 'placeholder');
  let workers = 0;
  const countWorker = () => { workers += 1; };
  process.on('worker', countWorker);
  t.after(() => process.off('worker', countWorker));
  // Hold the path check until the request has timed out and the server has closed.
  const realpath = fs.promises.realpath;
  const pathCheck = t.mock.method(fs.promises, 'realpath', async (...args) => { await held; return realpath(...args); });
  const response = await f.request('/processImage', { method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close' }, body: JSON.stringify({ path: encodeURIComponent(imagePath), paletteColors: 32 }) });
  assert.equal(response.status, 504);
  assert.ok(pathCheck.mock.callCount() > 0);
  await response.arrayBuffer();
  await f.controller.close();
  release();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(workers, 0);
});
