import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Request, Response } from 'express';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

function jsonRpcError(code: number, message: string) {
  return { jsonrpc: '2.0', error: { code, message }, id: null };
}

/**
 * The Streamable HTTP endpoint, `POST /mcp`, without sessions: every request gets its own MCP
 * server from `newServer` and its own transport, so requests share nothing and any instance can
 * serve any request. Bound to a loopback host, the app only answers requests addressed to
 * localhost, which keeps DNS rebinding out.
 */
export function createHttpApp(newServer: () => McpServer, options: { host: string }) {
  const app = createMcpExpressApp({ host: options.host });

  app.post('/mcp', async (req: Request, res: Response) => {
    try {
      const server = newServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        transport.close();
        server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error('Error handling MCP request:', error);
      if (!res.headersSent) {
        res.status(500).json(jsonRpcError(-32603, 'Internal server error'));
      }
    }
  });

  // Without sessions there is no stream to open (GET) and none to end (DELETE).
  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set('Allow', 'POST').json(jsonRpcError(-32000, 'Method not allowed.'));
  };
  app.get('/mcp', methodNotAllowed);
  app.delete('/mcp', methodNotAllowed);

  return app;
}

// Serves createHttpApp on MCP_HOST (default 127.0.0.1) and MCP_PORT (default 3000).
export function startHttpServer(newServer: () => McpServer): Server {
  const host = process.env.MCP_HOST ?? '127.0.0.1';
  const port = process.env.MCP_PORT ?? '3000';
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) {
    throw new Error(`MCP_PORT must be a port number, not "${port}"`);
  }

  const httpServer = createHttpApp(newServer, { host }).listen(Number(port), host, error => {
    if (error) {
      console.error('Error starting Flipt v2 MCP Server:', error.message);
      process.exit(1);
    }
    const { address, port } = httpServer.address() as AddressInfo;
    const shown = address.includes(':') ? `[${address}]` : address;
    console.error(`Flipt v2 MCP Server listening on http://${shown}:${port}/mcp`);
  });

  // Let in-flight requests finish. Node running as a container's PID 1 has no default handlers.
  const shutdown = () => httpServer.close(() => process.exit(0));
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  return httpServer;
}
