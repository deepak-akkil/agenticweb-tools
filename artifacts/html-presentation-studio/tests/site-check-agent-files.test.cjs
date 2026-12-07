const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Loads a TypeScript source from the API server, following its relative imports, without a build step.
const loaded = new Map();
function load(file) {
  const full = path.resolve(file);
  if (loaded.has(full)) return loaded.get(full).exports;
  const mod = { exports: {} };
  loaded.set(full, mod);
  const output = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const localRequire = id => (id.startsWith('.') ? load(path.resolve(path.dirname(full), `${id}.ts`)) : require(id));
  new Function('module', 'exports', 'require', output)(mod, mod.exports, localRequire);
  return mod.exports;
}
const dir = path.join(__dirname, '../../api-server/src/lib/siteCheck');
const files = load(path.join(dir, 'agentFiles.ts'));
const {
  checkUcpProfile, checkAgentCard, checkMcpServerCard, checkMcpEndpoint, MCP_INITIALIZE_BODY, checkProtectedResource,
  checkAuthServerMetadata, checkArdManifest, checkAgentSkillsIndex, checkWebBotAuthDirectory, checkPoppy, lintOpenApi,
  lintApiCatalog, parseLinkHeader, agentLinkRels, detectPaymentProtocols, isPrivateHost, readYamlSubset,
} = files;

const ORIGIN = 'https://shop.example';
const ctx = (headers = {}, extra = {}) => ({ headers: { 'content-type': 'application/json', ...headers }, redirected: false, origin: ORIGIN, ...extra });
const json = value => JSON.stringify(value);
const clone = value => JSON.parse(JSON.stringify(value));
const joined = verdict => [...verdict.errors, ...verdict.warnings].join(' | ');

/** Every verdict keeps to the contract: short lists, short lines, small facts. */
function wellShaped(verdict) {
  assert.equal(typeof verdict.valid, 'boolean');
  assert.ok(verdict.errors.length <= 12 && verdict.warnings.length <= 12);
  for (const line of [...verdict.errors, ...verdict.warnings]) assert.ok(line.length <= 160, line);
  for (const [name, value] of Object.entries(verdict.facts)) {
    if (Array.isArray(value)) {
      assert.ok(value.length <= 20, name);
      for (const item of value) assert.ok(typeof item === 'string' && item.length <= 80, name);
    } else {
      assert.ok(['string', 'number', 'boolean'].includes(typeof value), name);
      if (typeof value === 'string') assert.ok(value.length <= 80, name);
    }
  }
  return verdict;
}

const ed25519 = () => crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' });

// ------------------------------------------------------------------------------------------------ shared helpers

