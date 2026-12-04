# Flipt v2 MCP Server

[![mcp-server-flipt-v2](https://img.shields.io/npm/v/@flipt-io/mcp-server-flipt-v2?label=%40flipt-io%2Fmcp-server-flipt-v2)](https://www.npmjs.com/package/@flipt-io/mcp-server-flipt-v2)

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for [Flipt v2](https://docs.flipt.io/v2), allowing AI assistants to manage and evaluate feature flags.

Using Flipt v1? Use [`@flipt-io/mcp-server-flipt`](https://www.npmjs.com/package/@flipt-io/mcp-server-flipt) instead.

## Features

- Manage environments and branch environments: list, branch, and propose changes back via your SCM
- List, create, update, and delete namespaces, flags, segments, variants, rules, rollouts, distributions, and constraints
- Evaluate boolean and variant flags (single and batch) for specific entities
- Toggle flags on/off
- Safe concurrent edits: every write passes Flipt v2's resource revision, so conflicting changes are rejected instead of silently overwritten

## Usage

Once the server is running, it will:

1. Set up a STDIO transport for MCP communication (or [Streamable HTTP](#streamable-http))
2. Register tools and prompts for interacting with Flipt v2

### Node

You can install the package globally and run it:

```bash
npm install -g @flipt-io/mcp-server-flipt-v2 && mcp-server-flipt-v2
```

Or run it directly with npx:

```bash
npx -y @flipt-io/mcp-server-flipt-v2
```

### Docker

You can also run the server in a Docker container:

```bash
docker run -d --name mcp-server-flipt-v2 ghcr.io/flipt-io/mcp-server-flipt-v2:latest
```

### Streamable HTTP

To serve MCP clients over the network instead of STDIO, set `MCP_TRANSPORT=http`. The server then serves [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http) at `http://127.0.0.1:3000/mcp`:

```bash
MCP_TRANSPORT=http npx -y @flipt-io/mcp-server-flipt-v2
```

It keeps no sessions: each request is handled on its own, so several instances can share a load balancer. Only `POST` is served.

By default it listens on `127.0.0.1` and only answers requests addressed to localhost, which protects it from DNS rebinding. To accept connections from other hosts, for example in a container, set `MCP_HOST=0.0.0.0`:

```bash
docker run -d -p 3000:3000 -e MCP_TRANSPORT=http -e MCP_HOST=0.0.0.0 -e FLIPT_URL=http://flipt:8080 ghcr.io/flipt-io/mcp-server-flipt-v2:latest
```

The HTTP transport does not authenticate its callers: anyone who can reach it calls Flipt with the server's `FLIPT_API_KEY`. Don't expose it beyond your machine without something in front of it that does, or without forwarding each caller's own credential.

#### Calling Flipt as each caller

With `FLIPT_FORWARD_AUTHORIZATION=true` the server holds no Flipt credential of its own. Each request has to come with a bearer token (`Authorization: Bearer <token>`), or it is refused with `401`, and the tool calls of that request reach Flipt with that token instead of `FLIPT_API_KEY`. Flipt authenticates every caller itself and applies its authorization policies to them. The token is only ever sent to `FLIPT_URL`.

The token can be a Flipt client token, or a token for Flipt's [JWT authentication method](https://docs.flipt.io/v2/configuration/authentication#json-web-token), such as an access token your identity provider issued to the MCP client. Flipt reads those from `Authorization: JWT <token>`, so set `FLIPT_AUTH_SCHEME=JWT` for them:

```bash
docker run -d -p 3000:3000 -e MCP_TRANSPORT=http -e MCP_HOST=0.0.0.0 \
  -e FLIPT_FORWARD_AUTHORIZATION=true -e FLIPT_AUTH_SCHEME=JWT -e FLIPT_URL=http://flipt:8080 \
  ghcr.io/flipt-io/mcp-server-flipt-v2:latest
```

The server does not validate tokens, Flipt does on every call. `initialize` and `tools/list` never reach Flipt, so they succeed with any token.

## Configuration

The server can be configured using environment variables:

- `FLIPT_URL`: The URL of the Flipt API (default: <http://localhost:8080>)
- `FLIPT_API_KEY`: The API key to use for the Flipt API (optional)
- `FLIPT_AUTH_SCHEME`: The scheme the API key, or a forwarded token, is sent with: `Bearer` (default) for Flipt client tokens, or `JWT` for Flipt's JWT authentication method
- `FLIPT_ENVIRONMENT`: The environment used when a tool call does not specify one (default: `default`)
- `MCP_TRANSPORT`: `stdio` (default) or `http`
- `MCP_HOST`: The address the HTTP transport listens on (default: `127.0.0.1`)
- `MCP_PORT`: The port the HTTP transport listens on (default: `3000`)
- `FLIPT_FORWARD_AUTHORIZATION`: `true` to call Flipt with each HTTP request's own bearer token instead of `FLIPT_API_KEY` (default: `false`)

You can set these in a `.env` file in the directory where you run the server.

## Tools

Every tool that operates inside an environment accepts an optional `environmentKey`, falling back to `FLIPT_ENVIRONMENT`.

| Group | Tools |
| --- | --- |
| Environments | `list_environments`, `list_branches`, `create_branch`, `delete_branch`, `propose_branch`, `list_branch_changes` |
| Namespaces | `list_namespaces`, `get_namespace`, `create_namespace`, `update_namespace`, `delete_namespace` |
| Flags | `list_flags`, `get_flag`, `create_flag`, `update_flag`, `delete_flag`, `toggle_flag` |
| Variants | `create_variant`, `update_variant`, `delete_variant` |
| Rules | `create_rule`, `delete_rule` |
| Distributions | `create_distribution`, `delete_distribution` |
| Rollouts | `create_rollout`, `delete_rollout` |
| Segments | `list_segments`, `get_segment`, `create_segment`, `update_segment`, `delete_segment` |
| Constraints | `create_constraint`, `delete_constraint` |
| Evaluation | `evaluate_boolean_flag`, `evaluate_variant_flag`, `evaluate_batch` |

### Notes on the v2 data model

In Flipt v2, variants, rules, rollouts, distributions, and constraints live inside their parent flag or segment document rather than behind their own API endpoints. The corresponding tools read the parent document, apply the change, and write it back with the revision from the read, so a concurrent modification results in a conflict error instead of a lost update — fetch the resource again and retry.

Rules, rollouts, and constraints have no ids in v2; delete them by their index as shown by `get_flag` / `get_segment`. Variants and distributions are addressed by key.

## License

Apache 2.0
