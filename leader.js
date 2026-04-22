const net = require('net');
const fs = require('fs');
const { Transport } = require('./transport');
const { runStdioMcp } = require('./tools');

async function runLeader({ host, port, sockPath }) {
  const tcp = new Transport(
    () => new Promise((resolve, reject) => {
      const s = net.createConnection({ host, port }, () => resolve(s));
      s.once('error', reject);
    }),
    { logName: 'classic-control' }
  );

  try { await tcp.connect(); }
  catch (e) {
    process.stderr.write(`classic-control: cannot connect to ${host}:${port}: ${e.message}\n`);
    process.exit(1);
  }

  tcp.on('close', () => {
    process.stderr.write('classic-control: lost TCP connection to Classic Control helper\n');
  });

  try { fs.unlinkSync(sockPath); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const sockServer = net.createServer((client) => handleClient(client, tcp));
  await new Promise((resolve, reject) => {
    sockServer.once('error', reject);
    sockServer.listen(sockPath, resolve);
  });
  try { fs.chmodSync(sockPath, 0o600); } catch {}

  const shutdown = () => {
    try { sockServer.close(); } catch {}
    try { fs.unlinkSync(sockPath); } catch {}
    tcp.destroy();
  };
  process.on('exit', shutdown);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => { shutdown(); process.exit(0); });
  }

  process.stderr.write(`classic-control leader: TCP→${host}:${port}, Unix socket ${sockPath}\n`);

  await runStdioMcp(tcp);
}

function handleClient(client, tcp) {
  let buf = Buffer.alloc(0);
  let closed = false;
  client.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    drainLines();
  });
  client.on('close', () => { closed = true; });
  client.on('error', () => {});

  async function drainLines() {
    let nl;
    while ((nl = buf.indexOf(0x0A)) >= 0) {
      const line = buf.slice(0, nl).toString('latin1');
      buf = buf.slice(nl + 1);
      await dispatch(line);
      if (closed) return;
    }
  }

  async function dispatch(line) {
    let msg;
    try { msg = JSON.parse(line); }
    catch {
      writeJson({ ok: false, error: 'invalid JSON request' });
      return;
    }
    const origId = msg.id;

    if (msg.tool === 'screenshot') {
      const result = await tcp.sendScreenshotRaw();
      if (closed) return;
      if (result.raw) { try { client.write(result.raw); } catch {} }
      else { writeJson({ id: origId, ok: false, error: result.error || 'screenshot failed' }); }
      return;
    }

    const resp = await tcp.sendJson(msg.tool, msg.params || {});
    if (closed) return;
    resp.id = origId;
    writeJson(resp);
  }

  function writeJson(obj) {
    try { client.write(JSON.stringify(obj) + '\n', 'latin1'); } catch {}
  }
}

module.exports = { runLeader };
