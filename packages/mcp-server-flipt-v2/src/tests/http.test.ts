import { createServer as createHttpServer, request, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { createHttpApp, startHttpServer } from '../http';
import { createServer, startServer } from '../index';
import { FliptClientV2 } from '../services/fliptClientV2';

// Stands in for Flipt and records the requests it gets.
const fliptRequests: { method?: string; url?: string }[] = [];
const flipt = createHttpServer((req, res) => {
  fliptRequests.push({ method: req.method, url: req.url });
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ environments: [{ key: 'development' }] }));
});

let mcp: Server;
let mcpUrl: string;

function listen(server: Server): Promise<string> {
  return new Promise(resolve =>
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    )
  );
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${mcpUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function callTool(id: number, name: string, args: Record<string, unknown> = {}) {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } };
}

describe('Streamable HTTP transport', () => {
  const env = { ...process.env };

  beforeAll(async () => {
    process.env.FLIPT_URL = await listen(flipt);
    const fliptClient = new FliptClientV2();
    mcp = createHttpServer(createHttpApp(() => createServer(fliptClient), { host: '127.0.0.1' }));
    mcpUrl = await listen(mcp);
  });

  afterAll(() => {
    mcp.close();
    flipt.close();
    process.env = env;
  });

  beforeEach(() => {
    fliptRequests.length = 0;
  });

  it('initializes without a session', async () => {
    const res = await post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '0' },
      },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('mcp-session-id')).toBeNull();
    const { result } = await res.json();
    expect(result.serverInfo.name).toBe('Flipt v2 MCP Server');
  });

  it('lists the tools', async () => {
    const res = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

    const { result } = await res.json();
    const names = result.tools.map((tool: { name: string }) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['list_flags', 'toggle_flag']));
  });

  it('calls Flipt', async () => {
    const res = await post(callTool(1, 'list_environments'));

    const { result } = await res.json();
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain('development');
    expect(fliptRequests).toEqual([{ method: 'GET', url: '/api/v2/environments' }]);
  });

  it('serves concurrent requests independently', async () => {
    const ids = [1, 2, 3, 4, 5];
    const responses = await Promise.all(ids.map(id => post(callTool(id, 'list_environments'))));

    const bodies = await Promise.all(responses.map(res => res.json()));
    expect(bodies.map(body => body.id)).toEqual(ids);
    expect(bodies.every(body => body.result.isError === undefined)).toBe(true);
    expect(fliptRequests).toHaveLength(ids.length);
  });

  it.each(['GET', 'DELETE'])('answers %s with 405, as there are no sessions', async method => {
    const res = await fetch(`${mcpUrl}/mcp`, { method });

    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  it('refuses requests addressed to another host', async () => {
    // fetch does not let a caller set Host, which is the point of a DNS rebinding attack
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(`${mcpUrl}/mcp`, {
        method: 'POST',
        headers: { Host: 'attacker.example', 'Content-Type': 'application/json' },
      });
      req.on('response', res => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
    });

    expect(status).toBe(403);
  });
});

describe('transport configuration', () => {
  const env = { ...process.env };

  afterEach(() => {
    process.env = { ...env };
  });

  it('rejects an unknown MCP_TRANSPORT', () => {
    process.env.MCP_TRANSPORT = 'sse';
    expect(() => startServer()).toThrow('MCP_TRANSPORT must be stdio or http, not "sse"');
  });

  it('rejects an MCP_PORT that is not a port number', () => {
    process.env.MCP_PORT = '3000/mcp';
    expect(() => startHttpServer(() => createServer())).toThrow(
      'MCP_PORT must be a port number, not "3000/mcp"'
    );
  });
});
