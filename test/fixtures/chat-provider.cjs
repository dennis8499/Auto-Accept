const http = require('node:http');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

async function startProvider() {
  const requests = [];
  let sequence = 0;
  const server = http.createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/responses') {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const items = body.input ?? [];
    const label = items.filter(item => item.role === 'user').flatMap(item => item.content ?? [])
      .map(item => /chat-smoke-([a-z0-9-]+)/.exec(item.text ?? '')?.[1]).filter(Boolean).pop();
    const callId = 'call_' + label;
    const toolOutput = items.find(item => item.type === 'function_call_output' && item.call_id === callId);
    const item = label && !toolOutput ? {
      type: 'function_call',
      call_id: callId,
      name: 'exec_command',
      arguments: JSON.stringify({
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
    const namespace = body.tools?.find(tool => tool.type === 'namespace'
      && tool.tools?.some(member => member.name === 'exec_command'));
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
    dispose() { server.closeAllConnections(); server.close(); },
  };
}

function writeProviderConfig(directory, url) {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'config.toml'), [
    'model = "gpt-5.5"', 'model_provider = "fixture"', 'approval_policy = "on-request"',
    'approvals_reviewer = "user"', 'sandbox_mode = "read-only"', 'web_search = "disabled"',
    '[analytics]', 'enabled = false', '[feedback]', 'enabled = false',
    '[features]', 'plugins = false', 'apps = false',
    '[model_providers.fixture]', 'name = "Local fixture"', 'base_url = ' + JSON.stringify(url),
    'wire_api = "responses"', 'requires_openai_auth = false',
  ].join('\n') + '\n');
}

module.exports = { startProvider, writeProviderConfig };
