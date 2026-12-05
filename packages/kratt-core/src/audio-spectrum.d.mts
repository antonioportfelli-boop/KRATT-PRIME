export type SpectrumFrame = Readonly<{
  schemaVersion: '3xt-audio-spectrum/v1'
  source: 'steel-master' | 'local-audio'
  capturedAt: string
  sampleRateHz: number
  fftSize: number
  minDecibels: number
  maxDecibels: number
  bands: readonly number[]
  verification: 'UNVERIFIED'
  authority: 'NONE'
}>
export const SPECTRUM_SCHEMA: '3xt-audio-spectrum/v1'
export const SPECTRUM_BANDS: 64
export function validateSpectrumFrame(input: unknown): SpectrumFrame
export function parseSpectrumFrame(text: string): SpectrumFrame
export function buildSpectrumFrame(input: {frequencyBytes: Uint8Array; source: SpectrumFrame['source']; capturedAt: string; sampleRateHz: number; fftSize: number; minDecibels: number; maxDecibels: number}): SpectrumFrame
export function captureAnalyserSpectrum(analyser: AnalyserNode, source: SpectrumFrame['source'], now?: () => number): SpectrumFrame
export function spectrumDisplayBands(frame: SpectrumFrame): Float32Array