test('private and local hosts are recognised, public ones are not', () => {
  for (const host of ['localhost', 'api.local', 'db.internal', 'x.localhost', '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '[::1]', '[fd12:3456::1]', '[fc00::1]', '[::ffff:7f00:1]']) {
    assert.equal(isPrivateHost(host), true, host);
  }
  for (const host of ['shop.example', '8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '[2001:db8::1]', 'localhost.example.com', 'internal.example']) {
    assert.equal(isPrivateHost(host), false, host);
  }
});

test('a body that does not parse is reported the same way by every JSON validator', () => {
  for (const check of [checkUcpProfile, checkAgentCard, checkMcpServerCard, checkProtectedResource, checkAuthServerMetadata, checkArdManifest, checkAgentSkillsIndex, checkWebBotAuthDirectory, checkPoppy, lintApiCatalog]) {
    assert.deepEqual(check('{"oops": ', ctx()), { valid: false, errors: ['Does not parse as JSON.'], warnings: [], facts: {} }, check.name);
  }
  assert.deepEqual(lintOpenApi('{"openapi": ', true).errors, ['Does not parse as JSON.']);
});

// ------------------------------------------------------------------------------------------------ UCP

// Modelled on the business profile example at ucp.dev/specification/overview.
const ucpProfile = {
  ucp: {
    version: '2026-01-11',
    services: {
      'dev.ucp.shopping': [
        { version: '2026-01-11', spec: 'https://ucp.dev/specification/overview', transport: 'rest', endpoint: 'https://shop.example/ucp/v1', schema: 'https://ucp.dev/services/shopping/rest.openapi.json' },
        { version: '2026-01-11', spec: 'https://ucp.dev/specification/overview', transport: 'mcp', endpoint: 'https://shop.example/ucp/mcp', schema: 'https://ucp.dev/services/shopping/mcp.openrpc.json' },
      ],
    },
    capabilities: {
      'dev.ucp.shopping.checkout': [{ version: '2026-01-11', spec: 'https://ucp.dev/specification/checkout', schema: 'https://ucp.dev/schemas/shopping/checkout.json' }],
      'dev.ucp.shopping.fulfillment': [{ version: '2026-01-11', spec: 'https://ucp.dev/specification/fulfillment', schema: 'https://ucp.dev/schemas/shopping/fulfillment.json', extends: 'dev.ucp.shopping.checkout' }],
    },
    payment_handlers: {
      'com.google.pay': [{ id: 'gpay', version: '2026-01-11', spec: 'https://pay.google.com/gp/p/ucp/2026-01-11/', schema: 'https://pay.google.com/gp/p/ucp/2026-01-11/schemas/config.json', config: { api_version: 2 } }],
    },
  },
  keys: [{ kid: 'business_2026', kty: 'EC', crv: 'P-256', x: 'WbbXwVYGdJoP4Xm3qCkGvBRcRvKtEfXDbWvPzpPS8LA', y: 'sP4jHHxYqC89HBo8TjrtVOAGHfJDflYxw7MFMxuFMPY', use: 'sig', alg: 'ES256' }],
};
const ucpHeaders = { 'cache-control': 'public, max-age=300' };

test('a well-formed UCP profile passes and its facts are collected', () => {
  const verdict = wellShaped(checkUcpProfile(json(ucpProfile), ctx(ucpHeaders)));
  assert.deepEqual(verdict.errors, []);
  assert.deepEqual(verdict.warnings, []);
  assert.equal(verdict.valid, true);
  assert.deepEqual(verdict.facts, {
    version: '2026-01-11', services: ['dev.ucp.shopping'], capabilities: ['dev.ucp.shopping.checkout', 'dev.ucp.shopping.fulfillment'],
    paymentHandlers: ['com.google.pay'], transports: ['rest', 'mcp'], signingKeys: 1,
  });
});

test('a UCP profile missing its required parts is invalid', () => {
  const broken = clone(ucpProfile);
  delete broken.ucp.payment_handlers;
  broken.ucp.version = 'v1';
  const verdict = wellShaped(checkUcpProfile(json(broken), ctx(ucpHeaders)));
  assert.equal(verdict.valid, false);
  assert.match(verdict.errors.join(' | '), /payment_handlers is missing/);
  assert.match(verdict.errors.join(' | '), /“v1” is not a YYYY-MM-DD date/);
  assert.equal(checkUcpProfile(json({ services: {} }), ctx(ucpHeaders)).valid, false);
  assert.match(checkUcpProfile('[]', ctx(ucpHeaders)).errors[0], /no top-level “ucp” object/);
});

test('UCP security, transport and caching mistakes are named', () => {
  const broken = clone(ucpProfile);
  broken.ucp.services['dev.ucp.shopping'][0].endpoint = 'http://shop.example/ucp/v1';
  broken.ucp.services['dev.ucp.shopping'][1].endpoint = 'https://10.0.0.5/mcp';
  broken.ucp.capabilities['com.example.loyalty'] = [{ version: '2026-01-11', spec: 'https://example.com/loyalty', schema: 'https://example.com@evil.example/loyalty.json' }];
  const weak = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'jwk' });
  broken.keys = [
    { ...broken.keys[0], d: 'secret-scalar' },
    { kid: 'rfc', kty: 'OKP', crv: 'Ed25519', x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo' },
    { kid: 'old', alg: 'RS256', ...weak },
    { kid: 'nil', kty: 'oct', alg: 'none' },
  ];
  const verdict = wellShaped(checkUcpProfile(json(broken), ctx({ 'cache-control': 'private, no-store' }, { redirected: true })));
  assert.equal(verdict.valid, true, 'the required parts are there; the problems are errors on top');
  const errors = verdict.errors.join(' | ');
  assert.match(errors, /plain http/);
  assert.match(errors, /private or local host/);
  assert.match(errors, /com\.example\.loyalty.*evil\.example.*example\.com/);
  assert.match(errors, /private key material \(d\)/);
  assert.match(errors, /example key printed in an RFC/);
  assert.match(errors, /1024-bit RSA key/);
  assert.match(errors, /“none” algorithm/);
  assert.match(errors, /redirect/);
  assert.match(errors, /Cache-Control is “private, no-store”/);

  const bare = clone(ucpProfile);
  bare.ucp.services = {};
  bare.ucp.capabilities = { 'dev.ucp.shopping.ap2_mandate': [{ version: '2026-01-11', schema: 'https://ucp.dev/schemas/ap2.json' }] };
  delete bare.keys;
  const thin = wellShaped(checkUcpProfile(json(bare), ctx({ 'cache-control': 'public, max-age=30' })));
  assert.match(joined(thin), /No service lists a transport/);
  assert.match(joined(thin), /AP2 payment mandates/);
  assert.match(joined(thin), /max-age/);
  assert.match(checkUcpProfile(json(ucpProfile), ctx()).errors.join(), /No Cache-Control header/);
});

// ------------------------------------------------------------------------------------------------ A2A

// The sample card from a2a-protocol.org §8.5 (A2A 1.0).
const agentCard = {
  name: 'GeoSpatial Route Planner Agent',
  description: 'Provides advanced route planning, traffic analysis, and custom map generation services.',
  supportedInterfaces: [
    { url: 'https://georoute-agent.example.com/a2a/v1', protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
    { url: 'https://georoute-agent.example.com/a2a/grpc', protocolBinding: 'GRPC', protocolVersion: '1.0' },
  ],
  provider: { organization: 'Example Geo Services Inc.', url: 'https://www.examplegeoservices.com' },
  version: '1.2.0',
  capabilities: { streaming: true, pushNotifications: true, extendedAgentCard: true },
  securitySchemes: { google: { openIdConnectSecurityScheme: { openIdConnectUrl: 'https://accounts.google.com/.well-known/openid-configuration' } } },
  securityRequirements: [{ schemes: { google: { list: ['openid', 'profile', 'email'] } } }],
  defaultInputModes: ['application/json', 'text/plain'],
  defaultOutputModes: ['application/json', 'image/png'],
  skills: [
    { id: 'route-optimizer-traffic', name: 'Traffic-Aware Route Optimizer', description: 'Calculates the optimal driving route between two or more locations.', tags: ['maps', 'routing', 'navigation'] },
    { id: 'custom-map-generator', name: 'Personalized Map Generator', description: 'Creates custom map images.', tags: ['maps', 'customization'] },
  ],
  signatures: [{ protected: Buffer.from(json({ alg: 'ES256', typ: 'JOSE', kid: 'key-1' })).toString('base64url'), signature: 'QFdkNLNszlGj3z3u0YQG' }],
};

test('the A2A 1.0 sample agent card passes', () => {
  const verdict = wellShaped(checkAgentCard(json(agentCard), ctx()));
  assert.deepEqual(verdict.errors, []);
  assert.deepEqual(verdict.warnings, []);
  assert.equal(verdict.valid, true);
  assert.deepEqual(verdict.facts, {
    name: 'GeoSpatial Route Planner Agent', version: '1.2.0', protocolVersion: '1.0', skills: 2,
    skillNames: ['Traffic-Aware Route Optimizer', 'Personalized Map Generator'], transports: ['JSONRPC', 'GRPC'], securitySchemes: ['openIdConnect'], signed: true,
  });
});

test('an A2A 0.3 card with url and preferredTransport is accepted too', () => {
  const legacy = clone(agentCard);
  delete legacy.supportedInterfaces;
  delete legacy.signatures;
  Object.assign(legacy, {
    protocolVersion: '0.3.0', url: 'https://georoute-agent.example.com/a2a/v1', preferredTransport: 'JSONRPC',
    additionalInterfaces: [{ url: 'https://georoute-agent.example.com/a2a/json', transport: 'HTTP+JSON' }],
    securitySchemes: { oauth: { type: 'oauth2', flows: { authorizationCode: { authorizationUrl: 'https://auth.example.com/authorize', tokenUrl: 'https://auth.example.com/token', scopes: {} } } } },
  });
  const verdict = wellShaped(checkAgentCard(json(legacy), ctx()));
  assert.deepEqual(verdict.errors, []);
  assert.equal(verdict.valid, true);
  assert.equal(verdict.facts.protocolVersion, '0.3.0');
  assert.deepEqual(verdict.facts.transports, ['JSONRPC', 'HTTP+JSON']);
  assert.deepEqual(verdict.facts.securitySchemes, ['oauth2']);
  assert.equal(verdict.facts.signed, false);
});

test('A2A cards missing fields or endpoints are invalid', () => {
  const verdict = wellShaped(checkAgentCard(json({ name: 'Recipe Agent', description: 'Helps with recipes.' }), ctx()));
  assert.equal(verdict.valid, false);
  assert.match(verdict.errors.join(' | '), /missing: version, capabilities, defaultInputModes, defaultOutputModes, skills/);
  assert.match(verdict.errors.join(' | '), /no endpoint/);

  const broken = clone(agentCard);
  broken.supportedInterfaces = [{ url: 'http://georoute-agent.example.com/a2a/v1', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }];
  broken.skills = [{ id: 'x', name: 'No tags', description: 'Missing tags.' }];
  broken.signatures = [{ protected: 'abc' }];
  broken.securitySchemes = { legacy: { oauth2SecurityScheme: { flows: { password: { tokenUrl: 'http://auth.example.com/token', scopes: {} } } } } };
  const bad = wellShaped(checkAgentCard(json(broken), ctx()));
  assert.equal(bad.valid, true, 'the required fields are there');
  assert.match(bad.errors.join(' | '), /Skill “No tags” is missing tags/);
  assert.match(bad.errors.join(' | '), /signature is malformed/);
  assert.match(bad.warnings.join(' | '), /plain http/);
  assert.match(bad.warnings.join(' | '), /password OAuth flow/);

  const empty = clone(agentCard);
  empty.skills = [];
  assert.match(checkAgentCard(json(empty), ctx()).warnings.join(), /skills list is empty/);
});

// ------------------------------------------------------------------------------------------------ MCP server card

test('MCP server cards in the server.json shape and the serverInfo shape both pass', () => {
  const registryStyle = {
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-09-29/server.schema.json',
    name: 'io.github.example/weather', title: 'Weather', description: 'Forecasts.', version: '1.0.2',
    remotes: [{ type: 'streamable-http', url: 'https://mcp.shop.example/mcp', headers: [{ name: 'Authorization', description: 'Bearer token', isRequired: true, isSecret: true, value: 'Bearer {token}' }], authentication: { type: 'oauth2' } }],
    tools: [{ name: 'get_forecast', description: 'Forecast for a city.', inputSchema: { type: 'object' } }],
  };
  const verdict = wellShaped(checkMcpServerCard(json(registryStyle), ctx()));
  assert.deepEqual(verdict.errors, []);
  assert.deepEqual(verdict.warnings, []);
  assert.equal(verdict.valid, true);
  assert.deepEqual(verdict.facts, { name: 'io.github.example/weather', version: '1.0.2', transports: ['streamable-http'], endpoint: 'https://mcp.shop.example/mcp', tools: 1, requiresAuth: true });

  const cloudflareStyle = { serverInfo: { name: 'shop', version: '2.0.0' }, transport: { type: 'streamable-http', endpoint: '/mcp' }, capabilities: { tools: {} } };
  const second = wellShaped(checkMcpServerCard(json(cloudflareStyle), ctx()));
  assert.equal(second.valid, true);
  assert.equal(second.facts.endpoint, 'https://shop.example/mcp');
  assert.equal(second.facts.requiresAuth, false);
});

test('MCP server cards without a name or an endpoint are invalid, and tool gaps are named', () => {
  const noName = wellShaped(checkMcpServerCard(json({ version: '1.0.0', remotes: [{ type: 'sse', url: 'https://shop.example/sse' }] }), ctx()));
  assert.equal(noName.valid, false);
  assert.match(noName.errors.join(), /no server name/);

  const noEndpoint = wellShaped(checkMcpServerCard(json({ name: 'shop', version: '1', tools: [{ name: 'a' }, { name: 'b' }, { name: 'a', description: 'dup' }, { description: 'nameless' }] }), ctx()));
  assert.equal(noEndpoint.valid, false);
  assert.match(noEndpoint.errors.join(' | '), /no endpoint URL/);
  assert.match(noEndpoint.errors.join(' | '), /Tool #4 has no “name”/);
  assert.match(noEndpoint.warnings.join(' | '), /2 tools have no description/);
  assert.match(noEndpoint.warnings.join(' | '), /appears more than once/);

  const leaky = wellShaped(checkMcpServerCard(json({ name: 'shop', url: 'http://localhost:3000/mcp', remotes: [{ type: 'streamable-http', url: 'https://shop.example/mcp', headers: [{ name: 'X-API-Key', value: 'sk_live_51HxQabcdefghijkl' }] }] }), ctx()));
  assert.match(leaky.errors.join(), /looks like a real credential/);
  assert.match(leaky.warnings.join(' | '), /plain http/);
  assert.match(leaky.warnings.join(' | '), /private or local host/);
  assert.match(leaky.warnings.join(' | '), /no server version/);
});

// ------------------------------------------------------------------------------------------------ MCP endpoint

test('the initialize probe body is a JSON-RPC initialize request', () => {
  assert.deepEqual(JSON.parse(MCP_INITIALIZE_BODY), {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'AgenticWebToolsChecker', version: '1.0' } },
  });
});

const initializeResult = { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: true }, resources: {} }, serverInfo: { name: 'shop-mcp', version: '3.1.0' } } };

