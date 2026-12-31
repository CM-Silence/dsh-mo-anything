import { singleOutputTool, userMessage } from './fixtures/single-output.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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
      if (req.url === '/test/audio/speech' || req.url.startsWith('/test/text-to-speech/')) {
        return res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(audio);
      }
      if (req.url === '/test/custom-sound') return res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(audio);
      if (req.url === '/test/missing-sound' && body.description === 'Ambiguous') return res.writeHead(503).end();
      if (req.url === '/test/empty-sound') return res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end();
      if (['/test/models', '/test/catalog?kind=audio'].includes(req.url)) return res.writeHead(200).end(JSON.stringify({ data: [
        { id: 'local-tts', name: 'Local speech' }, { id: 'second-tts' }
      ] }));
      if (['/test/text_to_video', '/test/image_to_video'].includes(req.url)) {
        const id = ['poll-error', 'download-error', 'partial-download'].includes(body.promptText) ? body.promptText : 'task-a';
        return res.writeHead(200).end(JSON.stringify({ id }));
      }
      if (req.url === '/test/tasks/poll-error' || req.url === '/unavailable.mp4') {
        return res.writeHead(403).end(JSON.stringify({ error: 'Access denied for test-private-token' }));
      }
      if (req.url === '/test/tasks/download-error') return res.writeHead(200).end(JSON.stringify({
        status: 'SUCCEEDED', output: [origin + '/unavailable.mp4']
      }));
      if (req.url === '/test/tasks/partial-download' && calls.filter(call => call.url === req.url).length === 1) {
        return res.writeHead(429).end();
      }
      if (req.url === '/test/tasks/partial-download') return res.writeHead(200).end(JSON.stringify({
        status: 'SUCCEEDED', output: [origin + '/partial.mp4']
      }));
      if (req.url === '/partial.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': video.length });
        if (calls.filter(call => call.url === req.url).length === 1) {
          res.write(video.subarray(0, 5));
          setTimeout(() => res.destroy(), 20);
          return;
        }
        return res.end(video);
      }
      if (req.url === '/test/tasks/task-a') return res.writeHead(200).end(JSON.stringify({
        status: 'SUCCEEDED', output: [origin + '/clip.mp4'], alternate: { video: video.toString('base64') }
      }));
      if (['/test/', '/test/custom-clips'].includes(req.url)) return res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(video);
      if (req.url === '/test/custom-clips?encoding=base64') {
        return res.writeHead(200).end(JSON.stringify({ data: { video: video.toString('base64') } }));
      }
      if (req.url === '/test/detect-clips') {
        return res.writeHead(200).end(JSON.stringify({ fileset: [{ final: { clip: video.toString('base64') } }] }));
      }
      if (req.url === '/test/detect-chat') {
        const content = '[video](' + origin + '/clip.mp4)';
        return res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(
          'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\ndata: [DONE]\n\n');
      }
      if (req.url === '/test/detect-audio-list') {
        const clips = [{ status: 'streaming', audio_url: origin + '/preview.mp3' },
          { status: 'complete', audio_url: origin + '/test/custom-sound' }];
        if (body.text === 'second') clips.reverse();
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: { clips } }));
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
  const attachments = {
    files: [], images: [], next: 0,
    async saveImage({ data, mediaType, name }) {
      const ref = { attachmentId: 'image-' + (++attachments.next), mediaType, bytes: data.length, width: 1, height: 1, name };
      attachments.images.push(ref);
      return ref;
    },
    async saveFile({ data, name }) {
      const ref = { attachmentId: 'file-' + (++attachments.next), name, bytes: data.length };
      attachments.files.push(ref);
      return ref;
    },
    async saveFileStream({ data, name }) {
      const chunks = [];
      for await (const chunk of data) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return attachments.saveFile({ data: Buffer.concat(chunks), name });
    }
  };
  const events = new Map();
  let turn = 7;
  const cookie = 'dsh-test-session=valid';
  const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal };
  const authenticatedFetch = (url, options = {}) => fetch(url, {
    ...options, headers: { cookie, ...options.headers }
  });
  apply({
    effect: (fn) => fn(),
    tools: { register: (tool) => tools.set(tool.name, singleOutputTool(tool)) },
    webServer: { getOrigin: () => origin, register: (route) => routes.push(route) },
    get(service) {
      if (service === 'connection') return {
        admit: (req) => req.headers.cookie === cookie ? { peer: owner } : { rejection: 401 }
      };
      if (service === 'credentials') return credentials;
      if (service === 'attachments') return attachments;
      if (service === 'sessionProjections') {
        return { stateOf: (_session, key) => key === 'workingDirectory' ? workspace : { openTurnStartSeq: 1, lastTurn: turn } };
      }
    },
    on(event, callback) {
      const previous = events.get(event);
      events.set(event, previous ? (...args) => { previous(...args); callback(...args); } : callback);
    }
  }, { update: { skipCheck: true } });
  assert.equal(name, 'dsh-mo-anything');

  const config = `${origin}/api/mo-anything/config`;
  const put = (kind, provider, headers = {}, model = provider.models[0], outputLimit) => authenticatedFetch(config, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ kind, config: { providers: [provider], active: { providerId: provider.id, model }, outputLimit } })
  });
  const discover = (kind, provider, detect = false, probe) => authenticatedFetch(origin + '/api/mo-anything/models', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, provider, detect, probe })
  });
  const baseUrl = `${origin}/test`;
  const speech = { id: 'speech', presetId: 'openai-compatible-speech', baseUrl, models: ['local-tts'],
    names: { 'local-tts': 'Local speech' }, options: { voice: 'preset', format: 'mp3' },
    modelOptions: { 'local-tts': { options: { voice: null }, locked: { input: true, output: false, common: true, 'enum:voice': true },
      optionMappings: { voice: [{ value: 'requested', label: '主旁白' }],
        format: [{ value: 'mp3', label: '压缩输出' }, { value: 'invalid', label: '不支持' }],
        speed: [{ value: 1.5, label: '无枚举' }] } } } };
  const clip = { id: 'clip', presetId: 'runway', baseUrl, models: ['gen4.5'], apiKey: 'test-private-token',
    modelOptions: { 'gen4.5': { options: { duration: null, ratio: '720:1280' } } } };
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
  assert.deepEqual(view.config.audio.providers[0].modelOptions['local-tts'].locked, {
    input: true, output: false, common: true, 'enum:voice': true
  });
  assert.deepEqual(view.config.audio.providers[0].modelOptions['local-tts'].optionMappings, {
    voice: [{ value: 'requested', label: '主旁白' }], format: [{ value: 'mp3', label: '压缩输出' }]
  });
  assert.equal(view.config.video.active.model, 'gen4.5');
  assert.equal(view.config.video.providers[0].keyConfigured, true);
  assert.doesNotMatch(JSON.stringify(view), /test-private-token|MO_ANYTHING_/);
  assert.doesNotMatch(await readFile(path.join(home, 'mo-anything', 'config.json'), 'utf8'), /test-private-token/);
  const { apiKey: _key, ...unchanged } = clip;
  assert.equal((await put('video', unchanged)).status, 200);
  assert.deepEqual([...secrets.values()], ['test-private-token']);
  assert.equal((await put('video', { ...unchanged, presetId: '', protocol: 'runway' })).status, 200);
  assert.deepEqual([...secrets.values()], ['test-private-token']);
  const mediaSettings = tools.get('mo_media_settings');
  const current = await mediaSettings.execute({ kind: 'audio' });
  assert.deepEqual(Object.keys(current), ['audio']);
  assert.equal(current.audio.configured, true);
  assert.deepEqual(Object.keys(current.audio.options), ['voice']);
  assert.equal(current.audio.options.voice.labels.requested, '主旁白');
  assert.equal(current.audio.defaults, undefined);
  assert.doesNotMatch(JSON.stringify(current.audio), /preset|mp3/);

  const session = {
    id: 'test-session',
    append: (event, value) => presented.push({ event, value }),
    surface: { contentGeneration: 0 },
    eventAt: (seq) => seq === 1 ? { type: 'system/message' } : undefined
  };
  const userRequest = () => events.get('session/event')(session, userMessage);
  const concluded = new Set();
  const exec = (callId, toolSet = {}) => ({ callId, toolSet, agent: { session }, concludeTurn: () => concluded.add(callId) });
  const audioTool = tools.get('mo_audio_generate');
  const speechArgs = { prompt: '  Read these words.  ', options: { voice: 'requested' } };
  const videoTool = tools.get('mo_video_generate');
  const programStep = { toolStep: {}, agent: { session: { ...session, id: 'program-step' } } };
  await mediaSettings.execute({}, { ...programStep, callId: 'read-both' });
  for (const [tool, args] of [[audioTool, speechArgs], [videoTool, { prompt: 'Wind over grass.' }]]) {
    const blocked = await tool.execute(args, { ...programStep, callId: tool.name });
    assert.equal(blocked.needsSettings, true, tool.name);
    assert.equal(blocked.settings, undefined, tool.name);
    assert.equal(calls.length, 0);
  }

  const first = exec('a-settings');
  const handoff = await audioTool.execute(speechArgs, first);
  assert.equal(handoff.needsSettings, true);
  assert.equal(handoff.settings.revision, 1);
  assert.equal(handoff.settings.modelName, 'Local speech');
  assert.deepEqual(handoff.settings.options, current.audio.options);
  assert.equal(concluded.size, 0);
  assert.deepEqual(JSON.parse(audioTool.output.render({}, handoff)[0].text), handoff);
  assert.equal(audioTool.output.presentationMeta({}, handoff), null);
  assert.deepEqual(await audioTool.execute(speechArgs, first), handoff);
  const sibling = await audioTool.execute(speechArgs, exec('a-sibling', first.toolSet));
  assert.equal(sibling.needsSettings, true);
  assert.equal(sibling.settings, undefined);
  assert.equal(calls.length, 0);

  const audioExec = exec('a');
  const [spoken, replay] = await Promise.all([audioTool.execute(speechArgs, audioExec), audioTool.execute(speechArgs, audioExec)]);
  assert.deepEqual(replay, spoken);
  assert.equal(path.dirname(spoken.path), path.join(workspace, 'generated-audio'));
  assert.deepEqual(await readFile(spoken.path), audio);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.input, speechArgs.prompt);
  assert.equal(calls[0].body.voice, 'requested');
  assert.equal(calls[0].body.response_format, 'mp3');
  assert.ok(concluded.has('a'));
  const audioPreview = audioTool.output.presentationMeta({}, spoken).moAnythingMedia;
  assert.equal(audioPreview.kind, 'audio');
  assert.deepEqual(audioTool.output.render({}, spoken), [{ type: 'text', text: `生成音频本地路径：${spoken.path}` }]);
  const audioLink = `${origin}/api/mo-anything/files/${audioPreview.token}`;
  const playableAudio = await authenticatedFetch(audioLink);
  assert.equal(playableAudio.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual(Buffer.from(await playableAudio.arrayBuffer()), audio);
  const legacyWav = spoken.path.replace(/\.mp3$/, '.wav');
  const wavHeader = Buffer.from('52494646247d000057415645666d74201000000001000100803e0000007d00000200100064617461007d0000', 'hex');
  await writeFile(legacyWav, Buffer.concat([wavHeader, Buffer.alloc(32_000)]));
  const legacyToken = audioTool.output.presentationMeta({}, { path: legacyWav }).moAnythingMedia.token;
  const durationLink = `${origin}/api/mo-anything/files/${legacyToken}?metadata=duration`;
  assert.equal((await fetch(durationLink)).status, 401);
  assert.deepEqual(await (await authenticatedFetch(durationLink)).json(), { durationSeconds: 1 });
  assert.deepEqual(await (await authenticatedFetch(audioLink + '?metadata=duration')).json(), { durationSeconds: null });
  events.get('tools/result')(audioExec, { isError: false });
  assert.equal(presented[0].value.files[0].path, spoken.path);

  const videoEdit = tools.get('mo_video_edit');
  const audioEdit = tools.get('mo_audio_edit');
  assert.ok(tools.has('mo_video_read'));
  assert.match(videoTool.parameters.properties.inspect_result.description, /mo_video_read/);
  const videoRead = exec('v-settings');
  const videoSettings = await mediaSettings.execute({ kind: 'video' }, videoRead);
  assert.equal(videoSettings.video.revision, 1);
  assert.equal(videoSettings.video.model, 'gen4.5');
  assert.deepEqual(Object.keys(videoSettings.video.options), ['duration']);
  assert.deepEqual(videoSettings.video.imageModes, { first_frame: 1 });
  const waiting = await videoTool.execute({ prompt: 'Wind over grass.' }, exec('v-sibling', videoRead.toolSet));
  assert.equal(waiting.needsSettings, true);
  assert.equal(calls.length, 1);
  await assert.rejects(videoTool.execute({ prompt: 'Wind over grass.', options: { ratio: '1280:720' } }, exec('v-fixed')),
    /Media settings mismatch \(not submitted\): Unsupported option/);
  assert.equal(calls.length, 1);
  const movie = await videoTool.execute({ prompt: 'Wind over grass.', options: { duration: 7 } }, exec('v'));
  assert.equal(path.dirname(movie.path), path.join(workspace, 'generated-videos'));
  assert.deepEqual(await readFile(movie.path), video);
  assert.equal(calls[1].auth, 'Bearer test-private-token');
  assert.equal(calls[1].body.duration, 7);
  assert.equal(calls[1].body.ratio, '720:1280');
  assert.equal(calls[2].auth, 'Bearer test-private-token');
  assert.equal(calls[3].auth, undefined);
  const videoPreview = videoTool.output.presentationMeta({}, movie).moAnythingMedia;
  assert.equal(videoPreview.kind, 'video');
  assert.equal(concluded.has('v'), true);
  assert.deepEqual(videoTool.output.render({}, movie), [{ type: 'text', text: `生成视频本地路径：${movie.path}` }]);
  const link = `${origin}/api/mo-anything/files/${videoPreview.token}`;
  assert.equal((await fetch(link, { method: 'HEAD' })).status, 401);
  const preview = await authenticatedFetch(link, { headers: { Range: 'bytes=4-7' } });
  assert.equal(preview.status, 206);
  assert.equal(preview.headers.get('content-range'), 'bytes 4-7/12');
  assert.equal(preview.headers.get('content-type'), 'video/mp4');
  assert.equal(await preview.text(), 'ftyp');
  assert.equal((await authenticatedFetch(link + 'altered')).status, 404);

  const reference = path.join(workspace, 'first-frame.png');
  await writeFile(reference, Buffer.from(png, 'base64'));
  userRequest();
  const fromImage = { prompt: 'The grass moves in the wind.', images: [reference], inspect_result: true };
  const beforeImage = calls.length;
  await assert.rejects(videoEdit.execute({ ...fromImage, image_mode: 'reference' }, exec('v-unsupported')), /不支持此图片用途/);
  assert.equal(calls.length, beforeImage);
  const videoImageExec = exec('v-image');
  const [imageMovie, imageReplay] = await Promise.all([
    videoEdit.execute(fromImage, videoImageExec), videoEdit.execute(fromImage, videoImageExec)
  ]);
  assert.deepEqual(imageMovie, imageReplay);
  assert.deepEqual(await readFile(imageMovie.path), video);
  assert.equal(concluded.has('v-image'), false);
  assert.deepEqual(JSON.parse(videoTool.output.render(fromImage, imageMovie)[0].text), { path: imageMovie.path });
  assert.equal(calls[beforeImage].url, '/test/image_to_video');
  assert.equal(calls[beforeImage].body.promptImage, `data:image/png;base64,${png}`);
  assert.equal(calls.length, beforeImage + 3);
  await assert.rejects(videoEdit.execute({ ...fromImage, images: [path.join(workspace, 'another-frame.png')] }, videoImageExec),
    { code: 'call_conflict' });

  for (const [phase, message] of [['poll', /已受理任务 poll-error.*暂未确认/], ['download', /已完成任务 download-error.*获取成品失败/]]) {
    userRequest();
    const start = calls.length;
    const prompt = phase + '-error';
    await assert.rejects(videoTool.execute({ prompt }, exec(prompt)), error => {
      assert.equal(error.phase, phase);
      assert.equal(error.taskId, prompt);
      assert.equal(error.submissionState, 'accepted');
      assert.equal(error.status, 403);
      assert.match(error.message, message);
      assert.match(error.message, /HTTP 403.*勿重复提交/);
      assert.doesNotMatch(error.message, /test-private-token|还可重试/);
      return true;
    });
    await assert.rejects(videoTool.execute({ prompt }, exec(prompt + '-again')), /不能重复提交/);
    assert.equal(calls.slice(start).filter(call => call.url === '/test/text_to_video').length, 1);
  }

  userRequest();
  const beforeInterrupted = calls.length;
  const recovery = videoTool.execute({ prompt: 'partial-download' }, exec('partial-download'));
  const progress = origin + '/api/mo-anything/poll-retry/' + encodeURIComponent(JSON.stringify([session.id, 'partial-download']));
  let retry;
  for (let i = 0; i < 50 && !retry; i++) {
    await new Promise(resolve => setTimeout(resolve, 30));
    retry = await (await authenticatedFetch(progress)).json();
  }
  assert.deepEqual(retry, { attempt: 1, limit: 5 });
  const recovered = await recovery;
  assert.equal(await (await authenticatedFetch(progress)).json(), null);
  assert.deepEqual(await readFile(recovered.path), video);
  assert.deepEqual(calls.slice(beforeInterrupted).map(call => call.url),
    ['/test/text_to_video', '/test/tasks/partial-download', '/test/tasks/partial-download', '/partial.mp4', '/partial.mp4']);
  assert.ok(!(await readdir(path.dirname(recovered.path))).some(name => name.endsWith('.part')));

  userRequest();
  turn++;
  const beforeChange = calls.length;
  assert.equal((await put('audio', { ...speech, options: { ...speech.options, speed: 1.1 } })).status, 200);
  assert.equal((await mediaSettings.execute({ kind: 'audio' }, exec('a-hidden-change'))).audio.unchanged, true);
  assert.equal((await put('audio', { ...speech, names: {}, options: { voice: 'selector-voice' },
    modelOptions: { 'local-tts': { promptOptimization: false } } })).status, 200);
  const delta = await audioTool.execute({ prompt: 'Read with the selector voice.' }, exec('a-delta'));
  assert.equal(delta.needsSettings, true);
  assert.equal(delta.settings.changes.promptOptimization, false);
  assert.match(delta.settings.changes.promptGuide, /逐字稿/);
  assert.deepEqual(delta.settings.removed, ['modelName', 'options']);
  assert.equal(delta.settings.baseRevision, 1);
  assert.equal(delta.settings.revision, 2);
  assert.equal(calls.length, beforeChange);
  assert.equal((await mediaSettings.execute({ kind: 'video' }, exec('v-unchanged'))).video.unchanged, true);

  session.surface.contentGeneration++;
  events.get('session/event')(session, { type: 'system/message', surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 } });
  session.surface.contentGeneration++;
  events.get('session/event')(session, { type: 'image/offload' });
  const inspect = { prompt: 'Read with the selector voice.', inspect_result: true };
  const defaultSpeech = await audioTool.execute(inspect, exec('a-next'));
  assert.ok(defaultSpeech.path);
  assert.equal(calls.at(-1).body.voice, 'selector-voice');
  assert.equal(concluded.has('a-next'), false);
  assert.deepEqual(JSON.parse(audioTool.output.render(inspect, defaultSpeech)[0].text), { path: defaultSpeech.path });
  userRequest();
  await assert.rejects(audioTool.execute({ prompt: 'Read this.', options: { voice: 'override' } }, exec('a-invalid')),
    /Media settings mismatch \(not submitted\): Unsupported option/);
  assert.equal(calls.length, beforeChange + 1);

  turn = 15;
  const periodic = await audioTool.execute({ prompt: 'Keep reading.' }, exec('a-periodic'));
  assert.equal(periodic.needsSettings, true);
  assert.equal(periodic.settings.revision, 2);
  assert.equal(periodic.settings.baseRevision, undefined);
  assert.equal(periodic.settings.options, undefined);
  session.surface.contentGeneration++;
  const compacted = await audioTool.execute({ prompt: 'Keep reading.' }, exec('a-compacted'));
  assert.deepEqual(compacted.settings, periodic.settings);
  const refreshed = await mediaSettings.execute({ kind: 'audio', refresh: true }, exec('a-refresh'));
  assert.deepEqual(refreshed.audio, periodic.settings);
  assert.equal(calls.length, beforeChange + 1);

  const imageModel = 'gpt-image-1';
  const imageConfig = await authenticatedFetch(`${origin}/api/mo-image/config`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      providers: [{ id: 'image', baseUrl, adapter: 'openai-images', optionalKey: true, models: [imageModel] }],
      active: { providerId: 'image', model: imageModel }, defaults: { auto: true,
        promptPresets: {
          image: [{ id: 'voice-preset', name: 'Portrait', content: 'An image, never a transcript.' }],
          audio: [{ id: 'voice-preset', name: 'Narration', content: 'Preset transcript.' },
            { id: 'voice-slot', name: 'Greeting', content: 'Hello, {prompt}!' }],
          video: [{ id: 'clip-slot', name: 'Tracking', content: 'Track {prompt}.' }]
        } }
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
    [audioTool, { prompt: speechArgs.prompt }, ['mo-anything', 'out', 'generated-audio']],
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
    path: '/', body: '{"caption":"{{prompt}}","model":"{{model}}"}', responseType: 'binary', format: 'mp4'
  } };
  assert.equal((await put('video', { ...custom, request: { ...custom.request, path: '//other.test' } })).status, 400);
  assert.equal((await put('video', custom)).status, 200);
  const savedVideo = (await (await authenticatedFetch(config)).json()).config.video.providers[0];
  assert.equal(savedVideo.request.path, '/');
  assert.equal(savedVideo.modelsPath, undefined);
  const callsBeforeDiscovery = calls.length;
  assert.equal((await discover('video', savedVideo)).status, 400);
  assert.equal(calls.length, callsBeforeDiscovery);
  const generated = await videoTool.execute({ prompt: 'A custom clip.' });
  assert.deepEqual(await readFile(generated.path), video);
  assert.equal(calls.at(-1).url, '/test/');
  assert.deepEqual(calls.at(-1).body, { caption: 'A custom clip.', model: 'custom-clip' });

  // These runs use the real tool, HTTP transport and on-disk settings store.
  const configFor = async kind => (await (await authenticatedFetch(config)).json()).config[kind].providers[0];
  const learnClip = { ...custom, request: { ...custom.request, path: '/detect-clips', responseType: 'detect' } };
  const detectStart = calls.length;
  assert.equal((await put('video', learnClip)).status, 200);
  assert.equal((await configFor('video')).request.responseType, 'detect');
  assert.equal(calls.length, detectStart);
  for (const prompt of ['First custom clip.', 'Second custom clip.']) {
    const result = await videoTool.execute({ prompt });
    assert.deepEqual(await readFile(result.path), video);
    const provider = await configFor('video');
    assert.equal(provider.request.responseType, 'base64');
    assert.equal(provider.request.responsePath, 'fileset.0.final.clip');
    assert.equal(provider.request.path, learnClip.request.path);
    assert.equal(provider.request.body, learnClip.request.body);
    assert.ok(!JSON.stringify(provider).includes(video.toString('base64')));
  }
  assert.deepEqual(calls.slice(detectStart).map(item => item.body.caption), ['First custom clip.', 'Second custom clip.']);
  assert.equal((await put('video', { ...learnClip, request: { ...learnClip.request, path: '/detect-chat' } })).status, 200);
  const chatStart = calls.length;
  for (const prompt of ['first', 'second']) {
    const result = await videoTool.execute({ prompt });
    assert.deepEqual(await readFile(result.path), video);
    const saved = (await configFor('video')).request;
    assert.equal(saved.responseType, 'chat-link');
    assert.equal(saved.path, '/detect-chat');
    assert.equal(saved.body, learnClip.request.body);
  }
  assert.deepEqual(calls.slice(chatStart).map(item => item.url), ['/test/detect-chat', '/clip.mp4', '/test/detect-chat', '/clip.mp4']);
  const listRequest = { path: '/detect-audio-list', body: '{"text":"{{prompt}}"}', responseType: 'binary' };
  assert.equal((await put('audio', { id: 'list-audio', name: 'Tracks', protocol: 'custom-audio', presetId: '',
    baseUrl, models: ['a', 'b'], request: listRequest, modelOptions: { a: { output: { responseType: 'detect' } } } })).status, 200);
  const listStart = calls.length;
  for (const prompt of ['first', 'second']) {
    const result = await audioTool.execute({ prompt });
    assert.deepEqual(await readFile(result.path), audio);
    const provider = await configFor('audio');
    assert.deepEqual(provider.request, listRequest);
    assert.equal(provider.modelOptions.b, undefined);
    assert.deepEqual(provider.modelOptions.a.output, { responseType: 'filtered-json', resultType: 'url',
      listPath: 'data.clips', statusPath: 'status', successStatus: 'complete,completed,success,succeeded,done',
      responsePath: 'audio_url' });
  }
  assert.deepEqual(calls.slice(listStart).map(item => item.url), [
    '/test/detect-audio-list', '/test/custom-sound', '/test/detect-audio-list', '/test/custom-sound']);
  const learnSpeech = { ...speech, apiKey: 'test-auto-secret', output: { responseType: 'url', responsePath: 'file.url' },
    modelOptions: { 'local-tts': { ...speech.modelOptions['local-tts'], output: { responseType: 'detect' } } } };
  assert.equal((await put('audio', learnSpeech)).status, 200);
  const refs = [...secrets.keys()];
  const audioStart = calls.length;
  const learned = await audioTool.execute({ prompt: 'Test a detected voice.' });
  assert.deepEqual(await readFile(learned.path), audio);
  assert.equal(calls.length, audioStart + 1);
  const stored = await configFor('audio');
  assert.deepEqual(stored.output, learnSpeech.output);
  assert.deepEqual(stored.modelOptions['local-tts'].output, { responseType: 'binary' });
  assert.deepEqual([...secrets.keys()], refs);
  assert.doesNotMatch(await readFile(path.join(home, 'mo-anything', 'config.json'), 'utf8'), /test-auto-secret/);
  assert.equal((await put('audio', { ...speech, apiKey: '' })).status, 200);

  const referenceUrl = 'https://assets.example.com/reference.mp4?token=reference';
  const nativeReference = { ...clip, presetId: 'runway-seedance', models: ['seedance2_5'], modelOptions: {} };
  const beforeNativeReference = calls.length;
  assert.equal((await put('video', nativeReference)).status, 200);
  assert.equal((await mediaSettings.execute({ kind: 'video' })).video.videoReference.maxCount, 10);
  assert.equal(videoEdit.parameters.properties.videos.maxItems, 10);
  assert.match(videoTool.description, /HTML\/CSS\/SVG/);
  await videoEdit.execute({ prompt: 'Follow this camera motion.', videos: [movie.path] });
  assert.deepEqual(calls[beforeNativeReference].body.referenceVideos, [{ type: 'video', uri: 'data:video/mp4;base64,' + video.toString('base64') }]);
  assert.equal((await put('video', { ...nativeReference, modelOptions: { seedance2_5: { videoInput: 'none' } } })).status, 200);
  assert.equal((await mediaSettings.execute({ kind: 'video' })).video.videoReference, undefined);
  const beforeDisabledReference = calls.length;
  await assert.rejects(videoEdit.execute({ prompt: 'Follow this camera motion.', videos: [referenceUrl] }), /未启用参考视频/);
  assert.equal(calls.length, beforeDisabledReference);

  const imageOptions = { imageInput: 'base64' };
  assert.equal((await put('video', { ...custom, modelOptions: { 'custom-clip': imageOptions } })).status, 400);
  const customImage = { ...custom, modelOptions: { 'custom-clip': { ...imageOptions,
    exposedParams: ['batch', 'caption', 'pictures'],
    request: { path: '/custom-clips', body: '{"caption":"{{prompt}}","pictures":"{{images}}","batch":1,"seed":42}' }
  } } };
  assert.equal((await put('video', customImage)).status, 200);
  const customSettings = (await mediaSettings.execute({ kind: 'video' })).video;
  assert.deepEqual(customSettings.imageModes, { first_frame: 1, reference: 30 });
  assert.deepEqual(customSettings.options, { batch: { type: 'number' } });
  const beforeOverride = calls.length;
  for (const options of [{ seed: 1 }, { pictures: ['fake'] }, { caption: 'override' }, { batch: '2' }]) {
    await assert.rejects(videoEdit.execute({ prompt: 'Animate the picture.', images: [picture.path], options }),
      /Media settings mismatch/);
  }
  assert.equal(calls.length, beforeOverride);
  await videoEdit.execute({ prompt: 'Animate the picture.', images: [picture.path], options: { batch: 2 } });
  assert.deepEqual(calls.at(-1).body, { caption: 'Animate the picture.', pictures: [png], batch: 2, seed: 42 });

  const jsonOptions = { imageInput: 'json', imageInputJson: '{"inputs":{"image_url":"{{image_data_url}}"}}' };
  assert.equal((await put('video', { ...custom, modelOptions: { 'custom-clip': jsonOptions } })).status, 200);
  assert.ok((await mediaSettings.execute({ kind: 'video' })).video.imageModes.first_frame);
  await videoEdit.execute({ prompt: 'Animate this photo.', images: [picture.path] });
  assert.deepEqual(calls.at(-1).body, { caption: 'Animate this photo.', model: 'custom-clip', inputs: { image_url: `data:image/png;base64,${png}` } });

  const customVideoOptions = { ...jsonOptions, videoInput: 'json', videoInputJson: '{"inputs":{"clips":"{{videos_url}}"}}', exposedParams: ['inputs'] };
  assert.equal((await put('video', { ...custom, modelOptions: { 'custom-clip': customVideoOptions } })).status, 200);
  const videoTemplateSettings = (await mediaSettings.execute({ kind: 'video' })).video;
  assert.ok(videoTemplateSettings.videoReference.maxCount > 0);
  assert.equal(videoTemplateSettings.options, undefined);
  await videoEdit.execute({ prompt: 'Follow the clip and photo.', images: [picture.path], videos: [referenceUrl] });
  assert.deepEqual(calls.at(-1).body.inputs, { image_url: `data:image/png;base64,${png}`, clips: [referenceUrl] });
  assert.equal((await put('video', { ...custom, modelOptions: { 'custom-clip': { videoInput: 'url' } } })).status, 400);

  const speechSetup = { ...speech, modelsPath: '/catalog?kind=audio', apiKey: 'catalog-key', auth: { mode: 'basic' },
    models: ['local-tts', 'second-tts'], names: { 'local-tts': 'My local voice' },
    modelOptions: { 'local-tts': { options: { voice: 'row-default' } } }
  };
  assert.equal((await put('audio', speechSetup)).status, 200);
  const { apiKey: _speechKey, ...connection } = speechSetup;
  const catalog = await discover('audio', connection);
  assert.equal(catalog.status, 200);
  assert.deepEqual(await catalog.json(), { ok: true,
    models: ['local-tts', 'second-tts'], allModels: ['local-tts', 'second-tts'], filteredCount: 0,
    names: { 'local-tts': 'Local speech', 'second-tts': '' }
  });
  assert.equal(calls.at(-1).auth, 'Basic ' + Buffer.from('catalog-key').toString('base64'));
  const reloaded = await (await authenticatedFetch(config)).json();
  assert.equal(reloaded.config.audio.providers[0].modelsPath, '/catalog?kind=audio');
  assert.equal(calls.at(-1).url, '/test/catalog?kind=audio');
  assert.equal(reloaded.config.audio.providers[0].names['local-tts'], 'My local voice');
  await audioTool.execute({ prompt: 'Local defaults.' });
  assert.equal(calls.at(-1).body.voice, 'row-default');

  const detection = await discover('audio', { protocol: 'custom-audio', baseUrl }, true);
  assert.deepEqual(await detection.json(), {
    ok: true, protocols: ['openai-compatible-speech'], baseUrl, probe: '/models'
  });
  const step = (probe) => discover('audio', { protocol: 'custom-audio', baseUrl }, true, probe);
  const upstreamBefore = calls.length;
  const plan = await (await step('')).json();
  assert.deepEqual(plan.probes, ['/models', '/v1/models', '/object_info', '/openapi.json']);
  assert.equal(plan.credential, 'missing');
  assert.equal((await step('/generate')).status, 400);
  assert.equal(calls.length, upstreamBefore, 'neither the plan nor an unknown probe should contact the provider');
  const hit = await (await step('/models')).json();
  assert.deepEqual(hit.protocols, ['openai-compatible-speech']);
  assert.equal(hit.fallback, true);
  assert.equal(hit.shape, 'openai-data');
  assert.equal(calls.length, upstreamBefore + 1);
  assert.equal(calls.at(-1).url, '/test/models');
  const miss = await (await step('/object_info')).json();
  assert.equal(miss.status, 404);
  assert.equal(calls.length, upstreamBefore + 2);
  const explicit = { ...speechSetup, output: { responseType: 'minimax-speech' },
    modelOptions: { 'local-tts': { output: { responseType: 'openai-compatible-speech' } } } };
  assert.equal((await put('audio', explicit)).status, 200);
  const restored = (await (await authenticatedFetch(config)).json()).config.audio.providers[0];
  assert.deepEqual(restored.output, explicit.output);
  assert.deepEqual(restored.modelOptions['local-tts'].output, explicit.modelOptions['local-tts'].output);
  assert.deepEqual(await readFile((await audioTool.execute({ prompt: 'Explicit native format.' })).path), audio);

  const withOutput = {
    ...custom, request: { ...custom.request, path: '/custom-clips?encoding=base64' },
    modelOptions: { 'custom-clip': { output: { responseType: 'base64', responsePath: 'data.video', format: 'mp4' } } }
  };
  assert.equal((await put('video', withOutput)).status, 200);
  assert.deepEqual(await readFile((await videoTool.execute({ prompt: 'A Base64 clip.' })).path), video);

  const nativeOverride = { ...clip, presetId: '', protocol: 'runway',
    output: { responseType: 'base64', responsePath: 'alternate.video' } };
  assert.equal((await put('video', nativeOverride)).status, 200);
  const nativeSaved = (await (await authenticatedFetch(config)).json()).config.video.providers[0];
  assert.deepEqual(nativeSaved.output, nativeOverride.output);
  const nativeStart = calls.length;
  const nativeAsset = await videoTool.execute({ prompt: 'A native clip with a response override.' });
  assert.deepEqual(await readFile(nativeAsset.path), video);
  assert.equal(path.extname(nativeAsset.path), '.mp4');
  assert.deepEqual(calls.slice(nativeStart).map(({ url }) => url), ['/test/text_to_video', '/test/tasks/task-a']);
  const nativeModelOverride = { ...nativeOverride, modelOptions: { 'gen4.5': {
    output: { responseType: 'url', responsePath: 'output.0' }
  } } };
  assert.equal((await put('video', nativeModelOverride)).status, 200);
  assert.deepEqual(await readFile((await videoTool.execute({ prompt: 'A model-specific response override.' })).path), video);
  assert.equal(calls.at(-1).url, '/clip.mp4');

  const workflow = '{"1":{"class_type":"Text","inputs":{"text":"{{prompt}}","fps":24}}}';
  const workflowUrl = `${origin}/api/mo-anything/workflow`;
  const parse = (value, headers) => ({
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ workflow: value })
  });
  assert.equal((await fetch(workflowUrl, parse(workflow))).status, 401);
  assert.equal((await authenticatedFetch(workflowUrl, parse(workflow, { Origin: 'https://different.invalid' }))).status, 403);
  assert.equal((await authenticatedFetch(workflowUrl, parse('{}'))).status, 400);
  const parsed = await authenticatedFetch(workflowUrl, parse(workflow));
  assert.deepEqual(await parsed.json(), { ok: true, graph: JSON.parse(workflow) });
  const local = { id: 'local-video', presetId: 'comfyui-video', baseUrl, models: ['my-workflow'],
    modelOptions: { 'my-workflow': { workflow, output: { format: 'mp4' }, exposedParams: ['1.fps', '1.text'] } }
  };
  const savedLocal = await put('video', local);
  assert.equal(savedLocal.status, 200);
  assert.deepEqual((await savedLocal.json()).config.video.providers[0].modelOptions['my-workflow'].output, { format: 'mp4' });
  const noImageCalls = calls.length;
  await assert.rejects(videoEdit.execute({ prompt: 'Animate the photo.', images: [picture.path] }, exec('v-unsupported-model')),
    /不支持图生视频.*请到设置 → 视频模型/);
  assert.equal(calls.length, noImageCalls);
  assert.deepEqual((await mediaSettings.execute({ kind: 'video' })).video.options, { '1.fps': { type: 'number' } });
  assert.deepEqual(await readFile((await videoTool.execute({ prompt: 'A local clip.', options: { '1.fps': 30 } })).path), video);
  assert.deepEqual(calls.findLast((call) => call.url === '/test/prompt').body.prompt[1].inputs, { text: 'A local clip.', fps: 30 });

  const modelOptions = local.modelOptions['my-workflow'];
  const hiddenLocal = { ...local, modelOptions: { 'my-workflow': { ...modelOptions,
    hiddenParams: ['1.fps'], lockedParams: ['1.text'] } } };
  const hiddenResponse = await put('video', hiddenLocal);
  assert.equal(hiddenResponse.status, 200);
  const hiddenConfig = (await hiddenResponse.json()).config.video.providers.find((provider) => provider.id === 'local-video')
    .modelOptions['my-workflow'];
  assert.deepEqual(hiddenConfig.hiddenParams, ['1.fps']);
  assert.deepEqual(hiddenConfig.lockedParams, ['1.text']);
  assert.equal(hiddenConfig.exposedParams, undefined);
  assert.equal((await mediaSettings.execute({ kind: 'video' })).video.options, undefined);
  assert.ok((await videoTool.execute({ prompt: 'Keep the workflow defaults.' })).path);
  assert.equal(calls.findLast((call) => call.url === '/test/prompt').body.prompt[1].inputs.fps, JSON.parse(workflow)[1].inputs.fps);

  const customAudio = {
    id: 'shared-audio', protocol: 'custom-audio', baseUrl, modelsPath: '/catalog?kind=audio', models: ['multi-voice', 'multi-sound'],
    request: { path: '', body: '{}', responseType: 'binary', format: 'mp3' },
    modelOptions: {
      'multi-voice': { audioType: 'speech', request: { path: '/audio/speech', body: '{"input":"{{prompt}}"}' } },
      'multi-sound': { audioType: 'sound-effects', exposedParams: ['loop'],
        referenceFields: { audio: { name: 'reference_tracks', multiple: true } },
        request: { path: '/custom-sound', body: '{"description":"{{prompt}}","loop":false}' } }
    }
  };
  assert.equal((await put('audio', customAudio)).status, 200);
  const savedAudio = (await (await authenticatedFetch(config)).json()).config.audio.providers[0];
  assert.equal(savedAudio.modelsPath, '/catalog?kind=audio');
  assert.equal((await discover('audio', savedAudio)).status, 200);
  assert.equal(calls.at(-1).url, '/test/catalog?kind=audio');
  assert.deepEqual(await readFile((await audioTool.execute({ prompt: 'Read aloud.' })).path), audio);
  assert.deepEqual(calls.at(-1).body, { input: 'Read aloud.' });
  assert.equal((await put('audio', { ...customAudio, models: ['multi-sound', 'multi-voice'] })).status, 200);
  const soundSettings = await tools.get('mo_media_settings').execute({ kind: 'audio' });
  assert.equal(soundSettings.audio.audioType, 'sound-effects');
  assert.deepEqual(soundSettings.audio.options, { loop: { type: 'boolean' } });
  assert.deepEqual(soundSettings.audio.audioReference, { maxCount: 10, source: 'url' });
  const audios = ['https://assets.example.com/door.wav'];
  assert.deepEqual(await readFile((await audioEdit.execute({ prompt: 'A closing door.', options: { loop: true }, audios })).path), audio);
  assert.equal(calls.at(-1).url, '/test/custom-sound');
  assert.deepEqual(calls.at(-1).body, { description: 'A closing door.', loop: true, reference_tracks: audios });

  const audioFolder = path.join(home, 'mo-anything', 'out', 'generated-audio');
  const existingAudio = (await readdir(audioFolder)).sort();
  const emptyAudio = { ...customAudio, models: ['empty'], modelOptions: {
    empty: { request: { path: '/empty-sound', body: '{}' } }
  } };
  assert.equal((await put('audio', emptyAudio)).status, 200);
  await assert.rejects(audioTool.execute({ prompt: 'Check stream failure cleanup.' }), /returned no media/);
  assert.deepEqual((await readdir(audioFolder)).sort(), existingAudio);

  const submissions = calls.length;
  await assert.rejects(audioTool.execute({ prompt: 'x'.repeat(32_001) }), /up to 32000 characters/);
  assert.equal(calls.length, submissions, 'an unlisted limit keeps the default without submitting');

  const speechModel = 'gateway/gpt-4o-mini-tts-2025-12-15';
  const transcript = '  你来了。\n等你好久了！  ';
  for (const promptOptimization of [true, false]) {
    const expressiveSpeech = { ...speech, models: [speechModel], modelOptions: { [speechModel]: { promptOptimization } } };
    assert.equal((await put('audio', expressiveSpeech)).status, 200);
    const delivery = (await mediaSettings.execute({ kind: 'audio' })).audio;
    assert.equal(delivery.promptOptimization, promptOptimization);
    assert.match(delivery.promptGuide, /options\.instructions/);
    if (!promptOptimization) assert.match(delivery.promptGuide, /只有用户明确要求.*否则留空/);
    assert.equal(delivery.options.instructions.type, 'string');
    assert.equal(Object.hasOwn(delivery.options.instructions, 'picker'), false);
    assert.ok((await audioTool.execute({ prompt: transcript, options: { instructions: 'Sound quietly relieved.' } })).path);
    assert.equal(calls.at(-1).body.input, transcript);
    assert.equal(calls.at(-1).body.instructions, 'Sound quietly relieved.');
    assert.ok((await audioTool.execute({ prompt: transcript })).path);
    assert.equal(calls.at(-1).body.input, transcript);
    assert.equal(Object.hasOwn(calls.at(-1).body, 'instructions'), false);
  }

  const voiceLimited = { ...speech, models: [speechModel], modelOptions: {
    [speechModel]: { options: { voice: null },
      optionMappings: { voice: [{ value: 'requested', label: 'Custom voice' }] },
      speechDelivery: { mode: 'voices', voices: ['requested', 'removed-voice', 'requested'] } }
  } };
  const voiceSaved = await put('audio', voiceLimited);
  assert.equal(voiceSaved.status, 200);
  const voiceEntry = (await voiceSaved.json()).config.audio.providers[0].modelOptions[speechModel];
  assert.deepEqual(voiceEntry.speechDelivery, { mode: 'voices', voices: ['requested'] });
  const voiceDelivery = (await mediaSettings.execute({ kind: 'audio' })).audio;
  assert.match(voiceDelivery.promptGuide, /仅|只适用/);
  assert.match(voiceDelivery.promptGuide, /requested/);
  assert.doesNotMatch(voiceDelivery.promptGuide, /removed-voice/);
  for (const [voice, direction] of [['requested', 'Gently.'], ['alloy', undefined]]) {
    await audioTool.execute({ prompt: transcript, options: { voice, instructions: 'Gently.' } });
    assert.equal(calls.at(-1).body.input, transcript);
    assert.equal(calls.at(-1).body.voice, voice);
    assert.equal(calls.at(-1).body.instructions, direction);
  }
  const plainSpeech = { ...speech, models: [speechModel], modelOptions: {
    [speechModel]: { options: { instructions: 'Gently.' }, speechDelivery: { mode: 'none' } }
  } };
  assert.equal((await put('audio', plainSpeech)).status, 200);
  assert.equal((await mediaSettings.execute({ kind: 'audio' })).audio.options, undefined);
  await audioTool.execute({ prompt: transcript });
  assert.equal(calls.at(-1).body.instructions, undefined);

  const legacySpeech = { ...plainSpeech, modelOptions: {
    [speechModel]: { hiddenParams: ['instructions'] }
  } };
  const legacySaved = await put('audio', legacySpeech);
  assert.equal(legacySaved.status, 200);
  const legacyEntry = (await legacySaved.json()).config.audio.providers[0].modelOptions[speechModel];
  assert.deepEqual(legacyEntry, { speechDelivery: { mode: 'none' } });

  const inheritedSpeech = { ...speech, models: ['local-tts'], options: { ...speech.options, instructions: 'Gently.' }, modelOptions: {} };
  const inheritedSaved = await put('audio', inheritedSpeech);
  assert.equal(inheritedSaved.status, 200);
  const inheritedProvider = (await inheritedSaved.json()).config.audio.providers[0];
  assert.equal(Object.hasOwn(inheritedProvider.options, 'instructions'), false);
  assert.deepEqual(inheritedProvider.modelOptions['local-tts'], {
    options: { instructions: 'Gently.' }, speechDelivery: { mode: 'instructions' }
  });
  await audioTool.execute({ prompt: transcript });
  assert.equal(calls.at(-1).body.instructions, 'Gently.');

  const longSpeechAlias = 'catalog/eleven-v4-2026-01';
  const sharedElevenLabs = { id: 'shared-elevenlabs', protocol: 'elevenlabs', baseUrl, apiKey: 'mock-key',
    models: [longSpeechAlias, 'music_v2_5'] };
  assert.equal((await put('audio', sharedElevenLabs)).status, 200);
  const longPrompt = 'x'.repeat(100_000);
  const longSpeech = await audioTool.execute({ prompt: longPrompt });
  assert.deepEqual(await readFile(longSpeech.path), audio);
  assert.equal(calls.at(-1).body.text, longPrompt);
  assert.equal(calls.at(-1).body.model_id, longSpeechAlias);
  const afterLongSpeech = calls.length;
  await assert.rejects(audioTool.execute({ prompt: longPrompt + 'x' }), /up to 100000 characters/);

  const { apiKey: _elevenLabsKey, ...elevenLabsConfig } = sharedElevenLabs;
  assert.equal((await put('audio', { ...elevenLabsConfig, models: ['music_v2_5', longSpeechAlias] })).status, 200);
  await assert.rejects(audioTool.execute({ prompt: 'x'.repeat(4101) }), /up to 4100 characters/);
  assert.equal(calls.length, afterLongSpeech, 'provider-specific limits are checked before submission');

  const candidate = 'gateway/candidate-v2';
  const autoAudio = {
    ...customAudio, name: 'Shared media', models: ['multi-voice', candidate],
    modelOptions: {
      'multi-voice': customAudio.modelOptions['multi-voice'],
      [candidate]: { audioType: 'sound-effects', request: {
        path: '/custom-sound', body: '{"model_id":"{{model}}","description":"{{prompt}}"}'
      } }
    }
  };
  const autoVideo = {
    id: 'auto-clip', name: 'Shared media', baseUrl, protocol: 'custom-video', models: ['base-clip', candidate],
    request: { path: '/custom-clips', body: '{"prompt":"{{prompt}}","model":"{{model}}"}', responseType: 'binary', format: 'mp4' },
    modelOptions: {
      [candidate]: { imageInput: 'data-url', videoInput: 'url', exposedParams: ['render_quality', 'reference_video'], request: {
        path: '/custom-clips', body: '{"engine":"{{model}}","description":"{{prompt}}","render_quality":"medium","frame":"{{image}}","reference_video":"{{video}}"}'
      } }
    }
  };
  const saveAutoAudio = await put('audio', autoAudio, {}, 'auto');
  const saveAutoVideo = await put('video', autoVideo, {}, 'auto');
  assert.equal(saveAutoAudio.status, 200);
  assert.equal(saveAutoVideo.status, 200);
  assert.equal((await saveAutoAudio.json()).config.audio.active.model, 'auto');
  assert.equal((await saveAutoVideo.json()).config.video.active.model, 'auto');
  const autoCatalog = await mediaSettings.execute({ refresh: true }, exec('auto-context'));
  assert.deepEqual(autoCatalog.audio.models, autoAudio.models);
  assert.deepEqual(autoCatalog.video.models, autoVideo.models);
  assert.equal(autoCatalog.audio.model, 'auto');
  assert.equal(autoCatalog.video.model, 'auto');
  assert.deepEqual(autoCatalog.audio.audioTypeIndexes, { speech: [0], 'sound-effects': [1] });
  assert.deepEqual(autoCatalog.video.referenceModelIndexes, [1]);
  assert.deepEqual(autoCatalog.video.referenceVideoModelIndexes, [1]);
  assert.equal(autoCatalog.audio.promptGuide, undefined);
  assert.equal(autoCatalog.video.options, undefined);

  const audioDetail = (await mediaSettings.execute({ kind: 'audio', model: candidate }, exec('auto-audio-detail'))).audio;
  const videoDetail = (await mediaSettings.execute({ kind: 'video', model: candidate }, exec('auto-video-detail'))).video;
  assert.equal(audioDetail.model, candidate);
  assert.equal(audioDetail.audioType, 'sound-effects');
  assert.equal(audioDetail.revision, 1);
  assert.equal(videoDetail.revision, 1, 'audio and video candidate snapshots are independent');
  assert.deepEqual(videoDetail.imageModes, { first_frame: 1 });
  assert.equal(videoDetail.videoReference.maxCount, 1);
  assert.equal(videoDetail.options.render_quality.type, 'string');
  assert.ok((await mediaSettings.execute({ kind: 'audio', model: candidate }, exec('auto-audio-repeat'))).audio.unchanged);
  assert.ok((await mediaSettings.execute({ kind: 'video', model: 'another-provider' })).video.hint);

  await assert.rejects(audioTool.execute({ prompt: 'Invalid ID type.', model: 2 }), /Pass a nonempty model ID/);
  userRequest();
  await assert.rejects(audioTool.execute({ prompt: 'Auto model without ID.' }, exec('auto-missing')), /Model Auto requires/);
  userRequest();
  await assert.rejects(audioTool.execute({ prompt: 'Use an unknown model.', model: 'candidate-v2' }, exec('auto-unknown')), /current provider catalog/);
  await assert.rejects(videoEdit.execute({ prompt: 'Animate an image.', model: 'base-clip', images: [picture.path] }, exec('auto-bad-ref')), /不支持图生视频/);
  assert.equal(calls.length, afterLongSpeech, 'invalid model or image mode never submits a request');

  userRequest();
  const sound = await audioTool.execute({ model: candidate, prompt: 'Close the door.' }, exec('auto-audio'));
  assert.equal(sound.model, candidate);
  assert.deepEqual(calls.at(-1).body, { model_id: candidate, description: 'Close the door.' });
  userRequest();
  const clipArgs = { model: candidate, prompt: 'Track the scene.', images: [picture.path], videos: [referenceUrl], options: { render_quality: 'high' } };
  const clipExec = exec('auto-video');
  const [autoClip, sameClip] = await Promise.all([videoEdit.execute(clipArgs, clipExec), videoEdit.execute(clipArgs, clipExec)]);
  assert.deepEqual(autoClip, sameClip);
  assert.equal(autoClip.model, candidate);
  assert.equal(calls.length, afterLongSpeech + 2, 'both Auto generations each submit once');
  assert.deepEqual(calls.at(-1).body, {
    engine: candidate, description: 'Track the scene.', render_quality: 'high', frame: 'data:image/png;base64,' + png, reference_video: referenceUrl
  });
  await assert.rejects(videoEdit.execute({ ...clipArgs, model: 'base-clip' }, clipExec), /指纹不一致/);
  await assert.rejects(videoEdit.execute({ ...clipArgs, videos: ['https://assets.example.com/another.mp4'] }, clipExec), /指纹不一致/);
  assert.equal(calls.length, afterLongSpeech + 2);

  autoVideo.modelOptions[candidate].request.body = '{"backend_model":"{{model}}","description":"{{prompt}}","render_quality":"low","frame":"{{image}}","reference_video":"{{video}}"}';
  assert.equal((await put('video', autoVideo, {}, 'auto')).status, 200);
  assert.equal((await mediaSettings.execute({ kind: 'video', model: candidate }, exec('auto-video-detail-repeat'))).video.unchanged, true);
  userRequest();
  const templateUpdated = await videoEdit.execute({ ...clipArgs, options: undefined }, exec('auto-video-template'));
  assert.equal(templateUpdated.needsSettings, undefined);
  assert.equal(calls.at(-1).body.backend_model, candidate);
  assert.equal(calls.at(-1).body.render_quality, 'low');

  delete autoVideo.modelOptions[candidate].exposedParams;
  assert.equal((await put('video', autoVideo, {}, 'auto')).status, 200);
  const updated = await videoEdit.execute(clipArgs, exec('auto-video-changed'));
  assert.equal(updated.needsSettings, true);
  assert.notEqual(updated.settings.changes.candidateRevision, autoCatalog.video.candidateRevision);
  assert.equal(calls.length, afterLongSpeech + 3);

  await assert.rejects(videoEdit.execute(clipArgs), /Unsupported option: render_quality/);
  assert.equal(calls.length, afterLongSpeech + 3);
  const defaultClip = await videoEdit.execute({ model: candidate, prompt: 'Use saved quality.', images: [picture.path] });
  assert.equal(defaultClip.model, candidate);
  assert.equal(calls.at(-1).body.backend_model, candidate);
  assert.equal(calls.at(-1).body.render_quality, 'low');

  assert.equal((await put('audio', autoAudio)).status, 200);
  await assert.rejects(audioTool.execute({ model: candidate, prompt: 'Close the door.' }), /fixed the model to multi-voice/);
  const fixed = await audioTool.execute({ prompt: 'Fixed model.' });
  assert.equal(fixed.model, 'multi-voice');
  assert.deepEqual(calls.at(-1).body, { input: 'Fixed model.' });

  const presetAudio = { ...autoAudio, modelOptions: { ...autoAudio.modelOptions,
    'multi-voice': { ...autoAudio.modelOptions['multi-voice'], promptPresetId: 'voice-preset', promptOptimization: true } } };
  assert.equal((await put('audio', presetAudio)).status, 200);
  const presetSettings = await mediaSettings.execute({ kind: 'audio' });
  assert.equal(presetSettings.audio.promptPreset.name, 'Narration');
  assert.equal(presetSettings.audio.promptOptimization, false);
  assert.match(presetSettings.audio.promptGuide, /省略 prompt/);
  for (const args of [{}, { prompt: 'Ignored' }]) {
    await audioTool.execute(args);
    assert.equal(calls.at(-1).body.input, 'Preset transcript.');
  }
  presetAudio.modelOptions['multi-voice'].promptPresetId = 'voice-slot';
  assert.equal((await put('audio', presetAudio)).status, 200);
  const greeting = (await mediaSettings.execute({ kind: 'audio' })).audio;
  assert.equal(greeting.promptPreset.template, 'Hello, {prompt}!');
  assert.equal(greeting.promptOptimization, true);
  assert.match(greeting.promptGuide, /只优化填入内容/);
  assert.match(greeting.promptGuide, /逐字稿/);
  await assert.rejects(audioTool.execute({}), /\{prompt\}/);
  await audioTool.execute({ prompt: 'Ada' });
  assert.equal(calls.at(-1).body.input, 'Hello, Ada!');
  presetAudio.modelOptions['multi-voice'].promptOptimization = false;
  assert.equal((await put('audio', presetAudio)).status, 200);
  const verbatim = (await mediaSettings.execute({ kind: 'audio' })).audio;
  assert.equal(verbatim.promptPreset.template, greeting.promptPreset.template);
  assert.match(verbatim.promptGuide, /用户原话/);
  assert.doesNotMatch(verbatim.promptGuide, /只优化填入内容/);

  const presetVideo = { ...autoVideo, modelOptions: { ...autoVideo.modelOptions,
    [candidate]: { ...autoVideo.modelOptions[candidate], promptPresetId: 'clip-slot' } } };
  assert.equal((await put('video', presetVideo, {}, 'auto')).status, 200);
  const tracking = (await mediaSettings.execute({ kind: 'video', model: candidate })).video;
  assert.equal(tracking.promptOptimization, true);
  assert.match(tracking.promptGuide, /只优化填入内容/);
  assert.match(tracking.promptGuide, /镜头的变化/);
  await videoEdit.execute({ model: candidate, prompt: 'a cat', images: [picture.path] });
  assert.equal(calls.at(-1).body.description, 'Track a cat.');

  // A rejection permits correcting the request on the same model, not switching models.
  const soundModel = autoAudio.modelOptions[candidate];
  const soundChoices = { ...autoAudio, models: ['broken', 'speech', 'second-sound'], modelOptions: {
    broken: { ...soundModel, request: { ...soundModel.request, path: '/missing-sound' } },
    speech: autoAudio.modelOptions['multi-voice'], 'second-sound': soundModel
  } };
  assert.equal((await put('audio', soundChoices, {}, 'auto')).status, 200);
  userRequest();
  await mediaSettings.execute({ kind: 'audio' }, exec('sound-choices'));
  const beforeFailure = calls.length;
  await assert.rejects(audioTool.execute({ prompt: 'Door slam', model: 'broken' }, exec('failed-sound')),
    /Auto 模型 broken .*（second-sound）/);
  await assert.rejects(audioTool.execute({ prompt: 'Door slam', model: 'second-sound' }, exec('unapproved-sound')), /已经尝试过/);
  await assert.rejects(audioTool.execute({ prompt: 'Door closing', model: 'broken' }, exec('adjusted-sound')),
    { submissionState: 'rejected', message: /还可重试 2 次/ });
  await assert.rejects(audioTool.execute({ prompt: 'Ambiguous', model: 'broken' }, exec('unknown-sound')),
    { submissionState: 'unknown', status: 503 });
  await assert.rejects(audioTool.execute({ prompt: 'Door closing', model: 'broken' }, exec('duplicate-sound')), /不能重复提交/);
  assert.equal(calls.length, beforeFailure + 3);

  const clipModel = autoVideo.modelOptions[candidate];
  const clipChoices = { ...autoVideo, models: ['broken', 'text-only', 'next-clip'], modelOptions: {
    broken: { ...clipModel, request: { ...clipModel.request, path: '/missing-clip' } }, 'next-clip': clipModel
  } };
  assert.equal((await put('video', clipChoices, {}, 'auto')).status, 200);
  await mediaSettings.execute({ kind: 'video' }, exec('clip-choices'));
  await assert.rejects(videoEdit.execute({ prompt: 'Animate the photo', images: [picture.path], model: 'broken' }, exec('failed-clip')),
    /Auto 模型 broken .*（next-clip）/);
  assert.equal(calls.length, beforeFailure + 4);

  const beforeLimitChange = calls.length;
  const unrestrictedAudio = { prompt: 'Door slam', model: 'second-sound', output_count: undefined, output_index: undefined };
  const savedLimit = await put('audio', soundChoices, {}, 'auto', false);
  assert.equal(savedLimit.status, 200);
  const savedConfig = (await savedLimit.json()).config;
  assert.equal(savedConfig.audio.outputLimit, false);
  assert.equal(savedConfig.video.outputLimit, true);
  const disabledHandoff = await audioTool.execute(unrestrictedAudio, exec('disabled-handoff'));
  assert.equal(disabledHandoff.needsSettings, true);
  assert.equal(disabledHandoff.settings.changes.outputLimit, false);
  assert.equal((await audioTool.execute(unrestrictedAudio, exec('disabled-first'))).model, 'second-sound');
  assert.equal((await audioTool.execute(unrestrictedAudio, exec('disabled-again'))).model, 'second-sound');
  assert.equal((await put('audio', soundChoices, {}, 'auto', true)).status, 200);
  const enabledHandoff = await audioTool.execute(unrestrictedAudio, exec('enabled-handoff'));
  assert.equal(enabledHandoff.settings.changes.outputLimit, true);
  await assert.rejects(audioTool.execute(unrestrictedAudio, exec('enabled-missing')), /output_count/);
  userRequest();
  assert.ok((await audioTool.execute({ ...unrestrictedAudio, output_count: 2, output_index: 1 }, exec('enabled-batch'))).batch_confirmation);
  assert.equal(calls.length, beforeLimitChange + 2);

  const imageConfigFile = path.join(home, 'mo-image', 'config.json');
  const imageSettings = JSON.parse(await readFile(imageConfigFile, 'utf8'));
  imageSettings.defaults.proactiveRead = true;
  await writeFile(imageConfigFile, JSON.stringify(imageSettings));
  const { audio: updatedAudio, video: updatedVideo } = await mediaSettings.execute({ refresh: true }, exec('proactive-read'));
  assert.equal(updatedAudio.proactiveRead, true);
  assert.equal(updatedVideo.proactiveRead, true);
  assert.deepEqual(audioTool.output.render({}, { path: '/audio.mp3' }), [{ type: 'text', text: '生成音频本地路径：/audio.mp3' }]);
  assert.deepEqual(videoEdit.output.render({}, { path: '/video.mp4' }), [{ type: 'text', text: '生成视频本地路径：/video.mp4' }]);

  const proactiveAudio = await audioTool.execute({ model: 'second-sound', prompt: 'Proactive speech.', output_count: 1, output_index: 1 }, exec('proactive-audio'));
  assert.deepEqual(proactiveAudio.file, { attachmentId: proactiveAudio.file.attachmentId, name: path.basename(proactiveAudio.path), bytes: audio.length });
  assert.ok(proactiveAudio.file.attachmentId);
  assert.deepEqual(audioTool.output.render({}, proactiveAudio), [
    { type: 'text', text: `生成音频本地路径：${proactiveAudio.path}` },
    { type: 'file', attachment: proactiveAudio.file }
  ]);
  const proactiveVideo = await videoEdit.execute({ model: 'next-clip', prompt: 'Proactive clip.', images: [picture.path], output_count: 1, output_index: 1 }, exec('proactive-video'));
  assert.deepEqual(proactiveVideo.file, { attachmentId: proactiveVideo.file.attachmentId, name: path.basename(proactiveVideo.path), bytes: video.length });
  assert.ok(proactiveVideo.file.attachmentId);
  assert.deepEqual(videoEdit.output.render({}, proactiveVideo), [
    { type: 'text', text: `生成视频本地路径：${proactiveVideo.path}` },
    { type: 'file', attachment: proactiveVideo.file }
  ]);
  await tools.get('mo_image_settings').execute({ refresh: true }, exec('proactive-image-settings'));
  const proactiveImage = await imageTool.execute({ prompt: 'A proactive tree.' }, exec('proactive-image'));
  assert.ok(proactiveImage.image?.attachmentId);
  assert.match(proactiveImage.image.mediaType, /^image\//);
  const proactiveImageBlocks = imageTool.output.render({}, proactiveImage);
  assert.ok(proactiveImageBlocks.some((block) => block.type === 'text' && block.text.includes(proactiveImage.path)));
  assert.ok(proactiveImageBlocks.some((block) => block.type === 'image' && block.attachment.attachmentId === proactiveImage.image.attachmentId));
});
