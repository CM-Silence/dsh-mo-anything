import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { apply, name } from '../lib/index.js';

test('the DSH media tools save images, audio, and video in their own directories', async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'mo-anything-'));
  const workspace = path.join(home, 'workspace');
  const previous = process.env.DSH_HOME;
  // 从 DSH 里跑测试时，外壳会把 GUI 原点塞进 DSH_WEB_URL；它会盖过 ctx.webServer.getOrigin()，
  // 于是生成出来的文件链接指向真正在跑的那个 GUI（带上它的 cookie 反而是 401）。
  const previousWebUrl = process.env.DSH_WEB_URL;
  delete process.env.DSH_WEB_URL;
  process.env.DSH_HOME = home;
  const secrets = new Map();
  const credentials = {
    async set(ref, value) { secrets.set(ref, value); },
    async describe(ref) { return { configured: secrets.has(ref) }; },
    async resolve(ref) { return { value: secrets.get(ref) }; },
    async unset(ref) { secrets.delete(ref); }
  };
  const routes = [];
  const tools = new Map();
  const calls = [];
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
  const audio = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00]);
  const video = Buffer.from([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
  const server = createServer(async (req, res) => {
    const route = routes.find(({ path, kind }) => req.url === path || (kind === 'prefix' && req.url.startsWith(path + '/')));
    if (route) return route.handler(req, res);
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
      calls.push({ url: req.url, auth: req.headers.authorization, body });
      if (req.url === '/test/images/generations') {
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ b64_json: png }] }));
      }
      if (req.url === '/test/audio/speech') return res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(audio);
      if (req.url === '/test/custom-sound') return res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(audio);
      if (req.url === '/test/models') return res.writeHead(200).end(JSON.stringify({ data: [
        { id: 'local-tts', name: 'Local speech' }, { id: 'second-tts' }
      ] }));
      if (req.url === '/test/text_to_video') return res.writeHead(200).end(JSON.stringify({ id: 'task-a' }));
      if (req.url === '/test/tasks/task-a') return res.writeHead(200).end(JSON.stringify({ status: 'SUCCEEDED', output: [origin + '/clip.mp4'] }));
      if (req.url === '/test/custom-clips') return res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(video);
      if (req.url === '/test/custom-clips?encoding=base64') {
        return res.writeHead(200).end(JSON.stringify({ data: { video: video.toString('base64') } }));
      }
      if (req.url === '/test/prompt') return res.writeHead(200).end(JSON.stringify({ prompt_id: 'local-clip' }));
      if (req.url === '/test/history/local-clip') return res.writeHead(200).end(JSON.stringify({
        'local-clip': { outputs: { 2: { video: [{ filename: 'clip.mp4', type: 'output' }] } } }
      }));
      if (req.url.startsWith('/test/view?filename=clip.mp4&')) return res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(video);
      if (req.url === '/clip.mp4') return res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(video);
      res.writeHead(404).end();
    } catch {
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    if (previousWebUrl === undefined) delete process.env.DSH_WEB_URL;
    else process.env.DSH_WEB_URL = previousWebUrl;
  });
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const presented = [];
  const events = new Map();
  const cookie = 'dsh-test-session=valid';
  const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal };
  const authenticatedFetch = (url, options = {}) => fetch(url, {
    ...options, headers: { cookie, ...options.headers }
  });
  apply({
    effect: (fn) => fn(),
    tools: { register: (tool) => tools.set(tool.name, tool) },
    webServer: { getOrigin: () => origin, register: (route) => routes.push(route) },
    get(service) {
      if (service === 'connection') return {
        admit: (req) => req.headers.cookie === cookie ? { peer: owner } : { rejection: 401 }
      };
      if (service === 'credentials') return credentials;
      if (service === 'sessionProjections') {
        return { stateOf: (_session, key) => key === 'workingDirectory' ? workspace : { openTurnStartSeq: 1, lastTurn: 7 } };
      }
    },
    on: (event, callback) => events.set(event, callback)
  }, { update: { skipCheck: true } });
  assert.equal(name, 'dsh-mo-anything');

  const config = `${origin}/api/mo-anything/config`;
  const put = (kind, provider, headers = {}) => authenticatedFetch(config, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ kind, config: { providers: [provider], active: { providerId: provider.id, model: provider.models[0] } } })
  });
  const baseUrl = `${origin}/test`;
  const speech = { id: 'speech', presetId: 'openai-compatible-speech', baseUrl, models: ['local-tts'], options: { voice: 'preset' } };
  const clip = { id: 'clip', presetId: 'runway', baseUrl, models: ['gen4.5'], apiKey: 'test-private-token' };
  assert.equal((await fetch(config)).status, 401);
  assert.equal((await put('audio', speech, { Origin: 'https://different.invalid' })).status, 403);
  assert.equal((await put('video', speech)).status, 400);
  const saves = await Promise.all([put('audio', speech), put('video', clip)]);
  assert.deepEqual(saves.map((res) => res.status), [200, 200]);
  await Promise.all(saves.map((res) => res.text()));

  const view = await (await authenticatedFetch(config)).json();
  assert.equal(view.config.audio.active.model, 'local-tts');
  assert.equal(view.config.audio.providers[0].protocol, 'openai-compatible-speech');
  assert.equal(view.config.audio.providers[0].presetId, '');
  assert.equal(view.config.video.active.model, 'gen4.5');
  assert.equal(view.config.video.providers[0].keyConfigured, true);
  assert.doesNotMatch(JSON.stringify(view), /test-private-token|MO_ANYTHING_/);
  assert.doesNotMatch(await readFile(path.join(home, 'mo-anything', 'config.json'), 'utf8'), /test-private-token/);
  const { apiKey: _key, ...unchanged } = clip;
  assert.equal((await put('video', unchanged)).status, 200);
  assert.deepEqual([...secrets.values()], ['test-private-token']);
  assert.equal((await put('video', { ...unchanged, presetId: '', protocol: 'runway' })).status, 200);
  assert.deepEqual([...secrets.values()], ['test-private-token']);
  const current = await tools.get('mo_media_settings').execute({ kind: 'audio' });
  assert.deepEqual(Object.keys(current), ['audio']);
  assert.equal(current.audio.configured, true);
  assert.equal(current.audio.defaults.voice, 'preset');

  const session = { append: (event, value) => presented.push({ event, value }) };
  const audioTool = tools.get('mo_audio_generate');
  const audioExec = { callId: 'a', agent: { session } };
  const speechArgs = { prompt: '  Read these words.  ', options: { voice: 'requested' } };
  const [spoken, replay] = await Promise.all([audioTool.execute(speechArgs, audioExec), audioTool.execute(speechArgs, audioExec)]);
  assert.deepEqual(replay, spoken);
  assert.equal(path.dirname(spoken.path), path.join(workspace, 'generated-audio'));
  assert.deepEqual(await readFile(spoken.path), audio);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.input, speechArgs.prompt);
  assert.equal(calls[0].body.voice, 'requested');
  events.get('tools/result')(audioExec, { isError: false });
  assert.equal(presented[0].value.files[0].path, spoken.path);

  const videoTool = tools.get('mo_video_generate');
  const movie = await videoTool.execute({ prompt: 'Wind over grass.' }, { callId: 'v', agent: { session } });
  assert.equal(path.dirname(movie.path), path.join(workspace, 'generated-videos'));
  assert.deepEqual(await readFile(movie.path), video);
  assert.equal(calls[1].auth, 'Bearer test-private-token');
  assert.equal(calls[2].auth, 'Bearer test-private-token');
  assert.equal(calls[3].auth, undefined);
  const link = videoTool.output.render({}, movie)[0].text.match(/\(([^)]+)\)$/)[1];
  assert.equal((await fetch(link, { method: 'HEAD' })).status, 401);
  const preview = await authenticatedFetch(link, { headers: { Range: 'bytes=4-7' } });
  assert.equal(preview.status, 206);
  assert.equal(preview.headers.get('content-range'), 'bytes 4-7/12');
  assert.equal(preview.headers.get('content-type'), 'video/mp4');
  assert.equal(await preview.text(), 'ftyp');
  assert.equal((await authenticatedFetch(link + 'altered')).status, 404);

  const imageModel = 'gpt-image-1';
  const imageConfig = await authenticatedFetch(`${origin}/api/mo-image/config`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      providers: [{ id: 'image', baseUrl, adapter: 'openai-images', optionalKey: true, models: [imageModel] }],
      active: { providerId: 'image', model: imageModel }, defaults: { auto: true }
    })
  });
  assert.equal(imageConfig.status, 200, await imageConfig.text());
  const imageTool = tools.get('mo_image_generate');
  const imageExec = { callId: 'i', agent: { session } };
  await tools.get('mo_image_settings').execute({}, imageExec);
  const picture = await imageTool.execute({ prompt: 'An oak tree.' }, imageExec);
  assert.equal(path.dirname(picture.path), path.join(workspace, 'generated-images'));
  assert.deepEqual(await readFile(picture.path), Buffer.from(png, 'base64'));

  const fallbackImage = await imageTool.execute({ prompt: 'An oak tree.' });
  assert.equal(path.dirname(fallbackImage.path), path.join(home, 'mo-anything', 'out', 'generated-images'));
  const signedImageLink = imageTool.output.render({}, fallbackImage)[0].text.match(/\(([^)]+)\)$/)[1];
  const signedPreview = await authenticatedFetch(signedImageLink);
  assert.equal(signedPreview.status, 200);
  assert.deepEqual(Buffer.from(await signedPreview.arrayBuffer()), Buffer.from(png, 'base64'));

  const legacyDir = path.join(home, 'mo-image', 'out');
  await mkdir(legacyDir, { recursive: true });
  await writeFile(path.join(legacyDir, 'legacy.png'), Buffer.from(png, 'base64'));
  const legacyLink = `${origin}/api/mo-image/preview/legacy.png`;
  assert.equal((await fetch(legacyLink)).status, 401);
  const legacyPreview = await authenticatedFetch(legacyLink);
  assert.equal(legacyPreview.status, 200);
  assert.deepEqual(Buffer.from(await legacyPreview.arrayBuffer()), Buffer.from(png, 'base64'));

  const fallbackCases = [
    [audioTool, speechArgs, ['mo-anything', 'out', 'generated-audio']],
    [videoTool, { prompt: 'Wind over grass.' }, ['mo-anything', 'out', 'generated-videos']]
  ];
  for (const [tool, args, relative] of fallbackCases) {
    const asset = await tool.execute(args);
    assert.equal(path.dirname(asset.path), path.join(home, ...relative));
  }

  assert.equal((await put('video', { ...clip, apiKey: '' })).status, 200);
  assert.equal(secrets.size, 0);
  await assert.rejects(videoTool.execute({ prompt: 'Another clip.' }), /Add an API key/);

  const custom = { ...unchanged, presetId: '', protocol: 'custom-video', models: ['custom-clip'], request: {
    path: '/custom-clips', body: '{"caption":"{{prompt}}","model":"{{model}}"}', responseType: 'binary', format: 'mp4'
  } };
  assert.equal((await put('video', { ...custom, request: { ...custom.request, path: '//other.test' } })).status, 400);
  assert.equal((await put('video', custom)).status, 200);
  const generated = await videoTool.execute({ prompt: 'A custom clip.' });
  assert.deepEqual(await readFile(generated.path), video);
  assert.deepEqual(calls.at(-1).body, { caption: 'A custom clip.', model: 'custom-clip' });

  const speechSetup = { ...speech, apiKey: 'catalog-key', auth: { mode: 'basic' },
    models: ['local-tts', 'second-tts'], names: { 'local-tts': 'My local voice' },
    modelOptions: { 'local-tts': { options: { voice: 'row-default' } } }
  };
  assert.equal((await put('audio', speechSetup)).status, 200);
  const { apiKey: _speechKey, ...connection } = speechSetup;
  const catalog = await authenticatedFetch(`${origin}/api/mo-anything/models`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'audio', provider: connection })
  });
  assert.equal(catalog.status, 200);
  assert.deepEqual(await catalog.json(), { ok: true,
    models: ['local-tts', 'second-tts'], names: { 'local-tts': 'Local speech', 'second-tts': '' }
  });
  assert.equal(calls.at(-1).auth, 'Basic ' + Buffer.from('catalog-key').toString('base64'));
  const reloaded = await (await authenticatedFetch(config)).json();
  assert.equal(reloaded.config.audio.providers[0].names['local-tts'], 'My local voice');
  await audioTool.execute({ prompt: 'Local defaults.' });
  assert.equal(calls.at(-1).body.voice, 'row-default');

  const withOutput = {
    ...custom, request: { ...custom.request, path: '/custom-clips?encoding=base64' },
    modelOptions: { 'custom-clip': { output: { responseType: 'base64', responsePath: 'data.video', format: 'mp4' } } }
  };
  assert.equal((await put('video', withOutput)).status, 200);
  assert.deepEqual(await readFile((await videoTool.execute({ prompt: 'A Base64 clip.' })).path), video);

  const local = { id: 'local-video', presetId: 'comfyui-video', baseUrl, models: ['my-workflow'],
    modelOptions: { 'my-workflow': { workflow: '{"1":{"class_type":"Text","inputs":{"text":"{{prompt}}"}}}' } }
  };
  assert.equal((await put('video', local)).status, 200);
  assert.deepEqual(await readFile((await videoTool.execute({ prompt: 'A local clip.' })).path), video);
  assert.equal(calls.findLast((call) => call.url === '/test/prompt').body.prompt[1].inputs.text, 'A local clip.');

  const customAudio = {
    id: 'shared-audio', protocol: 'custom-audio', baseUrl, models: ['multi-voice', 'multi-sound'],
    request: { path: '', body: '{}', responseType: 'binary', format: 'mp3' },
    modelOptions: {
      'multi-voice': { audioType: 'speech', request: { path: '/audio/speech', body: '{"input":"{{prompt}}"}' } },
      'multi-sound': { audioType: 'sound-effects', request: { path: '/custom-sound', body: '{"description":"{{prompt}}"}' } }
    }
  };
  assert.equal((await put('audio', customAudio)).status, 200);
  assert.deepEqual(await readFile((await audioTool.execute({ prompt: 'Read aloud.' })).path), audio);
  assert.deepEqual(calls.at(-1).body, { input: 'Read aloud.' });
  assert.equal((await put('audio', { ...customAudio, models: ['multi-sound', 'multi-voice'] })).status, 200);
  const soundSettings = await tools.get('mo_media_settings').execute({ kind: 'audio' });
  assert.equal(soundSettings.audio.audioType, 'sound-effects');
  assert.deepEqual(await readFile((await audioTool.execute({ prompt: 'A closing door.' })).path), audio);
  assert.equal(calls.at(-1).url, '/test/custom-sound');
  assert.deepEqual(calls.at(-1).body, { description: 'A closing door.' });
});