test('a JSON initialize answer is an MCP server', () => {
  const verdict = wellShaped(checkMcpEndpoint(200, json(initializeResult), ctx({ 'mcp-session-id': 'abc' })));
  assert.equal(verdict.valid, true);
  assert.deepEqual(verdict.errors, []);
  assert.deepEqual(verdict.facts, { session: true, serverName: 'shop-mcp', serverVersion: '3.1.0', protocolVersion: '2025-06-18', capabilities: ['tools', 'resources'], requiresAuth: false });
});

test('an SSE initialize answer is an MCP server', () => {
  const stream = `: keep-alive\n\nevent: message\nid: 1\ndata: ${json(initializeResult)}\n\n`;
  const verdict = wellShaped(checkMcpEndpoint(200, stream, ctx({ 'content-type': 'text/event-stream' })));
  assert.equal(verdict.valid, true);
  assert.equal(verdict.facts.serverName, 'shop-mcp');
  const split = `data: {"jsonrpc":"2.0","id":1,\ndata: "result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"x"}}}\n\n`;
  assert.equal(checkMcpEndpoint(200, split, ctx({ 'content-type': 'text/event-stream; charset=utf-8' })).facts.protocolVersion, '2025-03-26');
});

test('a 401 with resource_metadata is an MCP server that needs OAuth', () => {
  const header = 'Bearer realm="mcp", error="invalid_token", resource_metadata="https://shop.example/.well-known/oauth-protected-resource"';
  const verdict = wellShaped(checkMcpEndpoint(401, '', ctx({ 'www-authenticate': header })));
  assert.equal(verdict.valid, true);
  assert.deepEqual(verdict.facts, { requiresAuth: true, resourceMetadata: 'https://shop.example/.well-known/oauth-protected-resource' });
  assert.deepEqual(verdict.warnings, []);

  const vague = wellShaped(checkMcpEndpoint(401, '', ctx({ 'www-authenticate': 'Bearer realm="mcp"' })));
  assert.equal(vague.valid, true);
  assert.match(vague.warnings.join(), /without saying where/);
  const basic = checkMcpEndpoint(401, '', ctx({ 'www-authenticate': 'Basic realm="site"' }));
  assert.equal(basic.valid, false);
  assert.match(basic.warnings.join(), /without a Bearer challenge/);
});

