import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSpectrumFrame,validateSpectrumFrame,parseSpectrumFrame,captureAnalyserSpectrum,spectrumDisplayBands} from '../src/audio-spectrum.mjs';
const now=Date.parse('2026-12-05T12:00:00.000Z');
const fixture=()=>buildSpectrumFrame({frequencyBytes:Uint8Array.from({length:128},(_,i)=>i*2),source:'steel-master',
 capturedAt:new Date(now).toISOString(),sampleRateHz:48000,fftSize:256,minDecibels:-100,maxDecibels:-30});
test('W03 audio aggregates exactly 64 display bands and transfers only features',()=>{
 const f=fixture();assert.equal(f.bands.length,64);assert.equal(f.bands[0],1);assert.equal(f.bands[63],253);
 assert.equal(f.authority,'NONE');assert.equal(f.verification,'UNVERIFIED');assert.ok(Object.isFrozen(f.bands));
 assert.deepEqual(parseSpectrumFrame(JSON.stringify(f)),f);
 assert.ok(Math.abs(spectrumDisplayBands(f)[63]-253/255)<1e-6);
 assert.equal(Object.hasOwn(f,'frequencyBytes'),false);
});
test('W03 audio rejects unexpected authority, raw data, and malformed bands',()=>{
 const f=fixture();assert.throws(()=>validateSpectrumFrame({...f,authority:'ALLOW'}),/INVALID/);
 assert.throws(()=>validateSpectrumFrame({...f,pcm:[0]}),/INVALID/);
 assert.throws(()=>validateSpectrumFrame({...f,bands:Array(64)}),/INVALID/);
 assert.throws(()=>validateSpectrumFrame({...f,bands:[...f.bands.slice(0,63),256]}),/INVALID/);
 const getter=[...f.bands];Object.defineProperty(getter,'0',{get(){throw Error('getter invoked')}});
 assert.throws(()=>validateSpectrumFrame({...f,bands:getter}),/SPECTRUM_BANDS_INVALID/);
});
test('W03 audio validates time, fft, calibration range and import limit',()=>{
 const f=fixture();assert.throws(()=>validateSpectrumFrame({...f,capturedAt:'2026-02-31T00:00:00.000Z'}),/INVALID/);
 assert.throws(()=>validateSpectrumFrame({...f,maxDecibels:-110}),/INVALID/);
 assert.throws(()=>validateSpectrumFrame({...f,fftSize:129}),/INVALID/);
 assert.throws(()=>parseSpectrumFrame('x'.repeat(8193)),/INPUT_LIMIT/);
 assert.throws(()=>parseSpectrumFrame('not JSON'),/JSON_INVALID/);
});
test('W03 audio capture reads frequency only and rejects inactive analyser',()=>{
 let calls=0;
 const a={fftSize:256,frequencyBinCount:128,context:{state:'running',sampleRate:48000},minDecibels:-100,maxDecibels:-30,
 getByteFrequencyData(bytes){calls++;bytes.fill(128);}};
 const f=captureAnalyserSpectrum(a,'steel-master',()=>now);assert.equal(calls,1);assert.ok(f.bands.every(x=>x===128));
 a.context.state='suspended';assert.throws(()=>captureAnalyserSpectrum(a,'steel-master',()=>now),/UNAVAILABLE/);assert.equal(calls,1);
});
