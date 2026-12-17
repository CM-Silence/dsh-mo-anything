import test from 'node:test';
import assert from 'node:assert/strict';
import { matchCanvasCapabilities as match, normalizeCanvasCapabilities, matchCanvasBatch } from '../lib/canvas-capabilities.js';
import { canvasVideoSchema, canvasSceneLimit } from '../lib/canvas-bridge.js';
import { normalizeConfig } from '../lib/config-store.js';
import { createMediaBridge } from '../lib/media-bridge.js';
import { mediaModelOptions } from '../lib/media-config.js';
import { generateMedia, MEDIA_PRESETS } from '../lib/media-providers.js';
import { prepareEdit, resolveAdapter, PROVIDER_PRESETS } from '../lib/adapters.js';

const saved = { canvasCapabilities: { mode: 'auto' } };
const empty = { providers: [], active: {} };

test('every named built-in preset has a local suggestion in its own protocol', () => {
  const presets = [
    ...PROVIDER_PRESETS.map(preset => ['image', preset]),
    ...Object.entries(MEDIA_PRESETS).map(([protocol, preset]) => [preset.kind, { ...preset, protocol }])
  ];
  for (const [kind, preset] of presets) {
    if (!preset.models?.length) continue;
    const batch = matchCanvasBatch(kind, preset);
    for (const id of preset.models) {
      assert.equal(batch.updates[id]?.canvasCapabilities?.mode, 'auto', [kind, preset.adapter || preset.protocol, id].join(' / '));
    }
    const models = preset.catalogModels || preset.models;
    const visible = matchCanvasBatch(kind, { ...preset, models, names: preset.catalogNames });
    for (const id of models) {
      assert.equal(visible.updates[id]?.canvasCapabilities?.mode, 'auto', [preset.protocol, id, preset.catalogNames?.[id]].join(' / '));
    }
  }
  for (const id of ['Kling', 'MiniMaxMusic', 'online-tts', 'TextToVoice', 'kokoro', 'fun-music']) {
    assert.equal(match('audio', id, '', 'custom-audio'), undefined, id);
  }
  assert.equal(match('audio','Kling','','tencent-vod-sfx')?.audios, 0);
  assert.equal(match('video','viduq1-text')?.firstFrame, false);
  assert.equal(match('video','viduq1-text')?.lastFrame, false);
  assert.equal(match('video','ep-001','Wan 2.7'), undefined);
  assert.equal(match('video','wan2.7-t2v','Wan 2.7 I2V'), undefined);
  assert.equal(match('video','viduq1-image','Vidu Q1'), undefined);
});

