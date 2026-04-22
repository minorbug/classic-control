#!/usr/bin/env node

const { tryAcquire } = require('./lock');
const { runLeader } = require('./leader');
const { runFollower, LeaderDiedError } = require('./follower');

const DEFAULT_LOCK = '/tmp/classic-control.lock';
const DEFAULT_SOCK = '/tmp/classic-control.sock';

function parseArgs(argv) {
  const out = { host: 'localhost', port: 9900, lockPath: DEFAULT_LOCK, sockPath: DEFAULT_SOCK };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--host' && argv[i+1]) out.host = argv[++i];
    else if (a === '--port' && argv[i+1]) out.port = parseInt(argv[++i], 10);
    else if (a === '--lock' && argv[i+1]) out.lockPath = argv[++i];
    else if (a === '--sock' && argv[i+1]) out.sockPath = argv[++i];
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const args = parseArgs(process.argv.slice(2));

  while (true) {
    if (tryAcquire(args.lockPath)) {
      await runLeader(args);
      return;
    }
    try {
      await runFollower({ sockPath: args.sockPath });
      return;
    } catch (e) {
      if (e instanceof LeaderDiedError || e.code === 'ECONNREFUSED' || e.code === 'ENOENT') {
        await sleep(100);
        continue;
      }
      throw e;
    }
  }
}

main().catch((err) => {
  process.stderr.write(`classic-control fatal: ${err.stack || err}\n`);
  process.exit(1);
});
