const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

const TOOLS = [
  {
    name: 'read_file',
    description: 'Read a text file on Mac OS 9 with line numbers. ALWAYS read a file before editing it with edit_file.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'HFS colon-separated path (e.g. "Macintosh HD:Projects:main.c")' },
        offset: { type: 'integer', description: 'Start at this line (0-based). Default 0.' },
        limit: { type: 'integer', description: 'Max lines to return. Default 200.' }
      },
      required: ['path']
    }
  },
  {
    name: 'edit_file',
    description: 'Edit an existing file on Mac OS 9 by search-and-replace. You MUST use this (not write_file) to modify existing files. old_string must appear EXACTLY ONCE. ALWAYS read_file first. Include enough context to make the match unique.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'HFS colon-separated path' },
        old_string: { type: 'string', description: 'Exact text to find (must appear once)' },
        new_string: { type: 'string', description: 'Replacement text' }
      },
      required: ['path', 'old_string', 'new_string']
    }
  },
  {
    name: 'write_file',
    description: 'Create a NEW file on Mac OS 9. For modifying existing files, use edit_file instead.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'HFS colon-separated path' },
        content: { type: 'string', description: 'Complete file contents' }
      },
      required: ['path', 'content']
    }
  },
  {
    name: 'list_files',
    description: 'List files and folders in a directory on Mac OS 9. Returns tab-separated lines: name, type, size.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'HFS colon-separated path to directory' }
      },
      required: ['path']
    }
  },
  {
    name: 'run_applescript',
    description: 'Execute AppleScript on the Mac OS 9 system. Controls any scriptable application: CodeWarrior, ToolServer, HyperCard, Finder, AppleWorks. Use HFS colon paths. Do NOT use display dialog (blocks). End with "return X" to get results.',
    inputSchema: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'AppleScript source code' }
      },
      required: ['script']
    }
  },
  {
    name: 'get_system_info',
    description: 'Get information about the Mac OS 9 system (OS version, available apps, disk names).',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'screenshot',
    description: 'Capture the Mac OS 9 screen. Returns a PNG image. Use this to see what is currently displayed — after building, running apps, or to verify UI state.',
    inputSchema: { type: 'object', properties: {} }
  }
];

async function screenshotToPng(result) {
  const sharp = require('sharp');
  let rawBuf;
  if (result.depth === 8) {
    const clut = result.clut;
    const indexed = result.pixels;
    rawBuf = Buffer.alloc(result.width * result.height * 4);
    for (let y = 0; y < result.height; y++) {
      for (let x = 0; x < result.width; x++) {
        const idx = indexed[y * result.rowBytes + x];
        const cOff = idx * 3;
        const dstOff = (y * result.width + x) * 4;
        rawBuf[dstOff]     = clut[cOff];
        rawBuf[dstOff + 1] = clut[cOff + 1];
        rawBuf[dstOff + 2] = clut[cOff + 2];
        rawBuf[dstOff + 3] = 255;
      }
    }
  } else if (result.depth === 32) {
    const src = result.pixels;
    rawBuf = Buffer.alloc(result.width * result.height * 4);
    for (let y = 0; y < result.height; y++) {
      for (let x = 0; x < result.width; x++) {
        const srcOff = y * result.rowBytes + x * 4;
        const dstOff = (y * result.width + x) * 4;
        rawBuf[dstOff]     = src[srcOff + 1];
        rawBuf[dstOff + 1] = src[srcOff + 2];
        rawBuf[dstOff + 2] = src[srcOff + 3];
        rawBuf[dstOff + 3] = 255;
      }
    }
  } else {
    throw new Error(`unsupported screenshot depth ${result.depth}`);
  }
  return sharp(rawBuf, {
    raw: { width: result.width, height: result.height, channels: 4 }
  }).png().toBuffer();
}

function createMcpServer({ transport }) {
  const server = new Server(
    { name: 'classic-control', version: '0.2.0' },
    { capabilities: { tools: {} } }
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: toolArgs } = request.params;

    if (name === 'screenshot') {
      const result = await transport.sendScreenshot();
      if (result.magic) {
        try {
          const png = await screenshotToPng(result);
          return { content: [{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }] };
        } catch (e) {
          return { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true };
        }
      }
      return { content: [{ type: 'text', text: `Error: ${result.error || 'screenshot failed'}` }], isError: true };
    }

    const resp = await transport.sendJson(name, toolArgs || {});
    if (resp.ok) return { content: [{ type: 'text', text: resp.result }] };
    return { content: [{ type: 'text', text: `Error: ${resp.error}` }], isError: true };
  });
  return server;
}

async function runStdioMcp(transport) {
  const server = createMcpServer({ transport });
  await server.connect(new StdioServerTransport());
}

module.exports = { TOOLS, createMcpServer, runStdioMcp };