test('local canvas matching separates versions, aliases, model kinds and host protocols', () => {
  const cases = [
    ['relay/OpenAI:GPT_Image-2.5-flare-2026-09-08', 16], ['gpt-image-1-mini', 16],
    ['Google/Gemini_3.1_Flash_Image_Preview', 14], ['Nano Banana Pro', 14], ['nano_banana_2', 14],
    ['gemini-2.5-flash-image', 3], ['gemini-nano-banana-3', 14],
    ['豆包-Seedream-4-5@20261128', 14], ['doubao-seedream-5-0-flash-260915', 10],
    ['Qwen/Qwen-Image-Edit-2511', 3], ['Qwen-Image-Edit', 1], ['Qwen-Image-2.1-Turbo', 10],
    ['qwen-image-3.0-pro', 3], ['qwen-image-plus', 0], ['wan2.6-image', 4],
    ['black-forest-labs/FLUX.2-pro', 8], ['flux-2-klein-4b', 4], ['flux-kontext-pro', 1],
    ['recraftv4_1', 1], ['recraftv3', 1], ['wan2.6-t2i', 0], ['wan2.7-image-pro', 9], ['wanx2.1-t2i-turbo', 0], ['hy-image-v3.5-preview', 16],
    ['fal-ai/flux-pro/kontext', 1], ['FLUX.1-dev', 0], ['ideogram-4-transparent', 0], ['MOSS-Image-SFT-1.0', 0],
    ['flux-3-image', 10], ['ideogram-4-6', 5], ['MiniMax-H3-Image-Highspeed', 16]
  ];
  for (const [name, max] of cases) assert.equal(match('image', name)?.images, max, name);
  for (const [name, images, videos] of [
    ['proxy/SEEDANCE_2.5_flash', 10, 5], ['doubao-seedance-2-5-260628', 30, 10],
    ['seedance-2.0', 9, 3], ['wan3.0-video-prime', 10, 5], ['MiniMax-H3-Highspeed', 9, 3],
    ['gemini-omni-1.2-flash', 6, 3], ['Kling-4.0', 10, 5], ['cogvideox-3', 0, 0]
  ]) {
    const actual = match('video', name);
    assert.deepEqual([actual?.images, actual?.videos], [images, videos], name);
  }
  assert.equal(match('image', 'ep-888', '千问图像 2.1 Pro').images, 10);
  assert.equal(match('image', 'gemini-3.1-flash-lite-image').images, 1);
  assert.equal(match('image', 'Nano Banana 2 Lite').images, 1);
  assert.equal(match('image', 'ep-888', '即梦 Seedream 5.0 Pro（官方）').images, 10);
  assert.equal(match('video', 'ep-888', '可灵 Kling 4.0').images, 10);
  assert.equal(match('image', 'ＧＰＴ－ＩＭＡＧＥ－１．５', 'GPT Image').images, 16);
  assert.equal(match('image', 'auto', 'gpt-image-2'), undefined);
  assert.equal(match('image', ' AUTO ', 'gpt-image-2'), undefined);
  assert.equal(match('image', 'moss-image-sft-3.5', 'gpt-image-2'), undefined);
  assert.equal(match('video', 'ep-889', 'Seedance 2.5 Flash').videos, 5);
  assert.ok(match('image', 'gpt-image-2', '', 'openai-images').mask);
  assert.equal(match('image', 'gpt-image-2', '', 'openai-responses').mask, false);
  assert.equal(match('image', 'gpt-image-2', '', 'comfyui'), undefined);
  assert.equal(match('audio', 'gpt-4o-mini-tts-2025-12-15').audios, 0);
  for (const name of ['gpt-image-3','gpt-image-2.50','fauxgpt-image-2','seedream-5.9','gpt-image-1-or-gpt-image-2',
    'gemini-3-pro','gpt-image-1-unrecognized','auto','', 'qwen-image-edit-9999', 'unknown', '__proto__']) {
    assert.equal(match('image', name), undefined, name);
  }
  assert.equal(match('image','gpt-image-3','GPT Image 2'), undefined);
  assert.equal(match('image','gpt-image-2','Qwen Image 2.1'), undefined);
  assert.equal(match('image','gpt-image-2','GPT Image 3'), undefined);
  assert.equal(match('video','seedance-2.50'), undefined);
  assert.equal(match('image','seedance-2.5'), undefined);
  assert.equal(match('video','MiniMax-H3-Image'), undefined);
  assert.equal(match('image','core'), undefined);
  assert.equal(match('image','core','','stability').images,0);
  assert.equal(match('image','fal-ai/flux-2-pro','','fal').images,9);
  assert.equal(match('image','flux-2-pro','','bfl').images,8);
  assert.equal(match('video','wan2.7-i2v').generate,false);
  for (const model of ['eleven_v4','eleven_multilingual_v2','eleven_text_to_sound_v3','music_v2_5',
    'qwen3-tts-flash','gemini-3.8-flash-lite-tts','speech-2.8-turbo']) {
    assert.equal(match('audio',model)?.audios,0,model);
  }
});

test('retired official IDs are excluded only at their issuing service, including during catalog refresh',async()=>{
  for (const [adapter,baseUrl,ids,current] of [
    ['openai-images','https://api.openai.com/v1',['gpt-image-1','gpt-image-1.5-2025-12-16','gpt-image-1-mini','chatgpt-image-latest'],'gpt-image-2.6-flare'],
    ['google-gemini','https://generativelanguage.googleapis.com/v1beta',['gemini-3.1-flash-image-preview','models/gemini-3-pro-image-preview'],'gemini-3-pro-image']
  ]) {
    const draft={adapter,baseUrl,models:[...ids,current]};
    const batch=matchCanvasBatch('image',draft);
    assert.deepEqual(Object.keys(batch.updates),[current]);
    assert.equal(batch.unmatched,ids.length);
    for(const id of ids) {
      assert.equal(match('image',id,'',adapter,baseUrl),undefined);
      assert.ok(match('image',id,'',adapter,baseUrl.replace('.com/','.com.test/')));
      const setup=imageSetup(adapter,id,saved,{baseUrl});
      assert.equal((await setup.bridge.catalog()).models[0]?.unavailable,true);
      await assert.rejects(setup.generate({}),{code:'modelMissing'});
    }
  }
});

