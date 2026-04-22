const net = require('net');
const { Transport } = require('./transport');
const { createMcpServer } = require('./tools');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');

class LeaderDiedError extends Error {
  constructor(msg = 'leader died') { super(msg); this.code = 'LEADER_DIED'; }
}

async function runFollower({ sockPath }) {
  const uds = new Transport(
    () => new Promise((resolve, reject) => {
      const s = net.createConnection(sockPath, () => resolve(s));
      s.once('error', reject);
    }),
    { logName: 'classic-control' }
  );

  await uds.connect();
  process.stderr.write(`classic-control follower: connected to leader at ${sockPath}\n`);

  const server = createMcpServer({ transport: uds });
  await server.connect(new StdioServerTransport());

  const event = await new Promise((resolve) => {
    uds.once('close', () => resolve('leader-died'));
    process.stdin.once('end', () => resolve('stdin-end'));
  });

  uds.destroy();
  try { server.close(); } catch {}

  if (event === 'leader-died') throw new LeaderDiedError();
}

module.exports = { runFollower, LeaderDiedError };