test('missing endpoints, HTML pages and JSON-RPC errors are not MCP servers', () => {
  for (const [status, body] of [[404, 'Not found'], [405, ''], [200, '<!doctype html><html></html>'], [500, 'boom'], [200, '{"hello":"world"}']]) {
    assert.deepEqual(checkMcpEndpoint(status, body, ctx({ 'content-type': 'text/html' })), { valid: false, errors: [], warnings: [], facts: {} }, `${status} ${body}`);
  }
  const error = wellShaped(checkMcpEndpoint(200, json({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'Bad Request: No valid session ID provided' } }), ctx()));
  assert.equal(error.valid, false);
  assert.equal(error.facts.jsonRpcError, -32600);
  assert.match(error.warnings.join(), /JSON-RPC error -32600/);
  const halfway = wellShaped(checkMcpEndpoint(200, json({ jsonrpc: '1.0', id: 1, result: { capabilities: {} } }), ctx()));
  assert.equal(halfway.valid, false);
  assert.match(halfway.errors.join(' | '), /JSON-RPC 2\.0/);
  assert.match(halfway.errors.join(' | '), /protocolVersion/);
});

// ------------------------------------------------------------------------------------------------ OAuth discovery

test('RFC 9728 protected resource metadata: valid, mismatched and insecure', () => {
  const good = { resource: 'https://shop.example/mcp', authorization_servers: ['https://auth.shop.example'], scopes_supported: ['orders:read', 'orders:write'], bearer_methods_supported: ['header'], resource_name: 'Shop MCP' };
  const verdict = wellShaped(checkProtectedResource(json(good), ctx()));
  assert.deepEqual([verdict.valid, verdict.errors, verdict.warnings], [true, [], []]);
  assert.deepEqual(verdict.facts, { resource: 'https://shop.example/mcp', authorizationServers: ['https://auth.shop.example'], scopesSupported: 2, bearerMethods: ['header'], resourceName: 'Shop MCP' });

  const mismatch = wellShaped(checkProtectedResource(json({ ...good, resource: 'https://other.example/mcp' }), ctx()));
  assert.match(mismatch.errors.join(), /Sign-in server mismatch/);
  const insecure = wellShaped(checkProtectedResource(json({ resource: 'http://shop.example/', authorization_servers: ['http://auth.shop.example'], bearer_methods_supported: ['query'] }), ctx()));
  assert.match(insecure.errors.join(' | '), /must be an https URL/);
  assert.match(insecure.errors.join(' | '), /plain http/);
  assert.match(insecure.warnings.join(' | '), /“query”/);
  const empty = wellShaped(checkProtectedResource(json({ scopes_supported: [] }), ctx()));
  assert.equal(empty.valid, false);
  assert.match(empty.errors.join(), /“resource” is missing/);
  assert.match(empty.warnings.join(), /No “authorization_servers”/);
});

