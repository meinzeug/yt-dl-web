// Some downloaders write in bursts and don't report a speed. Keep a short
// window of actual byte counts so individual HLS segments don't cause spikes.
export class TransferRate {
  constructor(now = () => performance.now()) {
    this.now = now;
    this.samples = [{ time: now(), bytes: 0 }];
    this.reported = null;
  }

  update(bytes, speed, source = 'media') {
    const time = this.now();
    const hasSpeed = Number.isFinite(speed) && speed > 0;
    if (hasSpeed) this.reported = { time, speed };
    if (!Number.isFinite(bytes) || bytes < 0) return;
    const last = this.samples.at(-1);
    // The per-track yt-dlp counter and total file sizes have different bases.
    if (bytes < last.bytes || (this.source && this.source !== source)) {
      this.samples = [{ time, bytes }];
      if (!hasSpeed) this.reported = null;
    } else if (time - last.time >= 500 || this.samples.length === 1) {
      this.samples.push({ time, bytes });
    } else {
      last.bytes = bytes;
    }
    this.source = source;
    while (this.samples.length > 2 && this.samples[1].time <= time - 5000) this.samples.shift();
  }

  read() {
    const now = this.now();
    if (this.reported && now - this.reported.time < 2000) return this.reported.speed;
    const first = this.samples[0];
    const last = this.samples.at(-1);
    if (!last.bytes || last === first) return null;
    if (now - last.time >= 5000) return 0;
    const duration = Math.max(last.time, now - 500) - first.time;
    return duration >= 500 ? (last.bytes - first.bytes) * 1000 / duration : null;
  }
}