test('bulk leaves manual and unknown entries untouched, manual values are whitelisted and bounded', () => {
  const draft = { models: ['gpt-image-2','seedream-4.5','other','auto'], adapter:'openai-images',
    modelOptions: { 'gpt-image-2': { size:{mode:'none'}, locked:{image:true} },
      'seedream-4.5': {canvasCapabilities:{mode:'manual',images:4}} } };
  const before = structuredClone(draft);
  const result = matchCanvasBatch('image', draft);
  assert.deepEqual(draft, before);
  assert.deepEqual(result, {count:1,skipped:1,unmatched:1,updates:{
    'gpt-image-2':{ ...draft.modelOptions['gpt-image-2'], ...saved }
  }});
  assert.deepEqual(normalizeCanvasCapabilities('image',{mode:'manual',images:90,mask:true,token:'ignored',videos:4}),
    {mode:'manual',images:16,generate:true,mask:true,outpaint:false});
  assert.deepEqual(normalizeCanvasCapabilities('image',{mode:'manual',images:-1,mask:true}),
    {mode:'manual',images:0,generate:true,mask:false,outpaint:false});
  assert.equal(normalizeCanvasCapabilities('video',{mode:'unknown'}),undefined);
});

function imageSetup(adapter, model, entry = saved, more = {}) {
  const provider = { id:'local',name:'Local',baseUrl:'https://example.invalid/v1',adapter,models:[model],
    optionalKey:true,modelOptions:{[model]:entry},...more };
  const config = normalizeConfig({providers:[provider]});
  const bridge = createMediaBridge({readImages:async()=>config,takesUrl:()=>false,
    media:{catalog:async()=>({video:empty,audio:empty})},runImage:async(config,args,exec)=>({args,exec})});
  const generate = override => bridge.generate({kind:'image',providerId:'local',model,prompt:'sample',presetId:'',...override},{});
  return {config,bridge,generate};
}

test('only actual edit transports expose masks, saving canvas options never enables chat fields', async () => {
  const {bridge,config,generate} = imageSetup('openai-images','gpt-image-2');
  const provider = config.providers[0];
  assert.deepEqual(provider.modelOptions['gpt-image-2'],saved);
  const before = structuredClone(config);
  const [m] = (await bridge.catalog()).models;
  assert.deepEqual(m.capabilities.features,['generate','edit','multi_image','inpaint','outpaint']);
  const region = {mode:'inpaint',format:'alpha',mask:'mask.png'};
  const {args,exec} = await generate({images:['a.png'],region});
  assert.deepEqual(exec.canvasRegion,region);
  assert.equal(args.mask,undefined);
  assert.deepEqual(args.images,['a.png']);
  await assert.rejects(generate({images:['a.png'],region:{...region,format:'white'}}),{code:'canvasModeChanged'});
  await assert.rejects(generate({images:['a.png','b.png'],region}),{code:'badReference'});
  assert.deepEqual(config,before);
  const adapter=resolveAdapter(provider,m.model);
  const image={buffer:Buffer.from('first'),contentType:'image/png',filename:'first.png'};
  const render=mask=>prepareEdit(adapter,provider,{model:m.model,prompt:'x',images:[image],canvasMask:mask},[],'image[]').body;
  assert.equal(render().has('mask'),false);
  const masked=render({buffer:Buffer.from('mask')});
  assert.equal(await masked.get('mask').text(),'mask');
  assert.equal([...masked.values()].filter(v=>typeof v !== 'string').length,2);
  for (const [adapter,id,format] of [['ideogram','ideogram-4-6','black'],['a1111','local','white'],['google-gemini','gpt-image-2',undefined]]) {
    const setup=imageSetup(adapter,id);
    assert.equal((await setup.bridge.catalog()).models[0].capabilities.maskFormat,format);
  }
  const noEdit=imageSetup('openai-images','gpt-image-2',saved,{protocolOptions:{edit:'none'}});
  assert.deepEqual((await noEdit.bridge.catalog()).models[0].capabilities.features,['generate']);
  await assert.rejects(noEdit.generate({images:['a.png'],region}),{code:'unsupported'});
  const legacy=imageSetup('openai-images','gpt-image-2',{});
  assert.equal((await legacy.bridge.catalog()).models[0].capabilities,undefined);
  await assert.rejects(legacy.generate({images:['a.png'],region}),{code:'canvasModeChanged'});
});

