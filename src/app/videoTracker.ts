/**
 * The video in the Validate tab: step through frames, mark the tape on the floor, and click or
 * auto-track the plane. Everything stays in the browser; positions are kept in the video's own pixels.
 *
 * Auto-tracking: the camera does not move, so the background is the per-pixel median of a few frames
 * spread over the clip (the plane is in each place only briefly). In each new frame the plane is the
 * blob that differs from the background, searched for around where the last few points say it will be.
 */
import { Px, ScaleRef, TrackPoint, frameOf, toMeters } from '../validation/track';

export type TrackerMode = 'scale' | 'track';

export interface TrackerHost {
  /** The throw being edited (points, scale, video size). */
  points(): TrackPoint[];
  scale(): ScaleRef | undefined;
  videoSize(): { width: number; height: number } | undefined;
  setPoints(points: TrackPoint[]): void;
  setScale(scale: ScaleRef): void;
  /** Model flights to draw over the video (video pixels). */
  overlays(): { color: string; path: Px[] }[];
  onFrame(frame: number): void;
}

const STANDARD_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 119.88, 120, 240, 480, 960];
/** Working width for background and tracking (keeps memory small for 4K clips). */
const WORK_W = 1280;

export class VideoTracker {
  readonly video: HTMLVideoElement;
  private ctx: CanvasRenderingContext2D;
  private work = document.createElement('canvas');
  private wctx = this.work.getContext('2d', { willReadFrequently: true })!;
  private bg?: Uint8ClampedArray;
  private bgPromise?: Promise<void>;
  private url?: string;
  private view = { k: 1, ox: 0, oy: 0 };
  private hover?: [number, number];
  private drag?: 'a' | 'b';
  /** Every use of the video element runs in this queue, one at a time. */
  private chain: Promise<unknown> = Promise.resolve();

  fileFps = 30;
  frames = 0;
  frame = 0;
  mode: TrackerMode = 'scale';
  /** Frames to move on after each click. */
  step = 1;
  snap = true;
  hasVideo = false;

  constructor(private canvas: HTMLCanvasElement, private host: TrackerHost) {
    this.ctx = canvas.getContext('2d')!;
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.preload = 'auto';
    this.video.className = 'offscreen-video';
    document.body.append(this.video);
    canvas.addEventListener('pointermove', (e) => this.pointerMove(e));
    canvas.addEventListener('pointerleave', () => { this.hover = undefined; this.render(); });
    canvas.addEventListener('pointerdown', (e) => this.pointerDown(e));
    canvas.addEventListener('pointerup', () => { this.drag = undefined; });
    new ResizeObserver(() => this.render()).observe(canvas.parentElement!);
  }

  // ---------------------------------------------------------------- loading

  async load(file: File): Promise<{ width: number; height: number; fps: number; detected: boolean; frames: number; name: string }> {
    this.unload();
    this.url = URL.createObjectURL(file);
    const v = this.video;
    v.src = this.url;
    await new Promise<void>((res, rej) => {
      v.addEventListener('loadeddata', () => res(), { once: true });
      v.addEventListener('error', () => rej(new Error('This browser cannot play that video. Try an MP4 (H.264) or WebM file.')), { once: true });
    });
    const detected = await this.detectFps();
    this.fileFps = detected ?? 30;
    this.frames = Math.max(1, Math.floor(v.duration * this.fileFps + 1e-6));
    this.hasVideo = true;
    const s = Math.min(1, WORK_W / v.videoWidth);
    this.work.width = Math.round(v.videoWidth * s);
    this.work.height = Math.round(v.videoHeight * s);
    this.bg = undefined;
    this.bgPromise = undefined;
    await this.seek(0);
    return { width: v.videoWidth, height: v.videoHeight, fps: this.fileFps, detected: detected !== undefined, frames: this.frames, name: file.name };
  }

  unload() {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
    this.video.removeAttribute('src');
    this.video.load();
    this.hasVideo = false;
    this.bg = undefined;
    this.bgPromise = undefined;
    this.frame = 0;
  }

  setFileFps(fps: number) {
    if (!(fps > 0)) return;
    this.fileFps = fps;
    if (this.hasVideo) this.frames = Math.max(1, Math.floor(this.video.duration * fps + 1e-6));
  }

