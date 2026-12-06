/** W03: portable STEEL/AURA spectrum observation; never raw PCM or execution authority. */
export const SPECTRUM_SCHEMA = '3xt-audio-spectrum/v1';
export const SPECTRUM_BANDS = 64;
const LIMIT = 8192;
const FFT = new Set([256,512,1024,2048,4096]);
const SOURCES = new Set(['steel-master','local-audio']);
const fail = code => { throw new Error(code); };
const exact = (v,keys) => v !== null && typeof v === 'object' &&
  Object.getPrototypeOf(v) === Object.prototype && Reflect.ownKeys(v).length === keys.length &&
  keys.every(k => Object.hasOwn(v,k) && Object.hasOwn(Object.getOwnPropertyDescriptor(v,k),'value'));
const bounded = (n,min,max) => Number.isFinite(n) && n >= min && n <= max;
const byte = n => Number.isSafeInteger(n) && n >= 0 && n <= 255;

export function validateSpectrumFrame(input) {
  if (!exact(input,['schemaVersion','source','capturedAt','sampleRateHz','fftSize','minDecibels','maxDecibels','bands','verification','authority']) ||
      input.schemaVersion !== SPECTRUM_SCHEMA || !SOURCES.has(input.source) ||
      typeof input.capturedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input.capturedAt) ||
      !Number.isFinite(Date.parse(input.capturedAt)) || new Date(input.capturedAt).toISOString() !== input.capturedAt ||
      !Number.isSafeInteger(input.sampleRateHz) || !bounded(input.sampleRateHz,8000,384000) ||
      !FFT.has(input.fftSize) || !bounded(input.minDecibels,-200,0) ||
      !bounded(input.maxDecibels,-200,0) || input.minDecibels >= input.maxDecibels ||
      input.verification !== 'UNVERIFIED' || input.authority !== 'NONE') fail('SPECTRUM_FRAME_INVALID');
  const bands = input.bands;
  if (!Array.isArray(bands) || Object.getPrototypeOf(bands) !== Array.prototype ||
      bands.length !== SPECTRUM_BANDS || Reflect.ownKeys(bands).length !== SPECTRUM_BANDS+1) fail('SPECTRUM_BANDS_INVALID');
  const copy = [];
  for (let i=0;i<SPECTRUM_BANDS;i++) {
    const d=Object.getOwnPropertyDescriptor(bands,String(i));
    if (!d || !Object.hasOwn(d,'value') || !byte(d.value)) fail('SPECTRUM_BANDS_INVALID');
    copy.push(d.value);
  }
  return Object.freeze({schemaVersion:SPECTRUM_SCHEMA,source:input.source,capturedAt:input.capturedAt,
    sampleRateHz:input.sampleRateHz,fftSize:input.fftSize,minDecibels:input.minDecibels,maxDecibels:input.maxDecibels,
    bands:Object.freeze(copy),verification:'UNVERIFIED',authority:'NONE'});
}

export function parseSpectrumFrame(text) {
  if (typeof text !== 'string' || text.length > LIMIT || new TextEncoder().encode(text).length > LIMIT)
    fail('SPECTRUM_INPUT_LIMIT');
  let input;
  try { input=JSON.parse(text); } catch { fail('SPECTRUM_JSON_INVALID'); }
  return validateSpectrumFrame(input);
}

/** Bytes are Web Audio's dB-scaled display bins, not linear amplitude, energy or PCM. */
export function buildSpectrumFrame({frequencyBytes,source,capturedAt,sampleRateHz,fftSize,minDecibels,maxDecibels}={}) {
  if (!(frequencyBytes instanceof Uint8Array) || !FFT.has(fftSize) || frequencyBytes.length !== fftSize/2)
    fail('SPECTRUM_FFT_INVALID');
  const width=frequencyBytes.length/SPECTRUM_BANDS;
  const bands=[];
  for(let band=0;band<SPECTRUM_BANDS;band++){
    let sum=0;
    for(let i=band*width;i<(band+1)*width;i++) sum+=frequencyBytes[i];
    bands.push(Math.round(sum/width));
  }
  return validateSpectrumFrame({schemaVersion:SPECTRUM_SCHEMA,source,capturedAt,sampleRateHz,fftSize,
    minDecibels,maxDecibels,bands,verification:'UNVERIFIED',authority:'NONE'});
}

/** Only call from an explicit user action on an already-authorized local analyser. */
export function captureAnalyserSpectrum(analyser,source,now=Date.now) {
  if (!analyser || !FFT.has(analyser.fftSize) || analyser.frequencyBinCount !== analyser.fftSize/2 ||
      typeof analyser.getByteFrequencyData !== 'function' || analyser.context?.state !== 'running')
    fail('SPECTRUM_ANALYSER_UNAVAILABLE');
  const bytes=new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(bytes);
  return buildSpectrumFrame({frequencyBytes:bytes,source,capturedAt:new Date(now()).toISOString(),
    sampleRateHz:analyser.context.sampleRate,fftSize:analyser.fftSize,
    minDecibels:analyser.minDecibels,maxDecibels:analyser.maxDecibels});
}

export function spectrumDisplayBands(frame) {
  return Float32Array.from(validateSpectrumFrame(frame).bands,n=>n/255);
}
