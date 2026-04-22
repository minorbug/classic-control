const EventEmitter = require('events');

function screenshotStructuredHandler(buf) {
  if (buf.length < 4) return { done: false };
  const magic = buf.toString('ascii', 0, 4);
  if (magic === 'SCRN') {
    if (buf.length < 12) return { done: false };
    const width = buf.readUInt16BE(4);
    const height = buf.readUInt16BE(6);
    const depth = buf.readUInt16BE(8);
    const rowBytes = buf.readUInt16BE(10);
    let payloadStart = 12;
    let clut = null;
    if (depth === 8) {
      if (buf.length < 14) return { done: false };
      const numColors = buf.readUInt16BE(12);
      const clutBytes = numColors * 3;
      if (buf.length < 14 + clutBytes) return { done: false };
      clut = buf.slice(14, 14 + clutBytes);
      payloadStart = 14 + clutBytes;
    }
    const expected = payloadStart + rowBytes * height;
    if (buf.length < expected) return { done: false };
    return {
      done: true, consumed: expected,
      result: { magic: true, width, height, depth, rowBytes, clut,
                pixels: buf.slice(payloadStart, expected) }
    };
  }
  const nl = buf.indexOf(0x0A);
  if (nl < 0) return { done: false };
  const line = buf.slice(0, nl).toString('latin1');
  try { return { done: true, consumed: nl + 1, result: JSON.parse(line) }; }
  catch { return { done: true, consumed: nl + 1, result: { ok: false, error: 'Invalid JSON response' } }; }
}

function screenshotRawHandler(buf) {
  if (buf.length < 4) return { done: false };
  const magic = buf.toString('ascii', 0, 4);
  if (magic === 'SCRN') {
    if (buf.length < 12) return { done: false };
    const height = buf.readUInt16BE(6);
    const depth = buf.readUInt16BE(8);
    const rowBytes = buf.readUInt16BE(10);
    let payloadStart = 12;
    if (depth === 8) {
      if (buf.length < 14) return { done: false };
      const numColors = buf.readUInt16BE(12);
      payloadStart = 14 + numColors * 3;
    }
    const expected = payloadStart + rowBytes * height;
    if (buf.length < expected) return { done: false };
    return { done: true, consumed: expected, result: { raw: buf.slice(0, expected) } };
  }
  const nl = buf.indexOf(0x0A);
  if (nl < 0) return { done: false };
  return { done: true, consumed: nl + 1, result: { raw: buf.slice(0, nl + 1) } };
}

class Transport extends EventEmitter {
  constructor(connectFn, opts = {}) {
    super();
    this.connectFn = connectFn;
    this.logName = opts.logName || 'transport';
    this.socket = null;
    this.reqId = 0;
    this.recvBuf = Buffer.alloc(0);
    this.currentRequest = null;
    this.queue = [];
    this.destroyed = false;
  }

  async connect() {
    if (this.socket) return;
    this.socket = await this.connectFn();
    this.socket.on('data', (chunk) => {
      this.recvBuf = Buffer.concat([this.recvBuf, chunk]);
      this._processBuf();
    });
    this.socket.on('close', () => {
      this.socket = null;
      this._failAll('socket closed');
      this.emit('close');
    });
    this.socket.on('error', (err) => {
      this.emit('socket-error', err);
    });
  }

  _processBuf() {
    while (this.currentRequest) {
      const r = this.currentRequest;
      if (r.mode === 'binary') {
        const out = r.handler(this.recvBuf);
        if (!out.done) return;
        this.recvBuf = this.recvBuf.slice(out.consumed);
        this._finish(out.result);
        continue;
      }
      const nl = this.recvBuf.indexOf(0x0A);
      if (nl < 0) return;
      const line = this.recvBuf.slice(0, nl).toString('latin1');
      this.recvBuf = this.recvBuf.slice(nl + 1);
      let msg;
      try { msg = JSON.parse(line); }
      catch {
        process.stderr.write(`${this.logName}: bad JSON line: ${line.slice(0, 120)}\n`);
        continue;
      }
      if (msg.id && msg.id !== r.id) {
        process.stderr.write(`${this.logName}: id mismatch (got ${msg.id}, expected ${r.id}) — dropping\n`);
        continue;
      }
      this._finish(msg);
    }
  }

  _finish(result) {
    if (!this.currentRequest) return;
    clearTimeout(this.currentRequest.timeout);
    const { resolve } = this.currentRequest;
    this.currentRequest = null;
    resolve(result);
    this._processBuf();
    this._pump();
  }

  _pump() {
    if (this.currentRequest || this.queue.length === 0) return;
    const next = this.queue.shift();
    next();
  }

  _failAll(reason) {
    if (this.currentRequest) {
      clearTimeout(this.currentRequest.timeout);
      const { resolve } = this.currentRequest;
      this.currentRequest = null;
      resolve({ ok: false, error: reason });
    }
    while (this.queue.length) {
      const next = this.queue.shift();
      next();
      if (this.currentRequest) {
        clearTimeout(this.currentRequest.timeout);
        this.currentRequest.resolve({ ok: false, error: reason });
        this.currentRequest = null;
      }
    }
  }

  _enqueue(start) {
    return new Promise((resolve) => {
      this.queue.push(() => start(resolve));
      this._pump();
    });
  }

  async sendJson(tool, params, { timeoutMs = 120000 } = {}) {
    if (!this.socket) await this.connect();
    return this._enqueue((resolve) => {
      const id = `${this.logName}-${++this.reqId}`;
      const timeout = setTimeout(() => {
        if (this.currentRequest && this.currentRequest.id === id) {
          this._finish({ ok: false, error: `Request timed out (${timeoutMs}ms)` });
        }
      }, timeoutMs);
      this.currentRequest = { id, mode: 'json', resolve, timeout };
      this.socket.write(JSON.stringify({ id, tool, params }) + '\n', 'latin1');
    });
  }

  async sendScreenshot({ timeoutMs = 30000 } = {}) {
    return this._sendBinary('screenshot', {}, screenshotStructuredHandler, timeoutMs);
  }

  async sendScreenshotRaw({ timeoutMs = 30000 } = {}) {
    return this._sendBinary('screenshot', {}, screenshotRawHandler, timeoutMs);
  }

  async _sendBinary(tool, params, handler, timeoutMs) {
    if (!this.socket) await this.connect();
    return this._enqueue((resolve) => {
      const id = `${this.logName}-${++this.reqId}`;
      const timeout = setTimeout(() => {
        if (this.currentRequest && this.currentRequest.id === id) {
          this._finish({ ok: false, error: `Request timed out (${timeoutMs}ms)` });
        }
      }, timeoutMs);
      this.currentRequest = { id, mode: 'binary', handler, resolve, timeout };
      this.socket.write(JSON.stringify({ id, tool, params }) + '\n', 'latin1');
    });
  }

  destroy() {
    this.destroyed = true;
    if (this.socket) { try { this.socket.destroy(); } catch {} this.socket = null; }
    this._failAll('transport destroyed');
  }
}

module.exports = { Transport };
