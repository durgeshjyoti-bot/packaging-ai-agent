// Renders the vertical reel: soundtrack (OfflineAudioContext -> WAV), 30 fps video with 3 subframes
// blended by ffmpeg tmix, then mixes voice-over (ducking the music) and muxes.
// Usage: node render_reel.cjs [outDir] [workers] [--audio-only]
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), path = require('path');
const TL = JSON.parse(fs.readFileSync(path.join(__dirname, 'timeline.json')));
fs.writeFileSync(path.join(__dirname, 'timeline.js'), 'window.TL=' + JSON.stringify(TL) + ';');
const OUT = path.resolve(process.argv[2] || path.join(__dirname, 'out'));
const WORKERS = parseInt(process.argv[3] || '4', 10);
const FPS = 30, SUB = 3, DUR = TL.duration, FRAMES = Math.round(FPS * DUR);
fs.mkdirSync(OUT, { recursive: true });

function wav(p, chans, sr) {
  const n = chans[0].length; let peak = 0;
  for (const c of chans) for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(c[i]));
  const g = peak > 0 ? Math.pow(10, -1 / 20) / peak : 1, fade = Math.round(sr * 0.5);
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { const f = i > n - fade ? (n - i) / fade : 1;
    for (let c = 0; c < 2; c++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(chans[c][i] * g * f * 32767))), 44 + i * 4 + c * 2); }
  fs.writeFileSync(p, buf);
}

async function renderAudio(browser) {
  const r = await browser.newPage();
  await r.goto('file://' + path.join(__dirname, 'reel.html'));
  await r.waitForFunction(() => window.ready === true, null, { timeout: 60000 });
  const clicks = await r.evaluate(() => CLICKS); await r.close();
  const p = await browser.newPage();
  await p.goto('file://' + path.join(__dirname, 'reel_audio.html'));
  await p.waitForFunction(() => window.ready === true);
  const chans = await p.evaluate(c => window.renderTrack(c), clicks);
  wav(path.join(OUT, 'music.wav'), chans, 48000); await p.close();
  // voice-over track: each line placed at its scene's VO time
  const inputs = [], filt = [];
  TL.scenes.forEach((s, i) => { inputs.push('-i', path.join(__dirname, 'vo', s.id + '.wav'));
    filt.push(`[${i}:a]aresample=48000,pan=stereo|c0=c0|c1=c0,adelay=${Math.round(s.vo * 1000)}:all=1[v${i}]`); });
  filt.push(TL.scenes.map((_, i) => `[v${i}]`).join('') + `amix=inputs=${TL.scenes.length}:normalize=0,apad=whole_dur=${DUR}[vo]`);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...inputs, '-filter_complex', filt.join(';'), '-map', '[vo]', '-t', String(DUR), path.join(OUT, 'vo.wav')], { stdio: 'inherit' });
  // mix: VO up front, music ducked under it, then limiter + -14 LUFS
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', path.join(OUT, 'music.wav'), '-i', path.join(OUT, 'vo.wav'), '-filter_complex',
    '[1:a]highpass=f=80,acompressor=threshold=-20dB:ratio=3:attack=5:release=120:makeup=2,equalizer=f=3500:t=q:w=1:g=2,asplit=2[vo][sc];' +
    '[0:a]volume=0.42[mu];[mu][sc]sidechaincompress=threshold=0.03:ratio=6:attack=15:release=300[duck];' +
    '[duck][vo]amix=inputs=2:normalize=0,alimiter=limit=0.89:level=false,loudnorm=I=-14:TP=-1:LRA=9[out]',
    '-map', '[out]', '-ar', '48000', path.join(OUT, 'mix.wav')], { stdio: 'inherit' });
  console.log('audio done');
}

async function renderSegment(browser, w, f0, f1) {
  const p = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
  p.on('pageerror', e => console.log('page error', e.message));
  await p.goto('file://' + path.join(__dirname, 'reel.html'));
  await p.waitForFunction(() => window.ready === true, null, { timeout: 60000 });
  const seg = path.join(OUT, `seg${w}.mp4`);
  const ff = spawn('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS * SUB), '-i', '-',
    '-vf', `tmix=frames=${SUB}:weights='1 1 1',select='eq(mod(n\\,${SUB})\\,${SUB - 1})',setpts=N/${FPS}/TB`,
    '-r', String(FPS), '-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p', seg], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise(r => ff.on('close', r));
  for (let f = f0; f < f1; f++) {
    for (let s = 0; s < SUB; s++) {
      const t = Math.max(0, (f - (SUB - 1 - s) / SUB * 0.5) / FPS);   // 180° shutter
      await p.evaluate(t => window.seek(t), t);
      const img = await p.screenshot({ type: 'jpeg', quality: 95 });
      if (!ff.stdin.write(img)) await new Promise(r => ff.stdin.once('drain', r));
    }
    if ((f - f0) % 60 === 0) console.log(`worker ${w}: frame ${f}/${f1}`);
  }
  ff.stdin.end(); await done; await p.close();
  return seg;
}

(async () => {
  const browser = await chromium.launch();
  await renderAudio(browser);
  if (process.argv.includes('--audio-only')) { await browser.close(); return; }
  const per = Math.ceil(FRAMES / WORKERS), jobs = [];
  for (let w = 0; w < WORKERS; w++) jobs.push(renderSegment(browser, w, w * per, Math.min(FRAMES, (w + 1) * per)));
  const segs = await Promise.all(jobs); await browser.close();
  const list = path.join(OUT, 'segs.txt'); fs.writeFileSync(list, segs.map(s => `file '${s}'`).join('\n'));
  const final = path.join(OUT, 'prepressmonk-reel.mp4');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-i', path.join(OUT, 'mix.wav'),
    '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', '-shortest', final], { stdio: 'inherit' });
  segs.forEach(s => fs.unlinkSync(s)); fs.unlinkSync(list);
  console.log('wrote', final);
})();