test('RFC 8414 authorization server metadata: valid, mismatched and weak', () => {
  const good = {
    issuer: 'https://shop.example', authorization_endpoint: 'https://shop.example/oauth/authorize', token_endpoint: 'https://shop.example/oauth/token',
    registration_endpoint: 'https://shop.example/oauth/register', jwks_uri: 'https://shop.example/oauth/jwks.json',
    response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'], client_id_metadata_document_supported: true,
  };
  const verdict = wellShaped(checkAuthServerMetadata(json(good), ctx()));
  assert.deepEqual([verdict.valid, verdict.errors, verdict.warnings], [true, [], []]);
  assert.deepEqual(verdict.facts, { issuer: 'https://shop.example', grantTypes: ['authorization_code', 'refresh_token'], pkceS256: true, dynamicRegistration: true, cimd: true });

  const bad = wellShaped(checkAuthServerMetadata(json({
    issuer: 'https://login.other.example', authorization_endpoint: 'http://login.other.example/authorize', token_endpoint: 'https://192.168.0.10/token',
    response_types_supported: ['code', 'token'], grant_types_supported: ['authorization_code', 'password'], code_challenge_methods_supported: ['plain'],
    token_endpoint_auth_signing_alg_values_supported: ['RS256', 'none'],
  }), ctx()));
  assert.equal(bad.valid, true);
  const errors = bad.errors.join(' | ');
  assert.match(errors, /Issuer mismatch/);
  assert.match(errors, /plain http/);
  assert.match(errors, /private or local host/);
  assert.match(errors, /token_endpoint_auth_signing_alg_values_supported lists “none”/);
  const warnings = bad.warnings.join(' | ');
  assert.match(warnings, /password grant, a retired sign-in method/);
  assert.match(warnings, /does not list S256/);
  assert.match(warnings, /no way to register/);

  const thin = wellShaped(checkAuthServerMetadata(json({ issuer: 'https://shop.example', authorization_endpoint: 'https://shop.example/a' }), ctx()));
  assert.equal(thin.valid, false);
  assert.match(thin.errors.join(' | '), /token_endpoint/);
  assert.match(thin.errors.join(' | '), /response_types_supported/);
  const deviceOnly = checkAuthServerMetadata(json({ issuer: 'https://shop.example', token_endpoint: 'https://shop.example/t', device_authorization_endpoint: 'https://shop.example/d', response_types_supported: [], grant_types_supported: ['urn:ietf:params:oauth:grant-type:device_code'] }), ctx());
  assert.equal(deviceOnly.valid, true, 'no authorization endpoint is needed for device-only servers');
  assert.equal(checkAuthServerMetadata(json({ token_endpoint: 'https://x' }), ctx()).valid, false);
});

// ------------------------------------------------------------------------------------------------ ARD / AI catalog

test('ARD and AI Catalog manifests: valid examples pass', () => {
  // Lumar's ard.json example.
  const ard = {
    entries: [
      { identifier: 'urn:air:example.com:assistant', displayName: 'Example Assistant', type: 'application/mcp-server-card+json', url: 'https://example.com/mcp/server-card', representativeQueries: ['Track my order'] },
      { identifier: 'urn:air:example.com:api:orders', displayName: 'Orders API', type: 'application/openapi+json', url: 'https://api.example.com/openapi.json' },
    ],
  };
  const first = wellShaped(checkArdManifest(json(ard), ctx()));
  assert.equal(first.valid, true);
  assert.deepEqual(first.errors, []);
  assert.deepEqual(first.warnings, ['No “specVersion”, so an agent cannot tell which version of the catalog format this is.']);
  assert.deepEqual(first.facts, { entries: 2, kinds: ['application/mcp-server-card+json', 'application/openapi+json'] });

  // The ai-catalog.md example (Agent-Card/ai-catalog), with inline data on a second entry.
  const catalog = {
    specVersion: '1.0',
    host: { displayName: 'Acme Enterprise AI', identifier: 'did:web:acme-corp.com' },
    entries: [
      { identifier: 'urn:air:example.com:mcp:weather', displayName: 'Weather', type: 'application/mcp-server-card+json', url: 'https://api.example.com/mcp/server-card' },
      { identifier: 'https://acme-corp.com/agents/helper', displayName: 'Helper', type: 'application/a2a-agent-card+json', data: { name: 'Helper' } },
    ],
  };
  const second = wellShaped(checkArdManifest(json(catalog), ctx()));
  assert.deepEqual([second.valid, second.errors, second.warnings], [true, [], []]);
  assert.equal(second.facts.host, 'Acme Enterprise AI');
});

