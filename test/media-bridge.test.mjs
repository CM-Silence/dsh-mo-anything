import test from 'node:test';
import assert from 'node:assert/strict';
import { createMediaBridge } from '../lib/media-bridge.js';
import { normalizeConfig, resolveSizeRequest } from '../lib/config-store.js';

function example() {
  const config = normalizeConfig({
    active: { providerId:'local',model:'prompt-only' },
    defaults: { auto:true, promptPresetId:'fixed', promptPresets:{ image:[{ id:'fixed', name:'Fixed', content:'Keep this' }] } },
    providers:[
      { id:'local', name:'Comfy', adapter:'comfyui', baseUrl:'http://127.0.0.1:8188',
        models:['prompt-only','two-images'], optionalKey:true,
        modelOptions:{
          'prompt-only': { workflow:'{"1":{"class_type":"SaveImage"}}', mapping:{image:null} },
          'two-images': {
            workflow: JSON.stringify({
              1:{ class_type:'LoadImage',inputs:{ image:'{{image_2}}' },_meta:{ title:'Style' } },
              2:{ class_type:'LoadImage',inputs:{ image:'{{image_1}}' },_meta:{ title:'Subject' } },
              3:{ class_type:'KSampler',inputs:{ steps:24, cfg:3.5, sampler_name:'euler', seed:10 } }
            }),
            params:[
              { node:'3',input:'steps',type:'INT',expose:true },
              { node:'3',input:'cfg',type:'FLOAT',expose:true },
              { node:'3',input:'seed',type:'INT',expose:false },
              { node:'3',input:'sampler_name',type:'enum',options:['euler','heun'],expose:true },
              { node:'2',input:'image',name:'subject_path',type:'STRING',expose:true }
            ]
          }
        }
      },
      { id:'fixed-sizes',name:'Size picker',adapter:'openai-images',baseUrl:'https://example.org/v1',
        models:['dall-e-3','seedream-4-5','gpt-image-1'],optionalKey:true },
      { id:'ratio',name:'Aspect picker',adapter:'google-gemini',baseUrl:'https://generativelanguage.googleapis.com/v1beta',
        models:['gemini-3-pro-image'],key:'fake-bridge-key' }
    ]
  });
  const empty = { active:{},providers:[] };
  const bridge = createMediaBridge({
    readImages:async()=>config,takesUrl:()=>false,media:{catalog:async()=>({video:empty,audio:empty})},
    runImage:async(snapshot,args)=>({snapshot,args})
  });
  return {config,bridge};
}

test('canvas capabilities follow the real ComfyUI workflow and exposed inputs',async()=>{
  const {bridge}=example();
  const {models}=await bridge.catalog();
  const plain=models.find(m=>m.model==='prompt-only');
  const pair=models.find(m=>m.model==='two-images');
  assert.ok(!plain.unavailable && !pair.unavailable);
  assert.equal(plain.inputs.image,undefined);
  assert.equal(pair.inputs.image.exact,2);
  assert.equal(pair.inputs.image.max,2);
  assert.deepEqual(Object.keys(pair.options),['steps','cfg','sampler_name']);
  assert.deepEqual(pair.options.sampler_name.choices,['euler','heun']);
  assert.doesNotMatch(JSON.stringify(models),/fake-bridge-key|localhost|Subject.*class_type|127\.0\.0\.1/);
  const request={kind:'image',providerId:'local',model:'two-images',prompt:'new',presetId:'',images:['a.png','b.png']};
  const options={steps:15,cfg:6.5,sampler_name:'euler'};
  const {args}=await bridge.generate({...request,options},{});
  assert.deepEqual(args.params,options);
  await assert.rejects(()=>bridge.generate({...request,images:['a.png']},{}),{code:'badCount'});
  await assert.rejects(()=>bridge.generate({...request,model:'prompt-only'},{}),{code:'unsupported'});
  await assert.rejects(()=>bridge.generate({...request,options:{seed:5}},{}),{code:'badOption'});
  await assert.rejects(()=>bridge.generate({...request,options:{sampler_name:'hidden'}},{}),{code:'badOption'});
});

test('aspect, resolution and preset overrides are per request and do not mutate chat state',async()=>{
  const {config,bridge}=example();
  const before=JSON.stringify(config);
  const {models}=await bridge.catalog();
  const model=models.find(m=>m.providerId==='ratio');
  assert.ok(model.aspects?.includes('16:9'),JSON.stringify(model));
  assert.ok(model.tiers?.includes('2K'));
  assert.equal(model.customSize,false);
  assert.equal(model.sizes,undefined);
  const req={kind:'image',providerId:'ratio',model:model.model,presetId:'',prompt:'new',aspect:'16:9',tier:'2K'};
  const {snapshot,args}=await bridge.generate(req,{});
  const provider=config.providers.find(p=>p.id==='ratio');
  const size=resolveSizeRequest(provider,req.model,snapshot.defaults,args);
  assert.equal(size.aspect,'16:9');
  assert.equal(size.tier,'2K');
  assert.equal(snapshot.defaults.promptPresetId,'');
  assert.deepEqual(snapshot.active,{providerId:'ratio',model:req.model});
  await assert.rejects(()=>bridge.generate({...req,aspect:'7:1234'},{}),{code:'badOption'});
  await assert.rejects(()=>bridge.generate({...req,aspect:'',tier:'',size:'1024x1024'},{}),{code:'badOption'});
  await assert.rejects(()=>bridge.generate({...req,tier:'invalid'},{}),{code:'badOption'});
  await assert.rejects(()=>bridge.generate({...req,model:'auto'},{}),{code:'modelMissing'});
  assert.equal(JSON.stringify(config),before);
});

test('fixed-size models reject hand-typed sizes while other policies keep custom support',async()=>{
  const {bridge}=example();
  const {models}=await bridge.catalog();
  const select=id=>models.find(m=>m.model===id);
  assert.equal(select('dall-e-3').customSize,false);
  assert.deepEqual(select('dall-e-3').sizes,['1024x1024','1792x1024','1024x1792']);
  const req={kind:'image',providerId:'fixed-sizes',model:'dall-e-3',presetId:'',prompt:'new',size:'1200x1200'};
  await assert.rejects(()=>bridge.generate(req,{}),{code:'badOption'});
  assert.equal((await bridge.generate({...req,size:'1792x1024'},{})).args.size,'1792x1024');
  assert.equal(select('seedream-4-5').customSize,true);
  assert.ok(select('seedream-4-5').sizes.length>1);
  assert.equal(select('gpt-image-1').customSize,true);
  assert.equal((await bridge.generate({...req,model:'gpt-image-1'},{})).args.size,'1200x1200');
});