test('image ceilings, edit-only models and ComfyUI slot types are enforced by the bridge', async () => {
  const setup=imageSetup('openai-images','Qwen-Image-Edit-2511');
  await assert.rejects(setup.generate({}),{code:'referenceRequired'});
  await assert.rejects(setup.generate({images:['a','b','c','d']}),{code:'badCount'});
  const canvasCapabilities={mode:'manual',generate:false,images:2,mask:true,outpaint:true};
  const workflow=title=>JSON.stringify({
    1:{class_type:'LoadImage',inputs:{image:'{{image_1}}'},_meta:{title:'Source'}},
    2:{class_type:'LoadImage',inputs:{image:'{{image_2}}'},_meta:{title}}
  });
  const refs=imageSetup('comfyui','graph',{canvasCapabilities,workflow:workflow('Style')});
  assert.equal((await refs.bridge.catalog()).models[0].capabilities.maskFormat,undefined);
  const mask=imageSetup('comfyui','graph',{canvasCapabilities,workflow:workflow('Mask')});
  assert.equal((await mask.bridge.catalog()).models[0].capabilities.maskFormat,'white');
  await mask.generate({images:['subject.png'],region:{mode:'outpaint',format:'white',mask:'mask.png'}});
  await assert.rejects(mask.generate({images:['subject.png']}),{code:'badCount'});
});

function videoSetup(protocol, model, entry = saved, name = '') {
  const provider={id:'v',protocol,name:'Video',models:[model],names:{[model]:name},modelOptions:{[model]:entry}};
  const media = {
    catalog:async()=>({video:{providers:[provider]},audio:empty}),
    describe:({canvas})=>{
      const id=canvas ? canvasVideoSchema(provider,model,MEDIA_PRESETS[protocol]) : model;
      const resolved=mediaModelOptions(provider,model,id);
      return { resolved, current:{ payload:{imageModes:resolved.imageModes,videoReference:resolved.videoReference} } };
    },
    generate:async(_kind,_provider,_model,args)=>args
  };
  const bridge=createMediaBridge({readImages:async()=>({...empty,defaults:{}}),media});
  const generate=override=>bridge.generate({kind:'video',providerId:'v',model,presetId:'',prompt:'test',...override},{});
  return {bridge,provider,generate};
}

test('time/role combinations rejected before video calls, including provider defaults and override attempts', async () => {
  const pair={images:['a','b'],imageMode:'first_last_frames'};
  const omni=videoSetup('google-video','gemini-omni-1.2-flash',{...saved,options:{duration:15}});
  await assert.rejects(omni.generate(pair),{code:'canvasFrameDuration'});
  await assert.rejects(omni.generate({videos:['one','two']}),{code:'canvasVideoDuration'});
  await omni.generate({...pair,options:{duration:10}});
  await assert.rejects(omni.generate({...pair,images:['a']}),{code:'badCount'});
  const manual=videoSetup('google-video','gemini-omni-1.2-flash',{
    canvasCapabilities:{mode:'manual',images:1,firstFrame:false,lastFrame:false,videos:9,duration:8}});
  const [model]=(await manual.bridge.catalog()).models;
  assert.deepEqual(model.inputs.image.modes,{reference:1});
  assert.equal(model.inputs.video.max,3);
  assert.equal((await manual.generate({images:['a']})).image_mode,'reference');
  await assert.rejects(manual.generate({images:['a'],options:{duration:9}}),{code:'canvasDuration'});
  await assert.rejects(manual.generate(pair),{code:'badCount'});
  const off=videoSetup('google-video','gemini-omni-1.2-flash',{ ...saved,referenceEnabled:{image:false,video:false} });
  assert.deepEqual((await off.bridge.catalog()).models[0].capabilities.features,['generate']);
  const wan=videoSetup('dashscope-wan3','wan3.0-video');
  await assert.rejects(wan.generate({videos:['https://example.test/1.mp4'],options:{duration:30}}),{code:'canvasDuration'});
});

