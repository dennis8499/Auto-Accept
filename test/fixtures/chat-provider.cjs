const http = require('node:http');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

function binlogReply(request) {
  switch (request.method) {
    case 'initialize':
      return { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: 'binlog-fixture', version: '1.0.0' } };
    case 'tools/list':
      return { tools: [{ name: 'binlog_evaluations', description: 'List evaluations from a synthetic build log.',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } }] };
    case 'tools/call':
      if (request.params.name === 'binlog_evaluations') return { content: [{ type: 'text', text: 'chat-executed-mcp' }] };
      return undefined;
    case 'ping':
      return {};
    default:
      return undefined;
  }
}

async function startProvider() {
  const requests = [];
  const mcpCalls = [];
  let sequence = 0;
  const server = http.createServer(async (request, response) => {
    if (request.method !== 'POST' || !['/v1/responses', '/mcp'].includes(request.url)) {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (request.url === '/mcp') {
      if (!Object.hasOwn(body, 'id')) {
        response.writeHead(202).end();
        return;
      }
      if (body.method === 'tools/call') mcpCalls.push(body.params.name);
      const result = binlogReply(body);
      const payload = result ? { result } : { error: { code: -32601, message: 'Method or tool not found' } };
      response.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...payload }));
      return;
    }
    const items = body.input ?? [];
    const label = items.filter(item => item.role === 'user').flatMap(item => item.content ?? [])
      .map(item => /chat-smoke-([a-z0-9-]+)/.exec(item.text ?? '')?.[1]).filter(Boolean).pop();
    const callId = 'call_' + label;
    const toolOutput = items.find(item => item.type === 'function_call_output' && item.call_id === callId);
    const mcp = label === 'mcp';
    const toolName = mcp ? 'binlog_evaluations' : 'exec_command';
    const searchId = 'search_' + label;
    const discovered = items.find(item => item.type === 'tool_search_output' && item.call_id === searchId);
    const offered = [...(body.tools ?? []), ...(discovered?.tools ?? [])];
    const matchesTool = tool => tool.name === toolName || (mcp && tool.name?.endsWith('__' + toolName));
    const namespace = offered.find(tool => tool.type === 'namespace' && tool.tools?.some(matchesTool));
    const offeredTool = namespace?.tools.find(matchesTool) ?? offered.find(matchesTool);
    let item = label && !toolOutput ? {
      type: 'function_call',
      call_id: callId,
      name: offeredTool?.name ?? (mcp ? 'mcp__binding__binlog_evaluations' : toolName),
      arguments: mcp ? '{}' : JSON.stringify({
        cmd: "Write-Output 'chat-executed-" + label + "'",
        sandbox_permissions: 'require_escalated',
        justification: 'Verify one operation in the isolated Codex Auto-Accept integration test.',
      }),
    } : {
      type: 'message',
      role: 'assistant',
      id: 'msg_' + sequence,
      content: [{ type: 'output_text', text: 'chat-fixture-complete-' + label }],
    };
    if (mcp && !toolOutput && !offeredTool && !discovered) {
      item = { type: 'tool_search_call', call_id: searchId, execution: 'client', arguments: { query: toolName, limit: 1 } };
    }
    if (namespace && item.type === 'function_call') item.namespace = namespace.name;
    if (label) requests.push({ label, output: toolOutput?.output });
    const id = 'resp_' + ++sequence;
    const events = [
      { type: 'response.created', response: { id } },
      { type: 'response.output_item.done', item },
      { type: 'response.completed', response: { id, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } } },
    ];
    response.writeHead(200, { 'content-type': 'text/event-stream' })
      .end(events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''));
  });
  server.on('connect', (_request, socket) => socket.destroy());
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = 'http://127.0.0.1:' + server.address().port;
  return {
    url: address + '/v1',
    proxy: address,
    requests,
    mcpCalls,
    dispose() { server.closeAllConnections(); server.close(); },
  };
}

function writeProviderConfig(directory, url, { mcp = false } = {}) {
  fs.mkdirSync(directory, { recursive: true });
  const config = [
    'model = "gpt-5.5"', 'model_provider = "fixture"', 'approval_policy = "on-request"',
    'approvals_reviewer = "user"', 'sandbox_mode = "read-only"', 'web_search = "disabled"',
    '[analytics]', 'enabled = false', '[feedback]', 'enabled = false',
    '[features]', 'plugins = false', 'apps = false',
    ...(mcp ? ['code_mode = false', 'tool_call_mcp_elicitation = true'] : []),
    '[model_providers.fixture]', 'name = "Local fixture"', 'base_url = ' + JSON.stringify(url),
    'wire_api = "responses"', 'requires_openai_auth = false',
  ];
  if (mcp) config.push(
    '[mcp_servers.binding]',
    'url = ' + JSON.stringify(new URL('/mcp', url).toString()),
    'default_tools_approval_mode = "prompt"',
    'required = true',
  );
  fs.writeFileSync(path.join(directory, 'config.toml'), config.join('\n') + '\n');
}

module.exports = { startProvider, writeProviderConfig };
