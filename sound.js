'use strict';
/* 環境音：すべてその場で合成（音源ファイルなし） */
const Snd = (() => {
  const KEY = 'himori-sound';
  let ctx = null, master, buf, g = {}, weather = 'clear';
  let on = localStorage.getItem(KEY) !== 'off';
  const LEVEL = {
    clear: { wave: 0.35, wave2: 0.12, wind: 0.03, rain: 0 },
    fog: { wave: 0.25, wave2: 0.06, wind: 0.05, rain: 0 },
    storm: { wave: 0.55, wave2: 0.3, wind: 0.28, rain: 0.13 },
    over: { wave: 0.15, wave2: 0.03, wind: 0.04, rain: 0 }
  };

  function noise() {
    const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.start(); return s;
  }
  function filt(type, f, q) { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q) b.Q.value = q; return b; }
  function lfo(hz, depth, target) {
    const o = ctx.createOscillator(), d = ctx.createGain();
    o.frequency.value = hz; d.gain.value = depth; o.connect(d); d.connect(target); o.start();
  }
  function layer(name, filters, outGain) {
    const gn = ctx.createGain(); gn.gain.value = 0;
    let node = noise();
    filters.forEach(f => { node.connect(f); node = f; });
    node.connect(gn); gn.connect(outGain || master);
    g[name] = gn; return gn;
  }

  function init() {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain(); master.gain.value = 0; master.connect(ctx.destination);
    buf = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // 波：ゆっくり寄せては返す
    const waveSwell = ctx.createGain(); waveSwell.gain.value = 0.7; waveSwell.connect(master);
    layer('wave', [filt('lowpass', 500)], waveSwell); lfo(0.09, 0.3, waveSwell.gain);
    const wave2Swell = ctx.createGain(); wave2Swell.gain.value = 0.7; wave2Swell.connect(master);
    layer('wave2', [filt('lowpass', 1400)], wave2Swell); lfo(0.13, 0.3, wave2Swell.gain);
    // 風：うなるように音程が揺れる
    const bp = filt('bandpass', 450, 2);
    layer('wind', [bp]); lfo(0.06, 250, bp.frequency);
    // 雨
    layer('rain', [filt('highpass', 3500)]);

    apply();
    loopEvent(gull, 7, 18);
    loopEvent(horn, 14, 26);
    loopEvent(thunder, 9, 22);
  }

  function apply() {
    if (!ctx) return;
    const t = ctx.currentTime, lv = LEVEL[weather];
    Object.keys(lv).forEach(k => g[k] && g[k].gain.setTargetAtTime(lv[k], t, 1.5));
    master.gain.setTargetAtTime(on ? 0.7 : 0, t, 0.4);
  }
  function loopEvent(fn, min, max) {
    setTimeout(() => { if (on && ctx && ctx.state === 'running') fn(); loopEvent(fn, min, max); }, (min + Math.random() * (max - min)) * 1000);
  }

  // カモメ（晴れの日だけ）
  function gull() {
    if (weather !== 'clear') return;
    const n = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      const t = ctx.currentTime + i * 0.35, o = ctx.createOscillator(), e = ctx.createGain(), f = filt('bandpass', 1600, 3);
      o.type = 'triangle';
      const base = 1500 + Math.random() * 400;
      o.frequency.setValueAtTime(base, t);
      o.frequency.linearRampToValueAtTime(base * 1.25, t + 0.06);
      o.frequency.exponentialRampToValueAtTime(base * 0.7, t + 0.3);
      e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(0.05, t + 0.04); e.gain.exponentialRampToValueAtTime(0.0005, t + 0.32);
      o.connect(f); f.connect(e); e.connect(master); o.start(t); o.stop(t + 0.35);
    }
  }
  // 霧笛（霧の日だけ）
  function horn() {
    if (weather !== 'fog') return;
    const t = ctx.currentTime, e = ctx.createGain(), f = filt('lowpass', 380);
    e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(0.12, t + 0.4); e.gain.setValueAtTime(0.12, t + 2); e.gain.exponentialRampToValueAtTime(0.0005, t + 3.5);
    [98, 147].forEach(hz => { const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = hz; o.connect(f); o.start(t); o.stop(t + 3.6); });
    f.connect(e); e.connect(master);
  }
  // 雷（嵐の日だけ）
  function thunder() {
    if (weather !== 'storm') return;
    const t = ctx.currentTime, s = ctx.createBufferSource(), e = ctx.createGain(), f = filt('lowpass', 180);
    s.buffer = buf;
    e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(0.6, t + 0.08); e.gain.exponentialRampToValueAtTime(0.001, t + 3.5);
    s.connect(f); f.connect(e); e.connect(master); s.start(t); s.stop(t + 3.6);
  }

  function unlock() {
    if (!on) return;
    if (!ctx) init();
    if (ctx.state === 'suspended') ctx.resume();
  }
  function toggle() {
    on = !on;
    localStorage.setItem(KEY, on ? 'on' : 'off');
    if (on) unlock();
    apply();
    return on;
  }
  function setWeather(w) { if (w !== weather) { weather = w; apply(); } }
  function pause() { if (ctx && ctx.state === 'running') ctx.suspend(); }
  function resume() { if (ctx && on) ctx.resume(); }
  return { unlock, toggle, setWeather, pause, resume, isOn: () => on };
})();