test('a deployment ID with an unambiguous display alias keeps its real wire ID and chat contract',async()=>{
  const model='ep-12345';
  const {provider,bridge}=videoSetup('seedance-ark',model,saved,'Seedance 2.5');
  const before=mediaModelOptions(provider,model);
  const [m]=(await bridge.catalog()).models;
  assert.equal(m.model,model);
  assert.equal(m.inputs.image.modes.reference,30);
  assert.equal(m.inputs.video.max,10);
  assert.deepEqual(before,mediaModelOptions({...provider,modelOptions:{}},model));
  assert.deepEqual(before.imageModes,{});
  const schemaModel=canvasVideoSchema(provider,model,MEDIA_PRESETS[provider.protocol]);
  const replies=[Response.json({id:'first'}),Response.json({status:'succeeded',content:{video_url:'https://example.test/a.mp4'}}),
    new Response('result',{headers:{'Content-Type':'video/mp4'}})];
  let body;
  const picture={buffer:Buffer.from('pixel'),contentType:'image/png'};
  await generateMedia({providerId:provider.protocol,model,schemaModel,prompt:'wind',apiKey:'fake',pollIntervalMs:0,
    images:[picture,picture],imageMode:'first_last_frames',fetch:async(_url,init)=>{
      if(!body) body=JSON.parse(init.body);
      return replies.shift();
    }});
  assert.equal(body.model,model);
  assert.deepEqual(body.content.map(c=>c.role).slice(1),['first_frame','last_frame']);
});

test('concrete builders cannot silently truncate canvas input even after a manual override', async () => {
  const manual={canvasCapabilities:{mode:'manual',images:16}};
  for (const [adapter,id,limit] of [['bfl','flux-2-pro',8],['bfl','flux-3-image',10],['recraft','recraftv4',1],
    ['dashscope-qwen-image','qwen-image-2.1-pro',10],['dashscope-qwen-image','qwen-image-3.0-pro',3],
    ['a1111','local',1],['modelscope','Qwen/Qwen-Image-2.1',10]]) {
    const setup=imageSetup(adapter,id,manual);
    const [m]=(await setup.bridge.catalog()).models;
    assert.equal(m.inputs.image?.max,limit,adapter+' '+id);
    await assert.rejects(setup.generate({images:Array(limit+1).fill('ref.png')}),{code:'badCount'});
  }
});

test('scene audio is opt-in for editors, respects disabled and custom fields and serializes native URL objects',async()=>{
  const audios=['https://sample.example/a.wav','https://sample.example/b.mp3'];
  for(const [providerId,model] of [['bailian-scene-audio','qwen-audio-3.1-tts-next'],['doubao-scene-audio','seed-audio-1.0']]){
    const limit=entry=>canvasSceneLimit({protocol:providerId,modelOptions:{[model]:entry}},model,providerId);
    assert.equal(limit({}),0);
    assert.equal(limit(saved),3);
    assert.equal(limit({...saved,referenceFields:{audio:{name:'mine'}}}),0);
    assert.equal(limit({...saved,referenceEnabled:{audio:false}}),0);
    assert.equal(limit({canvasCapabilities:{mode:'manual',audios:1}}),1);
    let body;
    const data={providerId,model,prompt:'two speakers',audios,apiKey:'fake',baseUrl:'https://api.example',
      fetch:async(_url,init)=>{
        if (!body) {
          body=JSON.parse(init.body);
          return Response.json({output:{audio:{url:'https://sample.example/result.wav'}},url:'https://sample.example/result.mp3'});
        }
        return new Response('audio',{headers:{'Content-Type':'audio/mpeg'}});
      }};
    await assert.rejects(generateMedia(data),/参考音频/);
    await assert.rejects(generateMedia({...data,sceneLimit:1}),/参考音频/);
    await generateMedia({...data,sceneLimit:3});
    const payload=providerId==='doubao-scene-audio'?body:body.input;
    assert.deepEqual(payload.references,audios.map(audio_url=>({audio_url})));
    assert.equal(payload.text_prompt,'two speakers');
    if(body.input) assert.equal(body.references,undefined);
  }
});

