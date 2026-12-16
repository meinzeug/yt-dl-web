// Finalize only the selected source audio track. Never record the microphone
// or system mix, change the video, or alter the raw stream used by the Studio.
const cleanup = [
  'aresample=48000:async=100',
  'adeclick=t=3',
  'highpass=f=65',
  // afftdn has 25 ms of look-ahead: flush the tail, trim its startup delay,
  // and preserve the original audio offset relative to video. 48 kHz is fixed above.
  'apad=pad_len=1200',
  'afftdn=nr=8:nf=-50',
  'atrim=start_sample=1200',
  'asetpts=PTS-1200/SR/TB'
].join(',');

export function liveAudioArgs(clean = true) {
  // A clip from a finished MP4 only needs encoding; the recording was cleaned
  // on export. DVR and in-progress TS clips still contain the original audio.
  return [...(clean ? ['-af', cleanup] : []), '-c:a', 'aac', '-b:a', '192k'];
}
