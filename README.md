# Classic Control

MCP server that gives Claude Code (or any MCP client) remote control of a classic Mac OS 9 system.

Classic Control is the host side of a two-part bridge. This node process exposes seven MCP tools — `read_file`, `write_file`, `edit_file`, `list_files`, `run_applescript`, `screenshot`, `get_system_info` — and ships each request over a TCP socket to a small helper app running inside a Mac OS 9 VM (or a real PowerMac on the same LAN). The helper executes the request locally — OSADoScript for AppleScript, HFS calls for file ops, CopyBits for screen capture — and returns the response.

Written so that Claude Code on a 2026 Mac can open CodeWarrior on a 1999 Mac, edit a source file, compile, and read the build errors back.

## Architecture

```
┌────────────────────┐  stdio MCP   ┌──────────────────┐   TCP:9900    ┌─────────────────┐
│ Claude Code        │ ───────────► │ classic-control  │ ────────────► │ Classic Control │
│ (or other MCP CLI) │              │ (this process)   │               │ Agent (OS 9)    │
└────────────────────┘              └──────────────────┘               └─────────────────┘
                                          ▲ leader                         │
                                          │ Unix socket                    │ OSADoScript
                                          │                                │ HFS / CopyBits
                                    ┌─────┴──────┐                         ▼
                                    │ follower   │                   ┌──────────────┐
                                    │ (second    │                   │ Mac OS 9 app │
                                    │  Claude    │                   │ (Finder,     │
                                    │  session)  │                   │  CodeWarrior │
                                    └────────────┘                   │  AppleWorks, │
                                                                     │  ...)        │
                                                                     └──────────────┘
```

When more than one Claude session is open, the first bridge process elected becomes the **leader** (holds the single TCP connection to OS 9) and subsequent spawns become **followers** that multiplex their requests through the leader's Unix socket. This avoids the deadlock that happens when two bridges open parallel TCP connections to a single-threaded OS 9 scriptrunner.

## Requirements

- Node.js 18+
- A Mac OS 9 VM (QEMU, SheepShaver) with port 9900 forwarded to the host, or a real PowerMac on the LAN
- The **Classic Control Agent** helper app running inside that VM — a CodeWarrior-compiled OS 9 app with creator `CwSR`. Sources live in [clawssic](https://github.com/minorbug/clawssic) under `src/` (`script_runner.c`, `sr_file_tools.c`, `sr_screenshot.c`, `tcp_server.c`, `json_lite.c`). See clawssic's README for the CodeWarrior build steps.

For QEMU, the port forward looks like this:

```
qemu-system-ppc -M mac99 ... -netdev user,id=net,hostfwd=tcp::9900-:9900 ...
```

## Install

```sh
git clone https://github.com/minorbug/classic-control.git
cd classic-control
npm install
```

## Wiring it up to Claude Code

Add an entry to your `.mcp.json` (project-level) or `~/.claude/.mcp.json` (user-level):

```json
{
  "mcpServers": {
    "classic-control": {
      "command": "node",
      "args": [
        "/absolute/path/to/classic-control/index.js",
        "--host", "localhost",
        "--port", "9900"
      ]
    }
  }
}
```

Restart Claude Code. The tools appear as `mcp__classic-control__read_file`, `mcp__classic-control__run_applescript`, etc.

## Multi-session behavior

Every Claude Code session spawns its own bridge process. With this bridge:

- First to start acquires `/tmp/classic-control.lock` and becomes the **leader**. It owns the TCP connection to OS 9 and publishes `/tmp/classic-control.sock`.
- Later bridges detect the lock, connect to the Unix socket, and run as **followers**. Their requests are forwarded through the leader's queue to OS 9 and responses routed back.
- If the leader exits, followers notice the socket drop, re-elect, and one promotes itself to leader.

Stale lockfile detection uses `process.kill(pid, 0)` to check if the recorded holder is alive before refusing to acquire.

## CLI flags

```
--host <addr>   host:port of the Classic Control Agent (default: localhost)
--port <port>   TCP port (default: 9900)
--lock <path>   lockfile path (default: /tmp/classic-control.lock)
--sock <path>   Unix socket path (default: /tmp/classic-control.sock)
```

## Related repositories

- [clawssic](https://github.com/minorbug/clawssic) — native OS 9 chat client; also ships the source for the Classic Control Agent helper app
- [certainly](https://github.com/minorbug/certainly) — TLS 1.2/1.3 for OS 9, which Clawssic uses for HTTPS

## Status

Personal side project. It works. There's no authentication on the TCP channel between bridge and agent — both assume loopback or a trusted LAN. Don't expose port 9900 past the host.

## License

MIT — see [LICENSE](LICENSE).