test('ARD entries with the wrong shape are named', () => {
  const verdict = wellShaped(checkArdManifest(json({
    specVersion: '1.0',
    entries: [
      { identifier: 'urn:ai:example.com:assistant', type: 'mcp', url: 'https://example.com/card' },
      { type: 'application/openapi+json', url: 'https://example.com/openapi.json', displayName: 'API' },
      { identifier: 'urn:air:example.com:x:y', displayName: 'Both', type: 'application/json', url: 'https://example.com/a', data: {} },
      { identifier: 'urn:air:example.com:x:y', displayName: 'Dup', type: 'application/json', url: 'http://example.com/b' },
    ],
  }), ctx()));
  assert.equal(verdict.valid, false);
  const errors = verdict.errors.join(' | ');
  assert.match(errors, /Entry #2 has no “identifier”/);
  assert.match(errors, /both “url” and “data”/);
  assert.match(errors, /used by more than one entry/);
  const warnings = verdict.warnings.join(' | ');
  assert.match(warnings, /Entry identifier in the wrong form/);
  assert.match(warnings, /no name to show people/);
  assert.match(warnings, /not a media type/);
  assert.match(warnings, /plain http/);
  assert.match(checkArdManifest(json({ items: [] }), ctx()).errors.join(), /no “entries” list/);
});

// ------------------------------------------------------------------------------------------------ Agent Skills

test('an Agent Skills index like isitagentready.com passes; broken ones are named', () => {
  const index = {
    $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
    skills: [
      { name: 'scan-site', type: 'skill-md', description: 'Scan a website for AI agent readiness.', url: '/.well-known/agent-skills/scan-site/SKILL.md', digest: 'sha256:91d4e746ec1b32465e4e8e8c64d68c5cd9f90a63c7d9e3c07dcba9ccfe7cbf45' },
      { name: 'robots-txt', type: 'skill-md', description: 'Implement a valid robots.txt with crawl rules per RFC 9309.', url: '/.well-known/agent-skills/robots-txt/SKILL.md', digest: 'sha256:7e5e73a545bc778506458904303b07ac7eebd570e48ce9815ee5189efd859bb7' },
    ],
  };
  const verdict = wellShaped(checkAgentSkillsIndex(json(index), ctx()));
  assert.deepEqual([verdict.valid, verdict.errors, verdict.warnings], [true, [], []]);
  assert.deepEqual(verdict.facts, { skills: 2, names: ['scan-site', 'robots-txt'], schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json' });

  const broken = wellShaped(checkAgentSkillsIndex(json({ skills: [{ name: 'Scan Site', url: 'http://shop.example/s.md' }, { description: 'x', path: 'skills/a.md', digest: 'md5:abc' }] }), ctx()));
  assert.equal(broken.valid, false);
  assert.match(broken.errors.join(' | '), /Skill “Scan Site” is missing description/);
  assert.match(broken.errors.join(' | '), /Skill #2 is missing name/);
  assert.match(broken.warnings.join(' | '), /not lower-case words joined by hyphens/);
  assert.match(broken.warnings.join(' | '), /plain http/);
  assert.match(broken.warnings.join(' | '), /sha256/);
  assert.match(checkAgentSkillsIndex(json({ tools: [] }), ctx()).errors.join(), /no “skills” list/);
});

// ------------------------------------------------------------------------------------------------ Web Bot Auth

test('a Web Bot Auth key directory: valid, leaking and mislabelled', () => {
  const key = { ...ed25519(), kid: 'poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U', use: 'sig' };
  const signedHeaders = { 'content-type': 'application/http-message-signatures-directory+json', signature: 'sig1=:abc:', 'signature-input': 'sig1=("@authority";req);tag="http-message-signatures-directory"' };
  const verdict = wellShaped(checkWebBotAuthDirectory(json({ keys: [key] }), ctx(signedHeaders)));
  assert.deepEqual([verdict.valid, verdict.errors, verdict.warnings], [true, [], []]);
  assert.deepEqual(verdict.facts, { keys: 1, algorithms: ['Ed25519'], signed: true });

  const leaking = wellShaped(checkWebBotAuthDirectory(json({ keys: [{ ...key, d: 'private' }, { kty: 'OKP', crv: 'Ed25519', x: 'JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs' }, { kty: 'EC', crv: 'P-256', x: 'a', y: 'b' }] }), ctx()));
  assert.match(leaking.errors.join(' | '), /private key material/);
  assert.match(leaking.errors.join(' | '), /example key printed in an RFC/);
  assert.match(leaking.warnings.join(' | '), /1 key is not Ed25519/);
  assert.match(leaking.warnings.join(' | '), /Served as “application\/json”/);
  assert.match(leaking.warnings.join(' | '), /not signed/);
  assert.equal(checkWebBotAuthDirectory(json({ keys: [] }), ctx(signedHeaders)).valid, false);
  assert.equal(checkWebBotAuthDirectory(json({ jwks: [] }), ctx()).valid, false);
  assert.equal(checkWebBotAuthDirectory(json({ keys: [key] }), ctx({ ...signedHeaders, 'content-type': 'application/http-message-signatures-directory' })).warnings.length, 0);
});

// ------------------------------------------------------------------------------------------------ Poppy

// The condensed example from personalagentprotocol.org/docs/spec §3.
const poppy = {
  protocol_version: '1.0',
  organization: { name: 'Example Company', domain: 'shop.example', logo_uri: 'https://shop.example/logo.png' },
  auth: { issuer: 'https://auth.shop.example', scopes: { 'orders:read': 'See your orders.' } },
  agent: { protocols: [{ type: 'poppy', endpoint: 'https://api.shop.example/poppy/conversations', description: 'Orders and returns', access: 'session' }] },
  apis: [{ type: 'openapi', url: 'https://api.shop.example/openapi.json', description: 'Orders' }],
  web: { browser_session_endpoint: 'https://shop.example/poppy/browser-session' },
  extensions: { 'shop.example/gift-wrap': [{ version: '2', endpoint: 'https://api.shop.example/poppy/gift-wrap/v2' }] },
};

test('a Poppy discovery document: valid and broken', () => {
  const verdict = wellShaped(checkPoppy(json(poppy), ctx({}, { origin: 'https://www.shop.example' })));
  assert.deepEqual([verdict.valid, verdict.errors, verdict.warnings], [true, [], []]);
  assert.deepEqual(verdict.facts, {
    protocolVersion: '1.0', organization: 'Example Company', domain: 'shop.example', surfaces: ['agent', 'apis', 'web'],
    agentProtocols: ['poppy'], apis: 1, authIssuer: 'https://auth.shop.example', extensions: ['shop.example/gift-wrap'],
  });

  const wrong = clone(poppy);
  wrong.organization.domain = 'other.example';
  wrong.agent.protocols[0].endpoint = 'http://api.shop.example/poppy';
  const bad = wellShaped(checkPoppy(json(wrong), ctx()));
  assert.match(bad.errors.join(' | '), /organization\.domain is “other\.example”/);
  assert.match(bad.errors.join(' | '), /plain http/);

  const empty = wellShaped(checkPoppy(json({ protocol_version: 'one', organization: { name: 'X' } }), ctx()));
  assert.equal(empty.valid, false);
  assert.match(empty.errors.join(' | '), /major\.minor/);
  assert.match(empty.errors.join(' | '), /needs both/);
  assert.match(empty.errors.join(' | '), /None of “agent”, “apis” or “web”/);
});

// ------------------------------------------------------------------------------------------------ OpenAPI

const petstore = {
  openapi: '3.1.0',
  info: { title: 'Petstore', version: '1.0.0' },
  servers: [{ url: 'https://petstore.example/v1' }, { url: '/v2' }],
  paths: {
    '/pets': {
      get: { operationId: 'listPets', summary: 'List all pets', responses: { 200: { description: 'ok' } } },
      post: { operationId: 'createPet', summary: 'Create a pet', requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } }, responses: { 201: { description: 'ok' } } },
    },
    '/pets/{petId}': { get: { operationId: 'showPetById', description: 'Info for a pet', responses: { 200: { description: 'ok' } } } },
  },
  components: {
    schemas: { Pet: { type: 'object', properties: { id: { type: 'integer' } } } },
    securitySchemes: {
      oauth: { type: 'oauth2', flows: { authorizationCode: { authorizationUrl: 'https://auth.petstore.example/authorize', tokenUrl: 'https://auth.petstore.example/token', scopes: {} } } },
      key: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
    },
  },
};

test('a clean OpenAPI 3.1 JSON document passes', () => {
  const verdict = wellShaped(lintOpenApi(json(petstore), true));
  assert.deepEqual([verdict.valid, verdict.errors, verdict.warnings], [true, [], []]);
  assert.deepEqual(verdict.facts, { version: '3.1.0', operations: 3, withOperationId: 3, withDescription: 3, servers: ['https://petstore.example/v1', '/v2'], securitySchemes: ['oauth2', 'apiKey'] });
});

const petstoreYaml = `# Petstore
openapi: "3.0.3"
info:
  title: Petstore   # a comment
  version: 1.0.0
  description: |
    A long description: with colons
    and # hashes that are not comments here.
servers:
  - url: https://petstore.example/v1
    description: Production
  - url: 'https://{region}.petstore.example'
    variables:
      region:
        default: eu
paths:
  /pets:
    get:
      operationId: listPets
      summary: List all pets
      parameters:
        - name: limit
          in: query
          schema: { type: integer, format: int32 }
      tags: [pets, read]
      responses:
        '200':
          description: ok
    post:
      operationId: createPet
      description: >
        Creates a pet
        in the store.
      requestBody:
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/Pet'
      responses:
        "201": {description: created}
components:
  securitySchemes:
    oauth:
      type: oauth2
      flows:
        authorizationCode:
          authorizationUrl: https://auth.petstore.example/authorize
          tokenUrl: https://auth.petstore.example/token
          scopes: {}
`;

test('the YAML reader handles the block style OpenAPI documents use', () => {
  const doc = readYamlSubset(petstoreYaml);
  assert.equal(doc.openapi, '3.0.3');
  assert.equal(doc.info.title, 'Petstore');
  assert.match(doc.info.description, /with colons\nand # hashes/);
  assert.equal(doc.servers.length, 2);
  assert.equal(doc.servers[1].url, 'https://{region}.petstore.example');
  assert.equal(doc.servers[1].variables.region.default, 'eu');
  assert.deepEqual(doc.paths['/pets'].get.parameters[0], { name: 'limit', in: 'query', schema: { type: 'integer', format: 'int32' } });
  assert.deepEqual(doc.paths['/pets'].get.tags, ['pets', 'read']);
  assert.equal(doc.paths['/pets'].post.description, 'Creates a pet in the store.');
  assert.deepEqual(doc.paths['/pets'].post.responses['201'], { description: 'created' });
  assert.deepEqual(doc.components.securitySchemes.oauth.flows.authorizationCode.scopes, {});
  assert.deepEqual(readYamlSubset('list:\n- a\n- b\n__proto__: x\n'), JSON.parse('{"list":["a","b"],"__proto__":"x"}'));
  assert.equal(Object.getPrototypeOf(readYamlSubset('__proto__:\n  polluted: true\n')), Object.prototype);
  assert.equal(readYamlSubset(''), null);
});

test('a clean OpenAPI YAML document passes', () => {
  const verdict = wellShaped(lintOpenApi(petstoreYaml, false));
  assert.deepEqual([verdict.valid, verdict.errors, verdict.warnings], [true, [], []]);
  assert.deepEqual(verdict.facts, { version: '3.0.3', operations: 2, withOperationId: 2, withDescription: 2, servers: ['https://petstore.example/v1', 'https://{region}.petstore.example'], securitySchemes: ['oauth2'] });
});

test('each OpenAPI mistake is named', () => {
  const broken = clone(petstore);
  broken.openapi = '3.9';
  broken.servers = [{ url: 'http://petstore.example' }, { url: 'https://10.0.0.8:8443/api' }];
  broken.paths['/pets'].get.operationId = 'createPet';
  delete broken.paths['/pets/{petId}'].get.operationId;
  delete broken.paths['/pets/{petId}'].get.description;
  broken.paths['/pets'].post.requestBody.content['application/json'].schema = {};
  broken.components.securitySchemes.oauth.flows = { implicit: { authorizationUrl: 'http://auth.petstore.example/authorize', scopes: {} } };
  broken.components.securitySchemes.oidc = { type: 'openIdConnect', openIdConnectUrl: 'http://auth.petstore.example/.well-known/openid-configuration' };
  const verdict = wellShaped(lintOpenApi(json(broken), true));
  assert.equal(verdict.valid, false);
  const errors = verdict.errors.join(' | ');
  assert.match(errors, /“3\.9” is not a real OpenAPI version/);
  assert.match(errors, /“createPet” is used more than once/);
  assert.match(errors, /URLs use plain http/);
  assert.match(errors, /private or local host/);
  const warnings = verdict.warnings.join(' | ');
  assert.match(warnings, /GET \/pets\/\{petId\} has no operationId/);
  assert.match(warnings, /GET \/pets\/\{petId\} has no summary or description/);
  assert.match(warnings, /request body schema of POST \/pets has no type/);
  assert.match(warnings, /implicit OAuth flow/);

  const empty = wellShaped(lintOpenApi(json({ openapi: '1.0', info: {}, paths: {} }), true));
  assert.equal(empty.valid, false);
  assert.match(empty.errors.join(' | '), /no operations/);
  assert.match(empty.errors.join(' | '), /“1\.0” is not a real OpenAPI version/);
  assert.match(lintOpenApi('title: not an api\n', false).errors.join(), /no “openapi”/);
  assert.match(lintOpenApi('just text', false).errors.join(), /not a JSON or YAML object/);

  const swagger = wellShaped(lintOpenApi(json({ swagger: '2.0', host: 'api.example.com', basePath: '/v1', schemes: ['http', 'https'], paths: { '/x': { post: { operationId: 'x', summary: 'x', parameters: [{ in: 'body', name: 'b', schema: {} }] } } }, securityDefinitions: { o: { type: 'oauth2', flow: 'password', tokenUrl: 'https://api.example.com/token' } } }), true));
  assert.equal(swagger.valid, true);
  assert.match(swagger.errors.join(), /plain http/);
  assert.match(swagger.warnings.join(' | '), /password OAuth flow/);
  assert.match(swagger.warnings.join(' | '), /has no type/);
  assert.deepEqual(swagger.facts.servers, ['http://api.example.com/v1', 'https://api.example.com/v1']);
});

// ------------------------------------------------------------------------------------------------ API catalog

test('an RFC 9727 API catalog: valid, mislabelled and broken', () => {
  const catalog = {
    linkset: [
      { anchor: 'https://shop.example/apis/orders', 'service-desc': [{ href: 'https://shop.example/apis/orders/openapi.json', type: 'application/vnd.oai.openapi+json' }], 'service-doc': [{ href: 'https://shop.example/docs/orders', type: 'text/html' }], status: [{ href: 'https://shop.example/apis/orders/health' }] },
      { anchor: 'https://shop.example/apis/catalog', 'service-desc': [{ href: '/apis/catalog/openapi.yaml' }] },
    ],
  };
  const typed = { 'content-type': 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"' };
  const verdict = wellShaped(lintApiCatalog(json(catalog), ctx(typed)));
  assert.deepEqual([verdict.valid, verdict.errors, verdict.warnings], [true, [], []]);
  assert.deepEqual(verdict.facts, { entries: 2, rels: ['service-desc', 'service-doc', 'status'] });

  const broken = wellShaped(lintApiCatalog(json({ linkset: [{ 'service-desc': [{ href: 'http://shop.example/openapi.json' }, { type: 'x' }] }] }), ctx()));
  assert.match(broken.errors.join(' | '), /no “anchor”/);
  assert.match(broken.errors.join(' | '), /plain http/);
  assert.match(broken.errors.join(' | '), /no “href”/);
  assert.match(broken.warnings.join(' | '), /Served as the wrong file type: “application\/json”/);
  assert.equal(lintApiCatalog(json({ links: [] }), ctx(typed)).valid, false);
});

// ------------------------------------------------------------------------------------------------ Link header

test('Link headers are parsed with commas and semicolons inside <> and quotes', () => {
  assert.deepEqual(parseLinkHeader('</.well-known/api-catalog>; rel="api-catalog", <https://shop.example/a,b;c>; rel="describedby"; type="application/json"'), [
    { href: '/.well-known/api-catalog', rel: ['api-catalog'], type: null },
    { href: 'https://shop.example/a,b;c', rel: ['describedby'], type: 'application/json' },
  ]);
  assert.deepEqual(parseLinkHeader('<https://x.example/>; title="a, b; c"; rel="Alternate SERVICE-DESC"; type="Text/Markdown", </llms.txt>;rel=llms-txt'), [
    { href: 'https://x.example/', rel: ['alternate', 'service-desc'], type: 'text/markdown' },
    { href: '/llms.txt', rel: ['llms-txt'], type: null },
  ]);
  assert.deepEqual(parseLinkHeader("</doc>; rel*=UTF-8''service-doc; rel=ignored"), [{ href: '/doc', rel: ['service-doc'], type: null }], 'only the first rel counts');
  assert.deepEqual(parseLinkHeader('<a>; rel=next <b>; rel=prev').map(link => link.href), ['a', 'b'], 'a missing comma still splits');
  assert.deepEqual(parseLinkHeader('<https://example.com/ns>; rel="https://example.com/Rel"')[0].rel, ['https://example.com/Rel'], 'extension rels keep their case');
  assert.deepEqual(parseLinkHeader(''), []);
  assert.deepEqual(parseLinkHeader('garbage, <unterminated'), []);
});

test('agent-relevant rels are picked out of a Link header', () => {
  const header = '</>; rel="canonical", </.well-known/api-catalog>; rel="api-catalog", </page.md>; rel="alternate"; type="text/markdown", </fr>; rel="alternate"; hreflang="fr", </.well-known/mcp/server-card.json>; rel="mcp-server-card", </.well-known/oauth-protected-resource>; rel="oauth-protected-resource", </llms.txt>; rel="llms-txt", </x>; rel="api-catalog"';
  assert.deepEqual(agentLinkRels(header), ['api-catalog', 'alternate text/markdown', 'mcp-server-card', 'oauth-protected-resource', 'llms-txt']);
  assert.deepEqual(agentLinkRels('</style.css>; rel=preload; as=style'), []);
});

// ------------------------------------------------------------------------------------------------ payments

test('402 payment protocols are detected', () => {
  const x402Body = json({ x402Version: 1, error: 'X-PAYMENT header is required', accepts: [{ scheme: 'exact', network: 'base', maxAmountRequired: '10000', payTo: '0xabc', asset: '0xdef' }] });
  assert.deepEqual(detectPaymentProtocols(402, { 'content-type': 'application/json' }, x402Body), ['x402']);
  assert.deepEqual(detectPaymentProtocols(402, { 'payment-required': 'eyJ4NDAyVmVyc2lvbiI6Mn0=' }, ''), ['x402'], 'x402 v2 puts the requirements in a header');
  assert.deepEqual(detectPaymentProtocols(402, { 'www-authenticate': 'Payment id="abc", realm="api.example", method="tempo", intent="charge", request="eyJ9"' }, ''), ['mpp']);
  assert.deepEqual(detectPaymentProtocols(402, { 'www-authenticate': 'L402 macaroon="AGIAJEemVQUTEyNCR0exk7ek90Cg==", invoice="lnbc1500n1pw5kjhm"' }, ''), ['l402']);
  assert.deepEqual(detectPaymentProtocols(402, { 'www-authenticate': 'LSAT macaroon="x", invoice="y", Payment id="z", method="card"' }, ''), ['mpp', 'l402']);
  assert.deepEqual(detectPaymentProtocols(200, { 'www-authenticate': 'Payment id="x"' }, ''), [], 'MPP needs a 402');
  assert.deepEqual(detectPaymentProtocols(402, {}, 'Payment required'), []);
  assert.deepEqual(detectPaymentProtocols(401, { 'www-authenticate': 'Bearer realm="x", error="invalid_token"' }, '{"accepts":[]}'), []);
});
