import path from 'node:path';

// Source files from the last bundled release (v0.4.0). Sizes and SHA-256 refer to the final, uncompressed files.
export const READER_SOURCE = 'https://raw.githubusercontent.com/CM-Silence/dsh-mo-anything/854892ec93d95ccd61ef50e17ac1f6340246a173/';

const windows = {
  'avcodec-63.dll': { bytes: 5727103, sha256: '39a23727adcfda1cfb481441f312b8909b0c42e2ed766ce88cf3df07b9e65779' },
  'avdevice-63.dll': { bytes: 74168, sha256: '5fbcc90f3142475076e65faeb2a40188271686ade0b48ab3c4084835e3064008' },
  'avfilter-12.dll': { bytes: 249991, sha256: 'e0f050f9d0af21c76e471a06700b7a2f3db82c695f3613329639814a467cf29c' },
  'avformat-63.dll': { bytes: 829613, sha256: '2def00affa2f6084326920c3fae15288050b6431ecdda33f8235ee98f8f5c77b' },
  'avutil-61.dll': { bytes: 696025, sha256: 'd15049afec2add2bd180745bd9f33cdd5de2bbfa332cfd4deb10b97894370f48' },
  'ffmpeg.exe': { bytes: 398336, sha256: '05e70c1fef8cd4bbe6c2c59431d3a45eb5dedda47df8f65b1cd94f997ac9059e' },
  'ffprobe.exe': { bytes: 188928, sha256: '0360bd879ad6281dea548241c218acb3cde33df27db26ff919ac2c031aefee80' },
  'libdav1d-7.dll': { bytes: 1929830, sha256: 'bbe67862f77c22f6f509684207b5363542e5b52c1a1faa354e12a11d072ad766' },
  'libwinpthread-1.dll': { bytes: 63678, sha256: '2b3136c1d085fdb84e0b55c7a7e004672f35d576e4eff7fb2bef0b5899a781b7' },
  'swresample-7.dll': { bytes: 109346, sha256: '7bab28924fdf56e3595d5e8c0fb513d8cda1d60d66b6647277fb2997d3bc54b2' },
  'swscale-10.dll': { bytes: 932729, sha256: 'da904bc2a72bacb3bee084da406d6c05bf7b857b42ebfb5b32a7512e931548a5' }
};

const posix = {
  'darwin-arm64': {
    'ffmpeg': { bytes: 8656728, sha256: '464011410f9a47e4bd964ea5452756012f74a3a0b3268549e30e20c9eadadf7a' },
    'ffprobe': { bytes: 8479464, sha256: '5c13f47324f4188cb018f9ed24aa85f3e21329448c1dc196ad76b5a81d79d2dc' }
  },
  'darwin-x64': {
    'ffmpeg': { bytes: 12250206, sha256: '333497b9c2caff19f833df4f66228a125093dc2369593b8fe7a8dba142bfb41d' },
    'ffprobe': { bytes: 12077932, sha256: 'a20866f70f8c205f0657eaab254f4937c4c30e756446780a3d23a19d97107123' }
  },
  'linux-arm64': {
    'ffmpeg': { bytes: 8149360, sha256: '9e3a4b17349cebd7cbee6c2bec5ae495aea58da25b02130203681f9d818d8a1b' },
    'ffprobe': { bytes: 7987384, sha256: '6b0d9764dffd62730e625eb534cd1d503c620738dd85903be2bd9045981986d6' }
  },
  'linux-x64': {
    'ffmpeg': { bytes: 10635600, sha256: '613be1dcffd7caf62ee25ccc6f433d94d4f870d835c57495274b8625b9d4b2cf' },
    'ffprobe': { bytes: 10467632, sha256: 'a3bd0ab772f23ed0ade11816f684f8ee4db2622ae656c5f2586cfb0cae75aa96' }
  }
};

// Keep the original cache keys independent of the plugin version.
export function toolAssets(directory, tool, platform = `${process.platform}-${process.arch}`) {
  const source = `vendor/ffmpeg/bin/${platform}/`;
  const cache = path.join(directory, 'media-tools');
  if (platform === 'win32-x64') {
    const files = [...Object.keys(windows).filter((name) => name.endsWith('.dll')), tool + '.exe'];
    return files.map((name) => ({ ...windows[name], parts: [source + name],
      target: path.join(cache, platform, name), executable: name.endsWith('.exe') }));
  }
  const spec = posix[platform]?.[tool];
  return spec ? [{ ...spec, parts: [source + tool + '.gz'], gzip: true, executable: true,
    target: path.join(cache, tool + '-' + spec.sha256.slice(0, 16)) }] : [];
}

export function modelAssets(directory, mode) {
  const cache = path.join(directory, 'audio-reader-models');
  const folder = mode === 'events' ? 'zipformer-small-int8' : 'whisper-base-int8';
  const source = `audio-models/${folder}/`;
  const file = (name, bytes, sha256) => ({ bytes, sha256, parts: [source + name], target: path.join(cache, folder, name) });
  if (mode === 'events') return {
    model: file('model.int8.onnx', 27038066, '69304b8a1b96bbe6b7d16c24079f0732c65faf3568a14cb82a8238c709afe76c'),
    labels: file('class_labels_indices.csv', 14675, 'cdd1049833c4b86127c2773ac0d14a2754b6a6d0d1798002ed5c66e699708429')
  };
  if (mode !== 'transcribe') return {};
  const sha256 = '9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d';
  return {
    encoder: file('base-encoder.int8.onnx', 29120534, '0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11'),
    tokens: file('base-tokens.txt', 816730, 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126'),
    decoder: { bytes: 130672026, sha256, gzip: true,
      parts: ['01', '02'].map((part) => source + 'base-decoder.int8.onnx.gz.' + part),
      target: path.join(cache, `whisper-base-decoder-int8-${sha256.slice(0, 16)}.onnx`) }
  };
}