  /**
   * Frame rate from the timestamps of frames as they play (requestVideoFrameCallback), if available.
   * Every timestamp is a whole number of frames from the first; a straight-line fit through ~40 of
   * them gives the frame period to about 0.02 %, despite timestamps rounded to the millisecond.
   */
  private async detectFps(): Promise<number | undefined> {
    const v = this.video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, m: { mediaTime: number }) => void) => number };
    if (!v.requestVideoFrameCallback) return undefined;
    const times: number[] = [];
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      const cb = (_: number, m: { mediaTime: number }) => {
        times.push(m.mediaTime);
        if (times.length >= 40) { clearTimeout(timer); resolve(); } else v.requestVideoFrameCallback!(cb);
      };
      v.requestVideoFrameCallback(cb);
      v.playbackRate = 1;
      v.play().catch(() => { clearTimeout(timer); resolve(); });
    });
    v.pause();
    const t = [...new Set(times)].sort((a, b) => a - b);
    if (t.length < 6) return undefined;
    const gaps = t.slice(1).map((x, i) => x - t[i]);
    const min = Math.min(...gaps);
    const one = gaps.filter((g) => g < 1.5 * min).sort((a, b) => a - b);
    const p0 = one[Math.floor(one.length / 2)];
    // Least-squares slope of time against frame number.
    // Count frames gap by gap (each gap is one or a few frames), not from the start, so a slightly
    // wrong first guess of the period cannot add up.
    const k = [0];
    for (const g of gaps) k.push(k[k.length - 1] + Math.max(1, Math.round(g / p0)));
    const n = t.length, mk = k.reduce((a, b) => a + b, 0) / n, mt = t.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0;
    for (let i = 0; i < n; i++) { sxy += (k[i] - mk) * (t[i] - mt); sxx += (k[i] - mk) ** 2; }
    if (!(sxx > 0)) return undefined;
    const fps = sxx / sxy;
    const std = STANDARD_FPS.reduce((a, b) => (Math.abs(b - fps) < Math.abs(a - fps) ? b : a));
    return Math.abs(std - fps) / std < 0.0015 ? std : Math.round(fps * 100) / 100;
  }

  // ---------------------------------------------------------------- frames

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => {});
    return next;
  }

  /** Show a frame. */
  seek(frame: number): Promise<void> {
    const f = Math.max(0, Math.min(this.frames - 1, Math.round(frame)));
    this.frame = f;
    return this.run(async () => {
      if (this.frame !== f) return; // a later seek has replaced this one
      await this.seekQuiet(f);
      this.render();
      this.host.onFrame(f);
    });
  }

  /** Start working out the background now, so the first click or auto-track does not wait for it. */
  prepare(): Promise<void> { return this.background(); }

  // ---------------------------------------------------------------- drawing

  private layout() {
    const wrap = this.canvas.parentElement!;
    const cw = wrap.clientWidth, ch = wrap.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (this.canvas.width !== Math.round(cw * dpr) || this.canvas.height !== Math.round(ch * dpr)) {
      this.canvas.width = Math.round(cw * dpr);
      this.canvas.height = Math.round(ch * dpr);
      this.canvas.style.width = `${cw}px`;
      this.canvas.style.height = `${ch}px`;
    }
    const size = this.size();
    if (!size) return { cw, ch, dpr, size };
    const k = Math.min(cw / size.width, ch / size.height);
    this.view = { k, ox: (cw - size.width * k) / 2, oy: (ch - size.height * k) / 2 };
    return { cw, ch, dpr, size };
  }

  private size() {
    return this.hasVideo ? { width: this.video.videoWidth, height: this.video.videoHeight } : this.host.videoSize();
  }

  private toScreen(p: Px): [number, number] { return [this.view.ox + p[0] * this.view.k, this.view.oy + p[1] * this.view.k]; }
  private toVideo(x: number, y: number): Px { return [(x - this.view.ox) / this.view.k, (y - this.view.oy) / this.view.k]; }

  render() {
    const { cw, ch, dpr, size } = this.layout();
    const c = this.ctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, cw, ch);
    if (!size) return;
    const { k, ox, oy } = this.view;
    if (this.hasVideo) {
      c.drawImage(this.video, ox, oy, size.width * k, size.height * k);
    } else {
      c.fillStyle = '#2b2b2b';
      c.fillRect(ox, oy, size.width * k, size.height * k);
    }
    this.drawScale(c, size);
    for (const o of this.host.overlays()) this.polyline(c, o.path.map((p) => this.toScreen(p)), o.color, 2.5);
    this.drawTrack(c);
    if (this.hover && this.hasVideo) this.drawLoupe(c, cw, ch);
  }

  private polyline(c: CanvasRenderingContext2D, pts: [number, number][], color: string, w: number) {
    if (pts.length < 2) return;
    c.lineJoin = 'round';
    c.lineCap = 'round';
    for (const [stroke, width] of [['rgba(0,0,0,0.55)', w + 2.5], [color, w]] as const) {
      c.beginPath();
      pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
      c.strokeStyle = stroke;
      c.lineWidth = width;
      c.stroke();
    }
  }

  private drawScale(c: CanvasRenderingContext2D, size: { width: number; height: number }) {
    const s = this.host.scale();
    if (!s) return;
    const A = this.toScreen(s.a), B = this.toScreen(s.b);
    const f = frameOf(s);
    if (!f) {
      // Only the first mark so far.
      c.beginPath();
      c.arc(A[0], A[1], 7, 0, Math.PI * 2);
      c.lineWidth = 2;
      c.strokeStyle = '#f2a600';
      c.stroke();
      this.label(c, 'mark 1 · now click mark 2', A[0] + 10, A[1] - 10);
      return;
    }
    // The floor line, across the whole picture.
    const d = Math.hypot(size.width, size.height);
    const p0 = this.toScreen([s.a[0] - f.along[0] * d, s.a[1] - f.along[1] * d]);
    const p1 = this.toScreen([s.a[0] + f.along[0] * d, s.a[1] + f.along[1] * d]);
    c.save();
    c.setLineDash([6, 5]);
    this.polyline(c, [p0, p1], '#f2a600', 1.5);
    c.restore();
    this.polyline(c, [A, B], '#f2a600', 3);
    for (const [P, label] of [[A, 'mark 1'], [B, `mark 2 · ${s.meters.toFixed(2)} m`]] as const) {
      c.beginPath();
      c.arc(P[0], P[1], 7, 0, Math.PI * 2);
      c.lineWidth = 4;
      c.strokeStyle = 'rgba(0,0,0,0.6)';
      c.stroke();
      c.lineWidth = 2;
      c.strokeStyle = '#f2a600';
      c.stroke();
      this.label(c, label, P[0] + 10, P[1] - 10);
    }
  }

  private label(c: CanvasRenderingContext2D, s: string, x: number, y: number) {
    c.font = '600 12px system-ui, sans-serif';
    const w = c.measureText(s).width;
    c.fillStyle = 'rgba(0,0,0,0.7)';
    c.fillRect(x - 4, y - 13, w + 8, 18);
    c.fillStyle = '#fff';
    c.fillText(s, x, y);
  }

  private drawTrack(c: CanvasRenderingContext2D) {
    const pts = [...this.host.points()].sort((a, b) => a.frame - b.frame);
    this.polyline(c, pts.map((p) => this.toScreen([p.x, p.y])), 'rgba(255,255,255,0.9)', 1.5);
    for (const p of pts) {
      const [x, y] = this.toScreen([p.x, p.y]);
      c.beginPath();
      c.arc(x, y, 3.5, 0, Math.PI * 2);
      c.fillStyle = '#fff';
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = '#191919';
      c.stroke();
    }
    const cur = pts.find((p) => p.frame === this.frame);
    if (cur) {
      const [x, y] = this.toScreen([cur.x, cur.y]);
      c.beginPath();
      c.arc(x, y, 8, 0, Math.PI * 2);
      c.lineWidth = 2;
      c.strokeStyle = '#257de0';
      c.stroke();
    }
  }

  /** A 3x magnifier next to the cursor, for precise clicks. */
  private drawLoupe(c: CanvasRenderingContext2D, cw: number, ch: number) {
    const [hx, hy] = this.hover!;
    const [vx, vy] = this.toVideo(hx, hy);
    const size = 150, zoom = 3;
    const src = size / (this.view.k * zoom);
    let x = hx + 24, y = hy - size - 24;
    if (x + size > cw - 4) x = hx - size - 24;
    if (y < 4) y = hy + 24;
    if (y + size > ch - 4) y = ch - size - 4;
    c.save();
    c.beginPath();
    c.rect(x, y, size, size);
    c.clip();
    c.fillStyle = '#000';
    c.fillRect(x, y, size, size);
    c.imageSmoothingEnabled = false;
    c.drawImage(this.video, vx - src / 2, vy - src / 2, src, src, x, y, size, size);
    // Points and the scale marks inside the loupe.
    const kz = (size / src);
    const toL = (p: Px): [number, number] => [x + size / 2 + (p[0] - vx) * kz, y + size / 2 + (p[1] - vy) * kz];
    for (const p of this.host.points()) {
      const [lx, ly] = toL([p.x, p.y]);
      c.beginPath();
      c.arc(lx, ly, 4, 0, Math.PI * 2);
      c.lineWidth = 1.5;
      c.strokeStyle = '#fff';
      c.stroke();
    }
    const s = this.host.scale();
    if (s) for (const P of [s.a, s.b]) {
      const [lx, ly] = toL(P);
      c.beginPath();
      c.arc(lx, ly, 6, 0, Math.PI * 2);
      c.lineWidth = 2;
      c.strokeStyle = '#f2a600';
      c.stroke();
    }
    c.strokeStyle = 'rgba(255,255,255,0.9)';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(x + size / 2, y + size / 2 - 12); c.lineTo(x + size / 2, y + size / 2 - 3);
    c.moveTo(x + size / 2, y + size / 2 + 3); c.lineTo(x + size / 2, y + size / 2 + 12);
    c.moveTo(x + size / 2 - 12, y + size / 2); c.lineTo(x + size / 2 - 3, y + size / 2);
    c.moveTo(x + size / 2 + 3, y + size / 2); c.lineTo(x + size / 2 + 12, y + size / 2);
    c.stroke();
    c.restore();
    c.strokeStyle = '#191919';
    c.lineWidth = 2;
    c.strokeRect(x, y, size, size);
  }

  // ---------------------------------------------------------------- input

  private local(e: PointerEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private pointerMove(e: PointerEvent) {
    this.hover = this.local(e);
    if (this.drag) {
      const s = this.host.scale();
      if (s) this.host.setScale({ ...s, [this.drag]: this.clampToVideo(this.toVideo(...this.hover)) });
    }
    this.render();
  }

  private clampToVideo(p: Px): Px {
    const size = this.size();
    return size ? [Math.max(0, Math.min(size.width, p[0])), Math.max(0, Math.min(size.height, p[1]))] : p;
  }

  private async pointerDown(e: PointerEvent) {
    if (e.button !== 0 || !this.size()) return;
    const [x, y] = this.local(e);
    const p = this.toVideo(x, y);
    const size = this.size()!;
    if (p[0] < 0 || p[1] < 0 || p[0] > size.width || p[1] > size.height) return;
    if (this.mode === 'scale') {
      const s = this.host.scale();
      const near = (q: Px) => Math.hypot(...this.toScreen(q).map((v, i) => v - [x, y][i]) as [number, number]) < 14;
      if (s && near(s.a)) { this.drag = 'a'; this.canvas.setPointerCapture(e.pointerId); return; }
      if (s && near(s.b)) { this.drag = 'b'; this.canvas.setPointerCapture(e.pointerId); return; }
      if (!s) this.host.setScale({ a: p, b: p, meters: 1 });
      else if (Math.hypot(s.a[0] - s.b[0], s.a[1] - s.b[1]) < 1) this.host.setScale({ ...s, b: p });
      else return;
      this.render();
      return;
    }
    if (!this.hasVideo) return;
    let q = p;
    if (this.snap) {
      const found = await this.locate(this.frame, p, 0.02 * size.width);
      if (found) q = found;
    }
    const pts = this.host.points().filter((pt) => pt.frame !== this.frame);
    this.host.setPoints([...pts, { frame: this.frame, x: q[0], y: q[1] }]);
    if (this.frame + this.step < this.frames) await this.seek(this.frame + this.step);
    else this.render();
  }

  // ---------------------------------------------------------------- tracking

  /** Per-pixel median of seven frames spread over the clip: the scene without the plane. */
  private background(): Promise<void> {
    if (!this.hasVideo) return Promise.resolve();
    this.bgPromise ??= this.run(async () => {
      const { width: W, height: H } = this.work;
      const n = 7, stack: Uint8ClampedArray[] = [];
      for (let i = 0; i < n; i++) {
        const f = Math.round(((i + 0.5) / n) * (this.frames - 1));
        await this.seekQuiet(f);
        this.wctx.drawImage(this.video, 0, 0, W, H);
        stack.push(this.wctx.getImageData(0, 0, W, H).data);
      }
      const bg = new Uint8ClampedArray(W * H * 4);
      const vals = new Array<number>(n);
      for (let i = 0; i < bg.length; i++) {
        if ((i & 3) === 3) { bg[i] = 255; continue; }
        for (let j = 0; j < n; j++) vals[j] = stack[j][i];
        vals.sort((a, b) => a - b);
        bg[i] = vals[3];
      }
      this.bg = bg;
      await this.seekQuiet(this.frame);
      this.render();
    });
    return this.bgPromise;
  }

  /**
   * Move the video to a frame (only from inside the queue). Chrome can fire "seeked" before the new
   * frame is ready to draw, so also wait for the frame to be presented (requestVideoFrameCallback).
   */
  private async seekQuiet(f: number) {
    if (!this.hasVideo) return;
    const v = this.video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
    const t = (f + 0.5) / this.fileFps;
    if (Math.abs(v.currentTime - t) < 1e-4 && !v.seeking) return;
    const presented = v.requestVideoFrameCallback
      ? new Promise<void>((res) => { v.requestVideoFrameCallback!(() => res()); setTimeout(res, 300); })
      : Promise.resolve();
    await new Promise<void>((res) => {
      const done = () => { clearTimeout(timer); res(); };
      const timer = setTimeout(done, 3000);
      v.addEventListener('seeked', done, { once: true });
      v.currentTime = t;
    });
    await presented;
  }

  /**
   * Where the plane is in a frame, near a predicted point (video pixels): the centre of the blob that
   * differs from the background, preferring blobs close to the prediction.
   */
  async locate(frame: number, pred: Px, radius: number): Promise<Px | undefined> {
    if (!this.hasVideo) return undefined;
    await this.background();
    return this.run(async () => {
      if (frame !== this.frame) {
        this.frame = frame;
        await this.seekQuiet(frame);
        this.render();
        this.host.onFrame(frame);
      } else {
        await this.seekQuiet(frame);
      }
      return this.find(pred, radius);
    });
  }

  private find(pred: Px, radius: number): Px | undefined {
    const s = this.work.width / this.video.videoWidth;
    const { width: W, height: H } = this.work;
    const cx = pred[0] * s, cy = pred[1] * s, R = Math.max(8, radius * s);
    const x0 = Math.max(0, Math.floor(cx - R)), y0 = Math.max(0, Math.floor(cy - R));
    const x1 = Math.min(W, Math.ceil(cx + R)), y1 = Math.min(H, Math.ceil(cy + R));
    const w = x1 - x0, h = y1 - y0;
    if (w < 3 || h < 3) return undefined;
    this.wctx.drawImage(this.video, 0, 0, W, H);
    const img = this.wctx.getImageData(x0, y0, w, h).data;
    const bg = this.bg!;
    const D = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4, j = ((y + y0) * W + (x + x0)) * 4;
        D[y * w + x] = Math.max(Math.abs(img[i] - bg[j]), Math.abs(img[i + 1] - bg[j + 1]), Math.abs(img[i + 2] - bg[j + 2]));
      }
    }
    // Threshold well above the noise of the window (most of it is background).
    const sorted = Float32Array.from(D).sort();
    const tau = Math.max(28, 4 * sorted[Math.floor(sorted.length * 0.75)]);
    // Blobs of changed pixels; pixels up to 2 apart belong together (a plane can show as a few
    // pieces: an edge here, a shadow there).
    const label = new Int32Array(w * h).fill(-1);
    let best: { score: number; pixels: number[] } | undefined;
    const sigma = R / 2;
    const queue = new Int32Array(w * h);
    for (let start = 0; start < w * h; start++) {
      if (D[start] < tau || label[start] >= 0) continue;
      let head = 0, tail = 0, mass = 0, sx = 0, sy = 0;
      queue[tail++] = start;
      label[start] = start;
      while (head < tail) {
        const i = queue[head++];
        const x = i % w, y = (i - x) / w;
        const m = D[i] - tau + 1;
        mass += m; sx += m * x; sy += m * y;
        for (let dy = -2; dy <= 2; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (label[j] < 0 && D[j] >= tau) { label[j] = start; queue[tail++] = j; }
          }
        }
      }
      if (tail < 3) continue;
      const d2 = (sx / mass + x0 - cx) ** 2 + (sy / mass + y0 - cy) ** 2;
      const score = mass * Math.exp(-d2 / (2 * sigma * sigma));
      if (!best || score > best.score) best = { score, pixels: Array.from(queue.subarray(0, tail)) };
    }
    if (!best) return undefined;
    // The middle of the plane: halfway between its two ends along its long axis. Unlike a centre of
    // brightness, this does not move when part of the plane blends into the background.
    const px = best.pixels.map((i) => i % w), py = best.pixels.map((i) => Math.floor(i / w));
    const n = px.length;
    const mx = px.reduce((a, b) => a + b, 0) / n, my = py.reduce((a, b) => a + b, 0) / n;
    let cxx = 0, cyy = 0, cxy = 0;
    for (let k = 0; k < n; k++) { const dx = px[k] - mx, dy = py[k] - my; cxx += dx * dx; cyy += dy * dy; cxy += dx * dy; }
    const ang = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const ex = Math.cos(ang), ey = Math.sin(ang);
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < n; k++) { const t = (px[k] - mx) * ex + (py[k] - my) * ey; lo = Math.min(lo, t); hi = Math.max(hi, t); }
    const mid = (lo + hi) / 2;
    return [(mx + ex * mid + x0 + 0.5) / s, (my + ey * mid + y0 + 0.5) / s];
  }

  /**
   * Follow the plane from the last two points onward, a frame step at a time, until it reaches the
   * floor, leaves the picture, can't be found, or `cancelled` says stop.
   */
  async autoTrack(opts: { cancelled: () => boolean; onPoint: (n: number) => void }): Promise<string> {
    if (!this.hasVideo) return 'Load the video first.';
    let pts = [...this.host.points()].sort((a, b) => a.frame - b.frame);
    if (pts.length < 2) return 'Click the plane in two frames first; auto-track carries on from there.';
    await this.background();
    const size = this.size()!;
    const fr = this.host.scale() ? frameOf(this.host.scale()!) : undefined;
    let added = 0, still = 0;
    // Carry on from the last point.
    let last = pts[pts.length - 1];
    while (!opts.cancelled()) {
      const f = last.frame + this.step;
      if (f >= this.frames) return added ? `Tracked ${added} more frames, to the end of the video.` : 'That is the end of the video.';
      const recent = pts.slice(-3);
      const [p1, p2, p3] = [recent[recent.length - 1], recent[recent.length - 2], recent[recent.length - 3]];
      const d = f - p1.frame;
      const v: Px = [(p1.x - p2.x) / (p1.frame - p2.frame), (p1.y - p2.y) / (p1.frame - p2.frame)];
      let a: Px = [0, 0];
      if (p3) {
        const v2: Px = [(p2.x - p3.x) / (p2.frame - p3.frame), (p2.y - p3.y) / (p2.frame - p3.frame)];
        const dt = ((p1.frame - p3.frame) / 2) || 1;
        a = [(v[0] - v2[0]) / dt, (v[1] - v2[1]) / dt];
      }
      const pred: Px = [p1.x + v[0] * d + 0.5 * a[0] * d * d, p1.y + v[1] * d + 0.5 * a[1] * d * d];
      if (pred[0] < 0 || pred[1] < 0 || pred[0] > size.width || pred[1] > size.height) return `Tracked ${added} more frames; the plane leaves the picture.`;
      const radius = Math.max(0.025 * size.width, 2 * Math.hypot(v[0], v[1]) * d);
      const q = await this.locate(f, pred, radius);
      if (!q) return `Lost the plane at frame ${f + 1}. Click it there to carry on.`;
      const moved = Math.hypot(q[0] - p1.x, q[1] - p1.y);
      still = moved < 0.002 * size.width ? still + 1 : 0;
      const pt = { frame: f, x: q[0], y: q[1] };
      pts = [...pts.filter((p) => p.frame !== f), pt].sort((x, y) => x.frame - y.frame);
      this.host.setPoints(pts);
      added++;
      opts.onPoint(added);
      last = pt;
      this.render();
      if (still >= 3) {
        // It has stopped: drop the points after it came to rest.
        pts = pts.filter((p) => p.frame <= f - 3 * this.step);
        this.host.setPoints(pts);
        this.render();
        return `Tracked ${added - 3} more frames; the plane has stopped.`;
      }
      if (fr && toMeters(fr, q)[1] < 0.03) return `Tracked ${added} more frames, to the floor.`;
    }
    return `Stopped after ${added} frames.`;
  }
}