test('native mixed audio, single last frame, and independent negative / layout capabilities', async () => {
  const url='https://sample.example/reference.mp3';
  const pair={images:['one','two'],imageMode:'first_last_frames'};
  const show=async id=>(await imageSetup('openai-images',id).bridge.catalog()).models[0];
  assert.equal((await show('Z-Image-Turbo')).negative,false);
  const google=imageSetup('google-gemini','gemini-3-pro-image');
  const [gemini]=(await google.bridge.catalog()).models;
  assert.equal(gemini.negative,true);
  assert.equal(gemini.capabilities.negativeMode,'prompt');
  assert.equal((await show('gpt-image-2.6-flare')).capabilities.negativeMode,undefined);
  for (const model of ['gpt-image-2','seedream-4.5','moss-image-sft-1.0','qwen-image-2.1-pro']) {
    assert.equal(match('image', model).negative, false, model);
    await assert.rejects(imageSetup('openai-images',model).generate({negative:'sky'}),{code:'badOption'});
  }
  assert.ok((await show('moss-image-sft-1.0')).capabilities.features.includes('layout'));
  const h=videoSetup('minimax-video','MiniMax-H3');
  const m=(await h.bridge.catalog()).models[0];
  assert.equal(m.inputs.image.modes.last_frame,1);
  assert.equal(m.inputs.audio.max,3);
  await h.generate({images:['tail'],imageMode:'last_frame'});
  await assert.rejects(h.generate({...pair,audios:[url]}),{code:'badMode'});
  await assert.rejects(h.generate({images:Array(9).fill('a'),audios:Array(3).fill(url),videos:['https://sample.example/v.mp4']}),{code:'badCount'});
  const seed=videoSetup('seedance-ark','doubao-seedance-2-0-260128');
  await assert.rejects(seed.generate({audios:[url]}),{code:'canvasAudioVisual'});
  assert.equal((await seed.generate({images:['pic'],audios:[url]})).image_mode,'reference');
  const flash=videoSetup('seedance-ark','ep-123',saved,'Seedance 2.5 Flash');
  const flashModel=(await flash.bridge.catalog()).models[0];
  assert.equal(flashModel.inputs.audio.max,5);
  assert.equal(flashModel.inputs.image.max,10);
  assert.equal(flashModel.inputs.video.max,5);
  await flash.generate({audios:[url]});
  const run=videoSetup('runway-seedance','seedance2_5');
  await assert.rejects(run.generate({audios:[url]}),{code:'unsupported'});
  const disabled=videoSetup('dashscope-wan3','wan3.0-video',{...saved,referenceEnabled:{audio:false}});
  await assert.rejects(disabled.generate({audios:[url]}),{code:'unsupported'});
});

test('video reference URLs use the right envelope and frame role without extending chat',async()=>{
  const url='https://sample.example/a.mp3';
  const mp4='https://sample.example/out.mp4';
  const last={buffer:Buffer.from('pixel'),contentType:'image/png'};
  for(const [providerId,model,accept,done,tail] of [
    ['seedance-ark','doubao-seedance-2-5-260628',{id:'task'},{status:'succeeded',content:{video_url:mp4}}],
    ['dashscope-wan3','wan3.0-video',{output:{task_id:'task'}},{output:{task_status:'SUCCEEDED',video_url:mp4}}],
    ['minimax-video','MiniMax-H3',{task_id:'task'},{task:{status:'succeeded',content:{url:mp4}}}],
    ['minimax-video','MiniMax-H3',{task_id:'task'},{task:{status:'succeeded',content:{url:mp4}}},true]
  ]) {
    const replies=[Response.json(accept),Response.json(done),new Response('clip',{headers:{'Content-Type':'video/mp4'}})];
    let first;
    const request={providerId,model,baseUrl:'https://studio.example',prompt:'evening',apiKey:'test',pollIntervalMs:0,
      ...(tail?{images:[last],imageMode:'last_frame'}:{audios:[url]}),
      fetch:async(_url,init)=>{
        if(!first) first=JSON.parse(init.body);
        return replies.shift();
      }};
    await assert.rejects(generateMedia(request),/参考音频|用途/);
    assert.equal(first,undefined);
    await generateMedia({...request,canvasVideo:{audios:3,tail:true}});
    if(tail) assert.equal(first.content[1].role,'last_frame');
    else if(providerId==='dashscope-wan3') assert.deepEqual(first.input.media,[{type:'reference_audio',url}]);
    else assert.deepEqual(first.content[1],{type:'audio_url',role:'reference_audio',audio_url:{url}});
  }
});
