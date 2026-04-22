const fs = require('fs');

function tryAcquire(lockPath) {
  try {
    const fd = fs.openSync(lockPath, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
    registerCleanup(lockPath);
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    if (holderIsAlive(lockPath)) return false;
    try { fs.unlinkSync(lockPath); } catch (u) { if (u.code !== 'ENOENT') throw u; }
    return tryAcquire(lockPath);
  }
}

function holderIsAlive(lockPath) {
  let pid;
  try {
    pid = parseInt(fs.readFileSync(lockPath, 'utf8').trim(), 10);
  } catch {
    return false;
  }
  if (!pid || Number.isNaN(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== 'ESRCH' ? true : false;
  }
}

function registerCleanup(lockPath) {
  const cleanup = () => { try { fs.unlinkSync(lockPath); } catch {} };
  process.on('exit', cleanup);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => { cleanup(); process.exit(0); });
  }
}

module.exports = { tryAcquire, holderIsAlive };
