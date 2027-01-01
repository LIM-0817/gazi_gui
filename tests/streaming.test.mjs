import {test} from 'node:test';
import assert from 'node:assert/strict';
import {streamLLMResponse, summarizeBranchForMerge, testLLMConnection} from '../src/llm/streaming.ts';
import {endpointUrl, loadCredentials, OFFICIAL_ENDPOINTS, resetCredentialRuntimeForTests} from '../src/llm/credentials.ts';

const settings = {activeProvider:'codex-cli', reasoningEffort:'low', cliWorkingDir:'/wrong'};
const messages = [
  {role:'user', content:'previous'}, {role:'assistant', content:'reply'},
  {role:'user', content:'new request'},
];
const options = {messages, settings, signal:new AbortController().signal, modelId:'default', onDelta() {}};
let sent;
globalThis.window = {gaziDesktop:{
  checkCLIAuth: async () => ({loggedIn:true,detail:'test'}),
  startCLIStream(request, cb) {
    sent = request;
    cb({type:'delta', requestId:'wrong-stream', text:'wrong'});
    cb({type:'delta', requestId:request.requestId, text:'ok'});
    cb({type:'done', requestId:request.requestId, sessionId:'new'});
  },
}};

test('CLI replay includes only provided history; native resume sends only new content', async () => {
  for (const provider of ['codex-cli','agy-cli','claude-cli']) {
    const output = [];
    await streamLLMResponse({...options,provider,cliSession:{sshHost:'host'},onDelta:t=>output.push(t)});
    assert.deepEqual(output,['ok']);
    assert.equal(sent.cwd,undefined);
    assert.match(sent.prompt,/previous/);
    await streamLLMResponse({...options,provider,cliSession:{cwd:'/project',resumeSessionId:'abc',pendingMergedBlocks:['selected']}});
    assert.equal(sent.cwd,'/project');
    assert.ok(sent.prompt.includes('selected'));
    assert.ok(sent.prompt.endsWith('new request'));
    assert.ok(!sent.prompt.includes('previous'));
  }
});

test('authentication checks and opening a CLI merge do not launch agents', async () => {
  sent = null;
  assert.equal(await testLLMConnection(settings),'test');
  let preview = '';
  const merge = {...options,provider:'claude-cli',branchTurns:[
    {status:'done',userPrompt:'prompt',assistantResponse:'visible'},
    {status:'done',excludedFromContext:true,assistantResponse:'hidden'},
  ],onDelta: t=>{preview += t}};
  await summarizeBranchForMerge(merge);
  assert.equal(sent,null);
  assert.equal(preview,'- visible');
  await summarizeBranchForMerge({...merge,summaryAgent:{cwd:'/source',sshHost:'server'}});
  assert.equal(sent.cwd,'/source');
  assert.equal(sent.sshHost,'server');
  assert.equal(sent.resumeSessionId,undefined);
  assert.ok(!sent.prompt.includes('hidden'));
});

test('saved API key is scoped to the endpoint origin', async () => {
  for (const invalid of ['http://outside.example','https://a:b@outside.example','file:///tmp', 'https://a.example/?token=bad']) {
    assert.throws(()=>endpointUrl(invalid));
  }
  assert.equal(endpointUrl('http://localhost:11434/v1').port,'11434');
  window.gaziDesktop.loadCredentials = async () => ({openaiOrigin:'https://api.openai.com',openaiApiKey:'test'});
  assert.equal((await loadCredentials('https://api.openai.com/v1')).openaiApiKey,'test');
  assert.equal((await loadCredentials('https://other.example/v1')).openaiApiKey,'');
});

test('API requests refuse redirects, omit cookies, and never put Gemini keys in URLs', async t => {
  resetCredentialRuntimeForTests({
    approvedCredentials: [{
      provider: 'gemini',
      baseUrl: OFFICIAL_ENDPOINTS.gemini,
      apiKey: 'demo-token',
      approvedAt: 1,
      schemaVersion: 2,
    }],
  });
  const mock = t.mock.method(globalThis,'fetch', async () => new Response(
    'data: {"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"ok"}]}}]}\n\n'
  ));
  await streamLLMResponse({...options,provider:'gemini', settings:{geminiApiKey:'demo-token'}});
  const [url,init] = mock.mock.calls[0].arguments;
  assert.ok(!url.includes('demo-token'));
  assert.equal(init.headers['x-goog-api-key'],'demo-token');
  assert.equal(init.redirect,'error');
  assert.equal(init.credentials,'omit');
});

test('incomplete streams and cancelled requests are not successful turns', async t => {
  resetCredentialRuntimeForTests({
    approvedKeylessEndpoints: ['http://localhost:11434/v1'],
  });
  t.mock.method(globalThis,'fetch', async () => new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n'));
  await assert.rejects(streamLLMResponse({...options,provider:'openai',
    settings:{...settings,openaiApiKey:'',openaiBaseUrl:'http://localhost:11434/v1'}}),/before completion/);
  await assert.rejects(streamLLMResponse({...options,provider:'codex-cli',signal:AbortSignal.abort()}),{name:'AbortError'});
});

test('CLI compacted summary embeds real summary text without bare placeholder user message and forwards ephemeral flag', async () => {
  sent = null;
  await streamLLMResponse({
    ...options,
    provider: 'codex-cli',
    messages: [
      { role: 'user', content: '[Compacted conversation summary]' },
      { role: 'assistant', content: '- Goal: fix auth\n- Modified: auth.ts' },
      { role: 'user', content: 'continue from the summary' },
    ],
    cliSession: { cwd: '/project', ephemeral: true },
  });
  assert.equal(sent.ephemeral, true);
  assert.equal(sent.enableOptionCards, false);
  assert.ok(!sent.prompt.includes('{"role":"user","content":"[Compacted conversation summary]"}'));
  assert.ok(sent.prompt.includes('[Compacted conversation summary]\\n\\n- Goal: fix auth'));
  assert.ok(sent.prompt.endsWith('continue from the summary'));
});
