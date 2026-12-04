import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Request, Response } from 'express';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

function jsonRpcError(code: number, message: string) {
  return { jsonrpc: '2.0', error: { code, message }, id: null };
}

// The token of an "Authorization: Bearer <token>" header; the scheme is case-insensitive.
function bearerToken(authorization?: string): string | undefined {
  return authorization?.match(/^Bearer +(\S+) *$/i)?.[1];
}

// FLIPT_FORWARD_AUTHORIZATION: true, or false (the default)
export function forwardAuthorization(): boolean {
  const value = process.env.FLIPT_FORWARD_AUTHORIZATION ?? 'false';
  if (value !== 'true' && value !== 'false') {
    throw new Error(`FLIPT_FORWARD_AUTHORIZATION must be true or false, not "${value}"`);
  }
  return value === 'true';
}

export interface HttpOptions {
  host: string;
  // Call Flipt with each request's own bearer token, refusing requests without one
  forwardAuthorization?: boolean;
}

/**
 * The Streamable HTTP endpoint, `POST /mcp`, without sessions: every request gets its own MCP
 * server from `newServer` and its own transport, so requests share nothing and any instance can
 * serve any request. Bound to a loopback host, the app only answers requests addressed to
 * localhost, which keeps DNS rebinding out.
 *
 * With `forwardAuthorization`, `newServer` gets the bearer token the request came with, for the
 * server to call Flipt with on that caller's behalf.
 */
export function createHttpApp(newServer: (token?: string) => McpServer, options: HttpOptions) {
  const app = createMcpExpressApp({ host: options.host });

  app.post('/mcp', async (req: Request, res: Response) => {
    const token = options.forwardAuthorization ? bearerToken(req.headers.authorization) : undefined;
    if (options.forwardAuthorization && !token) {
      res
        .status(401)
        .set('WWW-Authenticate', 'Bearer')
        .json(jsonRpcError(-32000, 'Unauthorized: a Bearer token is required'));
      return;
    }

    try {
      const server = newServer(token);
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

// Serves createHttpApp on MCP_HOST (default 127.0.0.1) and MCP_PORT (default 3000), forwarding
// callers' tokens when FLIPT_FORWARD_AUTHORIZATION=true.
export function startHttpServer(newServer: (token?: string) => McpServer): Server {
  const host = process.env.MCP_HOST ?? '127.0.0.1';
  const port = process.env.MCP_PORT ?? '3000';
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) {
    throw new Error(`MCP_PORT must be a port number, not "${port}"`);
  }

  const app = createHttpApp(newServer, { host, forwardAuthorization: forwardAuthorization() });
  const httpServer = app.listen(Number(port), host, error => {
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
