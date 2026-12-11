'use strict';
const HOUR = 3600000;
const GOAL = 100;
const KEY = 'himori-save-v1';
const APP_VERSION = '1.6';
const ROLES = { watch: '見張り', fish: '漁', repair: '修理', light: '灯り番', rest: '休み' };
const ROLE_KEYS = ['watch', 'fish', 'repair', 'light', 'rest'];
const NAMES = ['源次', '千代', '鉄平', 'お凛', '浜吉'];
const EXTRA = ['弥助', 'おとき', '権六', '小春', '与市', 'お菊', '佐吉', 'たえ', '文蔵', 'おまつ', '勘太', 'おせん'];
const CONDS = {
  oil_lt: { t: '灯油が', v: true }, food_lt: { t: '食料が', v: true }, dur_lt: { t: '灯台の耐久が', v: true },
  hp_any: { t: '誰かの体力が', v: true }, storm: { t: '嵐の日', v: false }, fog: { t: '霧の日', v: false },
  sick: { t: '病人がいる日', v: false }, unrest: { t: '不満が高まった日', v: false }
};
const THRESH = [20, 30, 40, 50, 60];
const MAX = { oil: 150, food: 150, dur: 100 };

let S;

/* ---------- 乱数 ---------- */
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- 保存 ---------- */
function newGame() {
  return {
    v: 1, seed: Math.floor(Math.random() * 1e9), day: 1, progress: 0, lastSeen: Date.now(),
    oil: 80, food: 60, dur: 80, unrest: 0,
    residents: NAMES.map((n, i) => ({ id: i, name: n, hp: 100, role: ['light', 'fish', 'fish', 'repair', 'watch'][i], sick: 0, strike: 0 })),
    nextId: 5, extraIdx: 0,
    rules: [null, null, null],
    policy: { wreck: 'save', visitor: 'welcome' },
    flags: { storm: 0, fog: 0, afterStorm: 0, warned: 0, shipLate: 0, rotRecent: 0, newcomers: 0, tend: 0 },
    today: { storm: false, fog: false },
    pending: [], nextPid: 1, prep: null, tendDay: 0,
    log: [], status: 'play', endReason: ''
  };
}
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && d.v === 1) {
      d.pending = d.pending || []; d.prep = d.prep || null; d.tendDay = d.tendDay || 0; d.nextPid = d.nextPid || 1;
      d.flags.tend = d.flags.tend || 0;
      d.rules.forEach(r => { if (r && r.cond === 'hp_lt') { r.cond = 'hp_any'; r.to = 'rest'; } });
      return d;
    }
  } catch (e) { }
  return newGame();
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { } }

/* ---------- 計算の補助 ---------- */
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const avgHp = s => s.residents.length ? s.residents.reduce((a, r) => a + r.hp, 0) / s.residents.length : 0;
function effRole(r) {
  if (r.sick > 0) return 'sick';
  if (r.strike > 0) return 'strike';
  if (r.role !== 'rest' && r.hp < 15) return 'collapse';
  return r.role;
}
function oilNeed(keepers, storm, fog) {
  const mult = [1, 1, 0.9, 0.8][Math.min(keepers, 3)];
  return Math.round((8 * mult + (storm ? 4 : 0) + (fog ? 3 : 0)) * 10) / 10;
}
function condMet(s, rule, today) {
  switch (rule.cond) {
    case 'oil_lt': return s.oil <= rule.val;
    case 'food_lt': return s.food <= rule.val;
    case 'dur_lt': return s.dur <= rule.val;
    case 'hp_any': return s.residents.some(p => p.hp <= rule.val);
    case 'storm': return today.storm;
    case 'fog': return today.fog;
    case 'sick': return s.residents.some(r => r.sick > 0);
    case 'unrest': return s.unrest >= 60;
  }
  return false;
}
function pickName(s) {
  const n = EXTRA[s.extraIdx % EXTRA.length] + (s.extraIdx >= EXTRA.length ? '二世' : '');
  s.extraIdx++;
  return n;
}

/* ---------- 天気（先読みできるよう独立した乱数） ---------- */
function rollWeather(seed, day, flags) {
  const r = rng(seed * 3 + day * 104729);
  const f = { storm: flags.storm, fog: flags.fog };
  const w = { storm: false, fog: false, start: false, fogStart: false };
  if (f.storm > 0) { w.storm = true; f.storm--; }
  else if (r() < 0.07 + Math.min(day, GOAL) * 0.0013) { w.storm = true; w.start = true; f.storm = Math.floor(r() * 3); }
  if (!w.storm) {
    if (f.fog > 0) { w.fog = true; f.fog--; }
    else if (r() < 0.1) { w.fog = true; w.fogStart = true; f.fog = r() < 0.4 ? 1 : 0; }
  }
  w.f = f;
  return w;
}

/* ---------- 保留中の出来事 ---------- */
const LOOKS = { trader: '荷を山ほど積んだ、商人風の男', thief: '目つきの鋭い、手ぶらの男', prophet: 'ぼろをまとった、目の澄んだ老婆' };
function resolvePending(s, p, choice, L) {
  const auto = choice === null;
  const pre = auto ? '決めないまま日が過ぎ、方針どおり' : '';
  if (p.type === 'wreck') {
    const ok = auto ? s.policy.wreck === 'save' : choice;
    const waited = Math.max(0, s.day - p.day);
    if (ok) {
      const hp = Math.max(10, 40 - 8 * waited);
      const names = p.people.map(q => {
        s.residents.push({ id: s.nextId++, name: q.name, hp, role: 'rest', sick: q.sick ? 3 : 0, strike: 0 });
        return q.name + (q.sick ? '（熱あり）' : '');
      });
      s.food = Math.max(0, s.food - 8 * p.people.length);
      s.flags.newcomers = 3;
      L.push(`${pre}難破船の${names.join('と')}を助けた。食料${8 * p.people.length}を分けた。${waited ? `待たせた分、弱っている。` : ''}`);
    } else { s.unrest += 10; L.push(`${pre}難破船の生き残りを見送った。住人たちは目をそらした。`); }
  } else if (p.type === 'visitor') {
    const ok = auto ? s.policy.visitor === 'welcome' : choice;
    if (!ok) { L.push(`${pre}謎の来訪者を追い返した。`); return; }
    const watch = s.residents.filter(q => effRole(q) === 'watch').length;
    if (p.kind === 'trader') {
      if (s.food >= 10) { s.food -= 10; s.oil += 20; L.push(`${pre}来訪者を迎えた。商人で、食料10と灯油20を交換していった。`); }
      else L.push(`${pre}来訪者を迎えた。商人だったが、取引できるものがないと去った。`);
    } else if (p.kind === 'thief') {
      if (watch > 0) L.push(`${pre}来訪者を迎えた。盗人だったが、見張りが倉庫を守った。`);
      else { s.oil = Math.max(0, s.oil - 15); s.food = Math.max(0, s.food - 10); L.push(`${pre}来訪者を迎えた。盗人で、灯油15と食料10を盗まれた。`); }
    } else { s.flags.warned = 1; L.push(`${pre}来訪者を迎えた。老婆は「次の嵐は厳しい」と告げて去った。`); }
  }
}

/* ---------- 1日の計算 ---------- */
function simDay(s) {
  const r = rng(s.seed + s.day * 7919);
  const L = [];
  let bad = false;
  const f = s.flags;
  const today = { storm: false, fog: false };

  // 天気
  const wx = rollWeather(s.seed, s.day, f);
  today.storm = wx.storm; today.fog = wx.fog; f.storm = wx.f.storm; f.fog = wx.f.fog;
  if (wx.storm) L.push(wx.start ? '嵐が来た。海が荒れ狂う。' : '嵐が続いている。');
  if (wx.fog) L.push(wx.fogStart ? '濃い霧が島を包んだ。' : '霧が晴れない。');
  if (today.storm && f.storm === 0) f.afterStorm = 2;
  s.today = today;
  const prep = (s.prep && s.prep.day === s.day) ? s.prep.kind : 'none';

  // 期限が来た保留の出来事は方針どおりに
  s.pending = s.pending.filter(p => { if (s.day >= p.expire) { resolvePending(s, p, null, L); return false; } return true; });

  // 役割（指示札を反映）
  const alive = s.residents;
  const roleOf = new Map(alive.map(p => [p.id, effRole(p)]));
  s.rules.forEach((rule, i) => {
    if (!rule || !condMet(s, rule, today)) return;
    if (rule.cond === 'hp_any') {
      alive.filter(p => p.hp <= rule.val && p.sick === 0 && p.strike === 0 && roleOf.get(p.id) !== rule.to
        && !(roleOf.get(p.id) === 'collapse' && rule.to !== 'rest')).forEach(p => {
        const from = roleOf.get(p.id) === 'collapse' ? 'rest' : roleOf.get(p.id);
        roleOf.set(p.id, rule.to);
        L.push(`指示札${i + 1}：体力の落ちた${p.name}（${Math.round(p.hp)}）が${ROLES[from]}から${ROLES[rule.to]}へ回った。`);
      });
      return;
    }
    if (rule.from === rule.to) return;
    const cands = alive.filter(p => roleOf.get(p.id) === rule.from);
    if (!cands.length) return;
    cands.sort((a, b) => rule.to === 'rest' ? a.hp - b.hp : b.hp - a.hp);
    const p = cands[0];
    roleOf.set(p.id, rule.to);
    L.push(`指示札${i + 1}：${p.name}が${ROLES[rule.from]}から${ROLES[rule.to]}へ回った。`);
  });
  const cnt = k => alive.filter(p => roleOf.get(p.id) === k).length;
  const watch = cnt('watch'), fish = cnt('fish'), repair = cnt('repair');

  // 漁
  if (fish) {
    if (today.storm) { L.push('嵐で漁に出られなかった。'); }
    else {
      let k = today.fog ? 0.5 : 1;
      if (prep === 'storm') { k *= 0.5; L.push('嵐に備えて舟を引き上げていたので、漁は半分だった。'); }
      const fd = Math.round(fish * 10 * k), ol = Math.round(fish * 3 * k * 10) / 10;
      s.food += fd; s.oil += ol;
      L.push(`漁で魚${fd}、魚油${ol}を得た。`);
    }
  }

  // 補給船（10日ごと）
  if (s.day % 10 === 0 || f.shipLate) {
    if (today.storm) { if (!f.shipLate) L.push('嵐で補給船が近づけない。'); f.shipLate = 1; }
    else { s.oil += 45; s.food += 25; f.shipLate = 0; L.push('補給船が灯油45と食料25を届けた。'); }
  }

  // 灯台の傷み
  let wear = 2.5;
  if (today.storm) {
    let sd = 10 - 2.5 * Math.min(watch, 2);
    if (f.warned) { sd /= 2; L.push('予言のおかげで嵐に備えられていた。'); }
    if (prep === 'storm') { sd *= 0.4; L.push('前もっての備えが、嵐の被害を抑えた。'); }
    wear += sd;
  }
  const fix = repair * (today.storm ? 2 : 4);
  s.dur += fix - wear;
  if (fix) L.push(`修理で灯台を${fix}直した。`);
  if (today.storm && f.warned) f.warned = 0;

  // 出来事
  const healthy = () => alive.filter(p => p.sick === 0);
  // 難破船
  const pWreck = 0.04 + (f.afterStorm ? 0.15 : 0) + (today.fog ? 0.08 : 0);
  if (r() < pWreck) {
    if (today.fog && watch === 0 && prep !== 'fog') { L.push('霧の中で叫び声がした。見張りがおらず、船は見つからなかった。'); s.unrest += 5; }
    else {
      const n = 1 + (r() < 0.4 ? 1 : 0);
      const people = [];
      for (let i = 0; i < n; i++) people.push({ name: pickName(s), sick: r() < 0.25 });
      s.pending.push({ id: s.nextPid++, type: 'wreck', day: s.day, expire: s.day + 3, people });
      L.push(`難破船を見つけた。岩場に${n}人がしがみついている。（決めること）`);
    }
  }
  // 来訪者
  if (r() < 0.04) {
    const t = r();
    const kind = t < 0.4 ? 'trader' : t < 0.7 ? 'thief' : 'prophet';
    let look = kind;
    if (r() > 0.7) { const o = Object.keys(LOOKS).filter(k => k !== kind); look = o[Math.floor(r() * 2)]; }
    s.pending.push({ id: s.nextPid++, type: 'visitor', day: s.day, expire: s.day + 2, kind, look });
    L.push('謎の来訪者の小舟が着いた。（決めること）');
  }
  // 腐敗
  if (r() < 0.03 + (s.food > 80 ? 0.08 : 0) + (f.afterStorm ? 0.08 : 0)) {
    const a = Math.round(s.food * 0.3);
    if (a > 0) { s.food -= a; f.rotRecent = 3; L.push(`湿気で食料${a}が腐った。`); }
  }
  // 病気
  const pSick = 0.03 + (f.rotRecent ? 0.15 : 0) + (f.newcomers ? 0.12 : 0);
  if (r() < pSick) {
    const h = healthy();
    if (h.length) { const p = h[Math.floor(r() * h.length)]; p.sick = 3; roleOf.set(p.id, 'sick'); L.push(`${p.name}が熱を出して寝込んだ。`); }
  }
  // 感染
  const sickNow = alive.filter(p => p.sick > 0);
  if (sickNow.length) {
    healthy().forEach(p => {
      if (r() < Math.min(0.25, 0.05 * sickNow.length)) { p.sick = 3; roleOf.set(p.id, 'sick'); L.push(`病が${p.name}にうつった。`); }
    });
  }

  // 食事
  const need = Math.ceil(2.5 * alive.length);
  let hungry = false;
  if (s.food >= need) s.food -= need;
  else { hungry = true; s.food = 0; L.push('食料が足りず、みな腹を空かせた。'); bad = true; }

  // 体力
  const drain = { watch: 2, fish: 4, repair: 4, light: 2, rest: -25, collapse: -12, sick: 6, strike: -5 };
  alive.forEach(p => {
    const role = roleOf.get(p.id);
    p.hp -= drain[role];
    if (hungry) p.hp -= 10;
    if (role === 'collapse') L.push(`${p.name}は疲れ果てて倒れ込んだ。`);
    p.hp = clamp(p.hp, 0, 100);
  });
  alive.forEach(p => {
    if (p.sick > 0) { p.sick--; if (p.sick === 0 && p.hp > 0) L.push(`${p.name}の熱が下がった。`); }
    if (p.strike > 0) p.strike--;
  });

  // 不満
  const restN = cnt('rest') + cnt('collapse');
  const avg = avgHp(s);
  s.unrest += (hungry ? 6 : 0) + (avg < 40 ? 3 : 0) + 2 * sickNow.length + (alive.length > 6 ? 2 : 0) - 3 * restN;
  s.unrest = Math.max(0, s.unrest);
  let sabotage = false;
  if (s.unrest >= 100) {
    const cands = healthy().filter(p => p.hp > 0).sort((a, b) => a.hp - b.hp).slice(0, 2);
    cands.forEach(p => { p.strike = 2; });
    s.food -= 15;
    L.push(`反乱が起きた。${cands.map(p => p.name).join('と')}が働くのをやめ、食料15を持ち去った。`);
    if (watch === 0) { sabotage = true; L.push('見張りのいない隙に、反乱者が灯室に押し入った。'); }
    else L.push('見張りが灯室を守り抜いた。');
    s.unrest = 40; bad = true;
  } else if (s.unrest >= 70) L.push('住人の間に不満がくすぶっている。');

  // 死亡
  for (let i = alive.length - 1; i >= 0; i--) {
    if (alive[i].hp <= 0) { L.push(`${alive[i].name}が倒れ、帰らぬ人となった。`); alive.splice(i, 1); s.unrest += 10; bad = true; }
  }

  // 夜：灯り
  let keepers = alive.filter(p => roleOf.get(p.id) === 'light').length;
  if (sabotage) keepers = Math.max(0, keepers - 1);
  if (keepers === 0 && alive.length && !sabotage && watch > 0) {
    const sub = alive.filter(p => p.sick === 0 && p.strike === 0 && p.hp > 0).sort((a, b) => b.hp - a.hp)[0];
    if (sub) { roleOf.set(sub.id, 'light'); sub.hp = clamp(sub.hp - 10, 0, 100); keepers = 1; L.push(`灯りが揺らいだのに見張りが気づき、${sub.name}が灯室へ駆け上がった。`); bad = true; }
  }
  let needOil = oilNeed(keepers, today.storm, today.fog && prep !== 'fog');
  if (prep === 'fog') {
    if (today.fog) L.push('霧への備えで、灯りを無駄なく保てた。');
    else { needOil += 3; L.push('霧に備えて余分な灯をともしたが、霧は出なかった。'); }
  }
  if (f.tend) { needOil = Math.max(1, Math.round((needOil - 0.8 * f.tend) * 10) / 10); f.tend = 0; }
  s.dur = clamp(s.dur, -1, MAX.dur);
  let out = '';
  if (!alive.length) out = '島に灯りを守る者がいなくなった。';
  else if (keepers === 0) out = '灯り番が誰もおらず、灯りが消えた。';
  else if (s.dur <= 0) out = '灯台が崩れ、灯りが消えた。';
  else if (s.oil < needOil) out = '灯油が尽き、灯りが消えた。';
  if (out) { L.push(out); s.status = 'over'; s.endReason = out; bad = true; }
  else { s.oil -= needOil; L.push(`灯りは朝まで守られた（灯油${needOil}）。`); }

  s.oil = clamp(Math.round(s.oil * 10) / 10, 0, MAX.oil);
  s.food = clamp(Math.round(s.food), 0, MAX.food);
  s.dur = clamp(Math.round(s.dur * 10) / 10, 0, MAX.dur);
  ['afterStorm', 'rotRecent', 'newcomers'].forEach(k => { if (f[k] > 0 && !(k === 'afterStorm' && today.storm)) f[k]--; });

  const entry = { day: s.day, lines: L, bad, w: today.storm ? 'storm' : today.fog ? 'fog' : 'clear' };
  s.log.push(entry);
  if (s.log.length > 400) s.log.shift();
  if (s.status === 'play') {
    s.day++;
    if (s.day > GOAL) { s.status = 'clear'; s.endReason = `${GOAL}日間、灯りを守り抜いた。`; }
  }
  return entry;
}

/* ---------- 時間の進行 ---------- */
function catchUp() {
  const now = Date.now();
  const el = Math.max(0, now - (S.lastSeen || now));
  S.lastSeen = now;
  if (S.status !== 'play') { save(); return; }
  S.progress += el;
  const n = Math.floor(S.progress / HOUR);
  S.progress -= n * HOUR;
  advance(n, el);
}
function advance(n, el) {
  const entries = [];
  const before = { oil: S.oil, food: S.food, dur: S.dur, n: S.residents.length };
  if (n > 0) Object.keys(talks).forEach(k => delete talks[k]);
  for (let i = 0; i < n && S.status === 'play'; i++) entries.push(simDay(S));
  save();
  render();
  if (entries.length) showJournal(entries, el, before);
  else if (S.status !== 'play') showEnd();
}

/* ---------- 画面 ---------- */
function curWeather() {
  if (S.status === 'over') return 'over';
  if (S.flags.storm > 0 || (S.today && S.today.storm)) return 'storm';
  if (S.flags.fog > 0 || (S.today && S.today.fog)) return 'fog';
  return 'clear';
}
const CLUES = {
  storm: ['西の空が鉛色に沈んでいる。', 'カモメが低く、陸のほうへ逃げていく。', 'うねりが長く、重くなってきた。'],
  fog: ['風が止み、海が鏡のように静かだ。', '空気が湿って、遠くの岩がかすんで見える。'],
  clear: ['空は高く、雲がゆるやかに流れている。', '風はおだやかで、波も小さい。']
};
function skyReading() {
  const wx = rollWeather(S.seed, S.day, S.flags);
  const truth = wx.storm ? 'storm' : wx.fog ? 'fog' : 'clear';
  const watchers = S.residents.filter(p => effRole(p) === 'watch').length;
  const acc = Math.min(0.95, 0.6 + 0.12 * watchers);
  const r = rng(S.seed + S.day * 31337);
  let shown = truth;
  if (r() > acc) { const o = ['storm', 'fog', 'clear'].filter(x => x !== truth); shown = o[Math.floor(r() * 2)]; }
  const list = CLUES[shown];
  return { text: list[Math.floor(r() * list.length)], acc, watchers, cont: S.flags.storm > 0 };
}
function prepDone() { return !!(S.prep && S.prep.day === S.day); }
function renderTasks() {
  if (S.status !== 'play') { $('tasks').innerHTML = ''; return; }
  const n = S.pending.length, p = prepDone(), t = S.tendDay === S.day;
  $('tasks').innerHTML =
    `<button data-jump="c-decide" class="${n ? 'todo' : ''}">決断：${n ? `未 ${n}件` : 'なし'}</button>` +
    `<button data-jump="c-sky" class="${p ? '' : 'todo'}">備え：${p ? '済' : '未確認'}</button>` +
    `<button data-jump="c-tend" class="${t ? '' : 'todo'}">手入れ：${t ? '済' : '未'}</button>`;
}
function renderIsland() {
  if (S.status !== 'play') { $('island').innerHTML = ''; return; }
  let html = '';
  S.pending.forEach(p => {
    const left = p.expire - S.day;
    if (p.type === 'wreck') {
      const sick = p.people.some(q => q.sick);
      html += `<div class="card urgent" ${S.pending[0] === p ? 'id="c-decide"' : ''}><div class="h"><b>決めること：難破船</b><span>あと${left}日</span></div>
        <p>岩場に${p.people.length}人がしがみついている。${sick ? '顔色の悪い者がいる。' : ''}助ければ食料${8 * p.people.length}が要る。待たせるほど弱っていく。</p>
        <div class="seg"><button data-pend="${p.id}" data-ch="1">助ける</button><button data-pend="${p.id}" data-ch="0">見送る</button></div></div>`;
    } else {
      html += `<div class="card urgent" ${S.pending[0] === p ? 'id="c-decide"' : ''}><div class="h"><b>決めること：謎の来訪者</b><span>あと${left}日</span></div>
        <p>${LOOKS[p.look]}が、桟橋で返事を待っている。</p>
        <div class="seg"><button data-pend="${p.id}" data-ch="1">迎える</button><button data-pend="${p.id}" data-ch="0">追い返す</button></div></div>`;
    }
  });
  const sky = skyReading();
  const prep = prepDone() ? S.prep.kind : '';
  html += `<div class="card ${prep ? '' : 'need'}" id="c-sky"><div class="h"><b>空と海の様子</b><span>見張り${sky.watchers}人・読みの確かさ${Math.round(sky.acc * 100)}%</span></div>
    <p>${sky.cont ? '嵐はまだ居座りそうだ。' : sky.text}</p>
    <div class="seg3">${[['storm', '嵐に備える'], ['fog', '霧に備える'], ['none', '備えない']].map(([k, t]) => `<button data-prep="${k}" class="${prep === k ? 'on' : ''}">${t}</button>`).join('')}</div></div>`;
  const done = S.tendDay === S.day;
  html += done ? `<div class="done1" id="c-tend">灯台の手入れ：完了（成功${S.lastTend || 0}回）</div>`
    : `<div class="card need" id="c-tend"><div class="h"><b>灯台の手入れ</b><span>1日1回</span></div><button class="btn small" id="tendBtn">芯を切る</button></div>`;
  $('island').innerHTML = html;
}
function decide(id, ok) {
  const p = S.pending.find(x => x.id === id);
  if (!p) return;
  const L = [];
  resolvePending(S, p, ok, L);
  S.pending = S.pending.filter(x => x !== p);
  const last = S.log[S.log.length - 1];
  if (last) last.lines.push(...L.map(x => '【決断】' + x));
  else S.log.push({ day: S.day, lines: L.map(x => '【決断】' + x), bad: false, w: 'clear' });
  save(); render();
  toast(L.join(''));
}
function toast(msg) {
  openSheet(`<h2>決断</h2><div class="body"><p style="line-height:1.8">${msg}</p></div><button class="btn" id="closeSheet">島へ戻る</button>`);
}

/* ---------- 住人との会話 ---------- */
const talks = {};
function talkLine(p) {
  const pick = a => a[Math.floor(Math.random() * a.length)];
  const role = effRole(p);
  const eat = Math.ceil(S.residents.length * 2.5);
  if (p.strike) return pick(['もう誰の言うことも聞かねえ。', '腹が減ってるのに働けるかよ。']);
  if (p.sick) return pick(['熱が…灯りは、大丈夫か…', 'すまねえ、しばらく動けそうにない。']);
  if (p.hp < 25) return pick(['足がもう、言うことを聞かない…', '少し、横にならせてくれ…']);
  if (S.unrest >= 70 && p.hp < 70) return pick(['みんな陰でぼやいてる。そろそろ何か起きるぞ。', 'あんたのやり方に、ついていけないってやつがいる。']);
  if (S.food < eat * 2) return pick(['米びつがもう底をつきそうだ。', '今夜の飯、足りるのか？']);
  if (S.oil < 25 && role === 'light') return '油が心細い。このままじゃ何晩ももたない。';
  if (S.dur < 35 && role === 'repair') return '壁のひびが広がってる。人手がほしい。';
  if (S.unrest >= 40) return pick(['近ごろ、みんな口数が減ったな。', '誰かが夜中に倉庫の前をうろついてた。']);
  if (p.id >= 5 && Math.random() < 0.5) return pick(['拾ってもらった命だ。何でもやるよ。', '海の上で、この灯りだけが見えていたんだ。']);
  return pick({
    light: ['灯りは俺が守る。', 'レンズを磨くと、海がよく見えるんだ。'],
    watch: ['沖は静かだ…今のところはな。', '遠くに船影はない。'],
    fish: ['今日は潮がいい。', '網が少しほつれてきた。'],
    repair: ['釘が足りねえが、なんとかする。', 'この灯台、見た目より頑丈だぜ。'],
    rest: ['ありがたい、少し休ませてもらうよ。', '波の音を聞いてると眠くなる。'],
    collapse: ['…ちょっとだけ、目を閉じさせてくれ。']
  }[role] || ['…']);
}

/* ---------- 灯台の手入れ ---------- */
let mg = null;
function openTend() {
  mg = { round: 0, succ: 0, pos: 0, dir: 1, speed: 0.7, w: 0.22, z: 0.2 + Math.random() * 0.55, t: 0, done: false };
  openSheet(`<h2>灯台の手入れ</h2><div class="sub">芯の焦げを切る。動く印が光の帯に入った瞬間に押す（3回）。成功するほど今夜の灯油が減り、灯台も少し直る。</div>
    <div class="mg"><div class="zone" id="mgZone"></div><div class="mark" id="mgMark"></div></div>
    <div class="sub" id="mgMsg">1回目</div><button class="btn" id="mgTap">切る</button>`);
  placeZone();
  requestAnimationFrame(mgLoop);
}
function placeZone() { const z = $('mgZone'); z.style.left = mg.z * 100 + '%'; z.style.width = mg.w * 100 + '%'; }
function mgLoop(ts) {
  if (!mg || mg.done || !$('mgMark')) return;
  const dt = mg.t ? Math.min(0.05, (ts - mg.t) / 1000) : 0; mg.t = ts;
  mg.pos += mg.dir * mg.speed * dt;
  if (mg.pos > 1) { mg.pos = 1; mg.dir = -1; } if (mg.pos < 0) { mg.pos = 0; mg.dir = 1; }
  $('mgMark').style.left = mg.pos * 100 + '%';
  requestAnimationFrame(mgLoop);
}
function mgTap() {
  if (!mg || mg.done) return;
  const hit = mg.pos >= mg.z && mg.pos <= mg.z + mg.w;
  if (hit) mg.succ++;
  mg.round++;
  if (mg.round >= 3) {
    mg.done = true;
    S.flags.tend = mg.succ; S.lastTend = mg.succ; S.tendDay = S.day;
    S.dur = clamp(S.dur + mg.succ, 0, MAX.dur);
    save();
    $('mgMsg').textContent = `${hit ? '切れた！' : '外れた。'} ` + (mg.succ ? `成功${mg.succ}回：今夜の灯油−${(0.8 * mg.succ).toFixed(1)}、灯台の耐久＋${mg.succ}` : 'うまく切れず、効果はなかった。');
    const b = $('mgTap'); b.id = 'closeSheet'; b.textContent = '島へ戻る';
    render();
    return;
  }
  mg.speed *= 1.4; mg.w *= 0.8; mg.z = Math.random() * (1 - mg.w);
  placeZone();
  $('mgMsg').textContent = `${hit ? '切れた！' : '外れた。'} ${mg.round + 1}回目`;
}

function renderSnd() {
  const b = $('sndBtn'), on = Snd.isOn();
  b.textContent = on ? '音 オン' : '音 オフ'; b.classList.toggle('on', on);
}
const $ = id => document.getElementById(id);
let tab = 'res';

function gauge(label, val, max, unit, lowAt) {
  const pct = clamp(val / max * 100, 0, 100);
  return `<div class="g"><div class="lbl"><span>${label}</span><b>${Math.round(val)}${unit || ''}</b></div><div class="bar ${val <= lowAt ? 'low' : ''}"><i style="width:${pct}%"></i></div></div>`;
}
function render() {
  $('dayNum').textContent = Math.min(S.day, GOAL);
  const w = S.status === 'play' ? (S.flags.storm > 0 ? '嵐が続く見込み。' : S.flags.fog > 0 ? '霧が残りそうだ。' : '') : '';
  const remain = Math.ceil((HOUR - S.progress) / 60000);
  $('weather').textContent = S.status === 'play' ? `次の夜まで：閉じている間の${remain}分。${w}` : S.endReason;
  $('gauges').innerHTML =
    gauge('灯油', S.oil, MAX.oil, '', 20) + gauge('食料', S.food, MAX.food, '', 15) +
    gauge('灯台の耐久', S.dur, MAX.dur, '', 25) + gauge('体力の平均', avgHp(S), 100, '', 35);

  const roles = S.residents.map(effRole);
  const keepers = roles.filter(x => x === 'light').length;
  const fishers = roles.filter(x => x === 'fish').length;
  const need = oilNeed(keepers, false, false);
  const gain = fishers * 3;
  const eat = Math.ceil(S.residents.length * 2.5);
  const u = clamp(S.unrest, 0, 100);
  const uTxt = u >= 85 ? '反乱寸前' : u >= 70 ? '危険' : u >= 40 ? '高め' : '落ち着いている';
  const uCol = u >= 70 ? 'var(--red)' : u >= 40 ? 'var(--orange)' : 'var(--amber)';
  $('unrest').className = 'unrest' + (u >= 85 && S.status === 'play' ? ' danger' : '');
  $('unrest').innerHTML = `<div class="lbl"><span>住人の不満</span><span style="color:${uCol}">${uTxt}</span></div><div class="bar"><i style="width:${Math.max(3, u)}%;background:${uCol}"></i></div>`;
  $('forecast').innerHTML =
    `晴れの夜の見込み：灯油 <b>−${need}</b>（漁で+${gain}）、食料 <b>−${eat}</b>（漁で+${fishers * 10}）<br>` +
    `住人 <b>${S.residents.length}人</b>` +
    (keepers === 0 ? '<br><span class="warn">灯り番がいません。このままでは今夜灯りが消えます。</span>' : '') +
    (S.residents.some(p => effRole(p) === 'collapse') ? '<br><span class="warn">倒れそうな住人がいます。</span>' : '');

  renderTasks(); renderIsland(); renderRes(); renderRules(); renderPol(); renderLog();
  renderSnd(); Snd.setWeather(curWeather());
}
function renderRes() {
  $('p-res').innerHTML = S.residents.map(p => {
    const tags = (p.sick ? `<span class="tag red">病気 ${p.sick}日</span>` : '') + (p.strike ? `<span class="tag red">反乱中</span>` : '') + (effRole(p) === 'collapse' ? `<span class="tag red">倒れそう</span>` : '');
    return `<div class="res"><div class="top"><span class="name"><button class="tbtn" data-talk="${p.id}">${p.name}</button>${tags}</span><span style="font-size:13px;color:var(--muted)">体力 ${Math.round(p.hp)}</span></div>
    <div class="bar ${p.hp < 35 ? 'low' : ''}"><i style="width:${p.hp}%"></i></div>
    <div class="roles">${ROLE_KEYS.map(k => `<button data-pid="${p.id}" data-role="${k}" class="${p.role === k ? 'on' : ''}">${ROLES[k]}</button>`).join('')}</div>${talks[p.id] ? `<div class="talk">「${talks[p.id]}」</div>` : ''}</div>`;
  }).join('') + '<div class="help">名前をタップすると話せます。</div>' || '<div class="entry">島には誰も残っていない。</div>';
}
function opt(list, cur) { return list.map(([v, t]) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${t}</option>`).join(''); }
function renderRules() {
  const roleList = ROLE_KEYS.map(k => [k, ROLES[k]]);
  $('p-rules').innerHTML = S.rules.map((r, i) => {
    if (!r) return `<div class="rule"><div class="h"><span>指示札${i + 1}</span></div><button class="btn small ghost" data-add="${i}">＋ 札を置く</button></div>`;
    const c = CONDS[r.cond];
    return `<div class="rule"><div class="h"><span>指示札${i + 1}</span><button class="btn small ghost" data-del="${i}">外す</button></div>
      <div class="row">もし <select class="wide" data-i="${i}" data-k="cond">${opt(Object.keys(CONDS).map(k => [k, CONDS[k].t]), r.cond)}</select></div>
      <div class="row">${c.v ? `<select data-i="${i}" data-k="val">${opt(THRESH.map(t => [t, t]), r.val)}</select> 以下なら、` : 'なら、'}</div>
      <div class="row">${r.cond === 'hp_any' ? 'その人を' : `<select data-i="${i}" data-k="from">${opt(roleList, r.from)}</select> の1人を`} <select data-i="${i}" data-k="to">${opt(roleList, r.to)}</select> へ回す</div></div>`;
  }).join('') + '<div class="help">指示札は毎日、上から順に確かめます。条件を満たした日だけ、その日に限り別の役割へ回します。「誰かの体力が」の札は、その数値以下になった住人を全員それぞれ回します。役割から回す札では、休みへ回すときは一番疲れた人、それ以外は一番元気な人が選ばれます。</div>';
}
function renderPol() {
  const seg = (key, a, b) => `<div class="seg"><button data-pol="${key}" data-val="${a[0]}" class="${S.policy[key] === a[0] ? 'on' : ''}">${a[1]}</button><button data-pol="${key}" data-val="${b[0]}" class="${S.policy[key] === b[0] ? 'on' : ''}">${b[1]}</button></div>`;
  $('p-pol').innerHTML =
    `<div class="pol"><p>難破船を見つけて、決めないまま3日たったら（助けると住人が増えるが、食料が減り病気も持ち込まれやすい。見送ると不満が増す）</p>${seg('wreck', ['save', '助ける'], ['ignore', '見送る'])}</div>` +
    `<div class="pol"><p>謎の来訪者が来て、決めないまま2日たったら（商人・盗人・予言者のどれか。見た目は当てにならないこともある。見張りがいれば盗みは防げる）</p>${seg('visitor', ['welcome', '迎える'], ['refuse', '追い返す'])}</div>` +
    `<div class="help">嵐のあとは難破船と食料の腐敗が増え、腐敗や助けた人から病気が広がり、病気と空腹は不満を高め、不満が限界を超えると反乱が起きます。反乱の夜に見張りがいないと灯室が襲われます。</div>`;
}
const CRIT = ['反乱', '帰らぬ人', '灯りが消え', '灯りが揺らいだ', '嵐が来た', '盗まれ', '食料が足りず', '灯室に押し入', '倒れ込んだ', 'くすぶって'];
const EVT = ['補給船', '難破船', '来訪者', '熱', '病', '腐った', '予言', '決断', '備え', '指示札'];
function lineHtml(x) {
  if (CRIT.some(k => x.includes(k))) return `<span class="ln crit"><span class="lab">危機</span>${x}</span>`;
  if (EVT.some(k => x.includes(k))) return `<span class="ln ev"><span class="lab ev">出来事</span>${x}</span>`;
  return `<span class="ln norm">${x}</span>`;
}
function entryHtml(e) { return `<div class="entry ${e.bad ? 'bad' : ''}"><div class="d">第${e.day}日 ${e.w === 'storm' ? '嵐' : e.w === 'fog' ? '霧' : '晴れ'}</div>${e.lines.map(lineHtml).join('')}</div>`; }
function summaryHtml(entries, before) {
  const storms = entries.filter(e => e.w === 'storm').length, fogs = entries.filter(e => e.w === 'fog').length;
  const all = entries.flatMap(e => e.lines);
  const deaths = all.filter(x => x.includes('帰らぬ人')).length;
  const revolts = all.filter(x => x.includes('反乱が起きた')).length;
  const d = (a, b) => { const v = Math.round(a - b); return v > 0 ? `+${v}` : `${v}`; };
  const parts = [`${entries.length}日経過`];
  if (storms) parts.push(`嵐${storms}日`); if (fogs) parts.push(`霧${fogs}日`);
  const lines = [parts.join('／'), `灯油 ${d(S.oil, before.oil)}／食料 ${d(S.food, before.food)}／耐久 ${d(S.dur, before.dur)}／住人 ${S.residents.length}人（${d(S.residents.length, before.n)}）`];
  const bad = []; if (deaths) bad.push(`死者${deaths}人`); if (revolts) bad.push(`反乱${revolts}回`);
  if (bad.length) lines.push(`<span style="color:var(--red)">${bad.join('／')}</span>`);
  return `<div class="sum">${lines.join('<br>')}</div>`;
}
function renderLog() {
  const l = S.log.slice(-40).reverse();
  $('p-log').innerHTML = l.length ? l.map(entryHtml).join('') : '<div class="entry">まだ日誌はない。アプリを閉じると、島の時間が動き出す。</div>';
}

/* ---------- モーダル ---------- */
function openSheet(html) { $('sheet').innerHTML = html; $('modal').classList.add('on'); }
function closeSheet() { $('modal').classList.remove('on'); if (S.status !== 'play') showEnd(); }
function showJournal(entries, el, before) {
  const h = Math.floor(el / HOUR), m = Math.floor((el % HOUR) / 60000);
  const away = h ? `${h}時間${m}分` : `${m}分`;
  openSheet(`<h2>灯守の日誌</h2><div class="sub">留守の${away}のあいだに、${entries.length}日が過ぎた。${S.pending.length && S.status === 'play' ? `決めることが${S.pending.length}件ある。` : ''}</div>
    <div class="body">${before ? summaryHtml(entries, before) : ''}${entries.map(entryHtml).join('')}</div>
    <button class="btn" id="closeSheet">${S.status === 'play' ? '島へ戻る' : '結末を見る'}</button>`);
}
function showEnd() {
  const clear = S.status === 'clear';
  openSheet(`<div class="end"><h2>${clear ? '任期満了' : '灯りが消えた'}</h2>
    <p>${S.endReason}</p><p style="color:var(--muted)">${clear ? `生き残った住人 ${S.residents.length}人` : `第${S.day}日の夜`}</p></div>
    <button class="btn" id="restart">新しい任期を始める</button>`);
}

/* ---------- 操作 ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.id === 'sndBtn') { Snd.toggle(); renderSnd(); return; }
  if (t.dataset.tab) {
    tab = t.dataset.tab;
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b === t));
    document.querySelectorAll('.panel').forEach(p => p.classList.toggle('on', p.id === 'p-' + tab));
    const y = $('tabsTop').getBoundingClientRect().top + window.scrollY - 8;
    if (window.scrollY < y - 40 || window.scrollY > y) window.scrollTo({ top: y, behavior: 'smooth' });
    return;
  }
  if (t.dataset.jump) {
    const el = $(t.dataset.jump);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (S.status !== 'play' && !['restart', 'closeSheet', 'resetBtn'].includes(t.id)) return;
  if (t.dataset.talk) {
    const p = S.residents.find(x => x.id === +t.dataset.talk);
    if (p) { talks[p.id] = talkLine(p); talkMark = { id: p.id, until: performance.now() + 4000 }; renderRes(); }
  } else if (t.dataset.pend) {
    decide(+t.dataset.pend, t.dataset.ch === '1');
  } else if (t.dataset.prep) {
    S.prep = { kind: t.dataset.prep, day: S.day }; save(); renderIsland();
  } else if (t.id === 'tendBtn') {
    openTend();
  } else if (t.id === 'mgTap') {
    mgTap();
  } else if (t.dataset.role) {
    const p = S.residents.find(x => x.id === +t.dataset.pid);
    if (p) { p.role = t.dataset.role; save(); render(); }
  } else if (t.dataset.add) {
    S.rules[+t.dataset.add] = { cond: 'oil_lt', val: 30, from: 'fish', to: 'light' }; save(); render();
  } else if (t.dataset.del) {
    S.rules[+t.dataset.del] = null; save(); render();
  } else if (t.dataset.pol) {
    S.policy[t.dataset.pol] = t.dataset.val; save(); render();
  } else if (t.dataset.ff) {
    advance(+t.dataset.ff, +t.dataset.ff * HOUR);
  } else if (t.id === 'closeSheet') {
    closeSheet();
  } else if (t.id === 'restart') {
    S = newGame(); save(); $('modal').classList.remove('on'); render();
  } else if (t.id === 'resetBtn') {
    if (confirm('今の任期を捨てて、最初からやり直しますか？')) { S = newGame(); save(); render(); }
  }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.tagName !== 'SELECT' || t.dataset.i === undefined) return;
  const r = S.rules[+t.dataset.i];
  if (!r) return;
  r[t.dataset.k] = t.dataset.k === 'val' ? +t.value : t.value;
  if (t.dataset.k === 'cond' && CONDS[r.cond].v && !r.val) r.val = 30;
  if (t.dataset.k === 'cond' && r.cond === 'hp_any') r.to = 'rest';
  save(); render();
});

/* ---------- 開閉の検知 ---------- */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { catchUp(); Snd.resume(); }
  else { S.lastSeen = Date.now(); save(); Snd.pause(); }
});
window.addEventListener('pagehide', () => { S.lastSeen = Date.now(); save(); });
setInterval(() => { if (document.visibilityState === 'visible') { S.lastSeen = Date.now(); save(); } }, 2000);

/* ---------- ドット絵 ---------- */
const cv = $('scene'), cx = cv.getContext('2d');
const W = 160, H = 100;
function px(x, y, w, h, c) { cx.fillStyle = c; cx.fillRect(Math.round(x), Math.round(y), w, h); }
let talkMark = null;
const POS = {
  light: [[54, 24], [58, 24], [61, 24]], watch: [[98, 54], [102, 54], [94, 54]],
  repair: [[48, 51], [66, 51], [44, 51], [70, 51]], rest: [[40, 53], [43, 53], [17, 53], [20, 53], [14, 53]],
  down: [[38, 57], [16, 57], [42, 59], [12, 59], [20, 59]], pier: [[88, 55], [91, 55], [85, 55]]
};
function drawPerson(x, y, c) { px(x, y, 2, 2, '#f3d2b0'); px(x, y + 2, 2, 3, c); }
function drawSit(x, y, c) { px(x, y + 2, 2, 2, '#f3d2b0'); px(x, y + 4, 3, 1, c); }
function drawLying(x, y, c) { px(x, y, 2, 2, '#f3d2b0'); px(x + 2, y, 4, 2, c); }
function drawMark(x, y) { px(x - 1, y - 5, 4, 1, '#ffd968'); px(x, y - 4, 2, 1, '#ffd968'); }
function draw(t) {
  const st = S.status;
  const w = curWeather();
  const storm = w === 'storm', fog = w === 'fog';
  const sky = storm ? ['#4a3554', '#5a3d5e', '#6a4560', '#7a4c5e'] : st === 'over' ? ['#140b1c', '#1a1024', '#22132e', '#2a1a38'] : ['#c75a4a', '#d8664a', '#e9774a', '#f08f5a'];
  sky.forEach((c, i) => px(0, i * 14, W, 14, c));
  if (!storm && st !== 'over') { px(116, 16, 12, 12, '#ffe3a8'); px(114, 18, 16, 8, '#ffe3a8'); }
  const seaC = st === 'over' ? '#120a1a' : '#3b2148';
  px(0, 56, W, 44, '#5a2e5c'); px(0, 60, W, 40, seaC);
  for (let i = 0; i < 14; i++) { const wx = (i * 23 + t / 120 * (storm ? 3 : 1)) % (W + 10) - 10; px(wx, 66 + (i * 7) % 30, storm ? 8 : 5, 1, st === 'over' ? '#2a1a38' : '#e9774a'); }
  // 島
  px(10, 60, 80, 8, '#1a1024'); px(16, 56, 66, 4, '#1a1024'); px(26, 52, 44, 4, '#1a1024'); px(92, 60, 14, 4, '#1a1024');
  // 小屋
  px(22, 52, 14, 8, '#2a1a38'); px(20, 50, 18, 2, '#5a2e5c'); px(27, 55, 3, 5, '#ffd968');
  // 灯台
  px(52, 24, 12, 4, '#ffd968'); px(51, 22, 14, 2, '#1a1024'); px(54, 20, 8, 2, '#1a1024');
  for (let y = 28; y < 56; y += 2) { const w = 8 + Math.floor((y - 28) / 7) * 2; px(58 - w / 2, y, w, 2, (Math.floor(y / 6) % 2) ? '#f2e2d2' : '#c8323c'); }
  if (st !== 'over') {
    const a = (t / 1600) % (Math.PI * 2);
    const dir = Math.cos(a);
    cx.globalAlpha = 0.45; cx.fillStyle = '#ffd968';
    cx.beginPath(); cx.moveTo(58, 26);
    const len = 110 * Math.abs(dir) + 10, sx = dir >= 0 ? 1 : -1;
    cx.lineTo(58 + sx * len, 14); cx.lineTo(58 + sx * len, 38); cx.closePath(); cx.fill();
    cx.globalAlpha = 1;
  } else px(52, 24, 12, 4, '#3b2148');
  // 住人（役割ごとの定位置と動き）
  const used = {}, at = {};
  const col = { watch: '#8fd18a', repair: '#7aa7ff', light: '#1a1024', rest: '#c9a9b8', fish: '#e9774a', sick: '#ff6b6b', strike: '#ff6b6b', collapse: '#c9a9b8' };
  const slot = key => { used[key] = (used[key] || 0); const l = POS[key], i = used[key]++; const [x, y] = l[i % l.length]; return [x + Math.floor(i / l.length) * 3, y]; };
  const fishers = [];
  S.residents.forEach(p => {
    const r = effRole(p);
    if (r === 'fish') { fishers.push(p); return; }
    if (r === 'light') { const [x, y] = slot('light'); px(x, y, 2, 4, '#1a1024'); at[p.id] = [x, y]; return; }
    if (r === 'rest' || r === 'collapse') { const [x, y] = slot('rest'); drawSit(x, y, col[r]); at[p.id] = [x, y + 2]; return; }
    if (r === 'sick' || r === 'strike') { const [x, y] = slot('down'); drawLying(x, y, col[r]); at[p.id] = [x + 2, y]; return; }
    const [x, y] = slot(r); drawPerson(x, y, col[r]); at[p.id] = [x, y];
    if (r === 'watch' && st !== 'over') { const g = (t / 40 + x * 7) % 40; px(x + 3 + g, y + 1, 1, 1, '#ffe3a8'); }
    if (r === 'repair' && Math.floor(t / 300 + x) % 7 === 0) { px(x + 2, y + 1, 1, 1, '#ffb347'); px(x + 3, y, 1, 1, '#ffd968'); px(x + 1, y - 1, 1, 1, '#ffb347'); }
  });
  if (fishers.length) {
    if (!storm) {
      const bx = 112 + Math.sin(t / 900) * 4, by = 74 + Math.sin(t / 500);
      px(bx, by, 16, 3, '#1a1024'); px(bx + 2, by + 3, 12, 1, '#1a1024');
      fishers.forEach((p, i) => {
        const x = bx + 3 + (i % 3) * 4 + Math.floor(i / 3) * 2, y = by - 5;
        drawPerson(x, y, col.fish); at[p.id] = [x, y];
        if (i === 0) { cx.strokeStyle = '#f3d2b0'; cx.lineWidth = 1; cx.beginPath(); cx.moveTo(x + 2.5, y + 2); cx.lineTo(x + 9, y - 3); cx.lineTo(x + 10, by + 6); cx.stroke(); const rr = (t / 300) % 6; px(x + 10 - rr, by + 7, 1 + rr * 2, 1, '#e9774a'); }
      });
    } else fishers.forEach(p => { const [x, y] = slot('pier'); drawPerson(x, y, col.fish); at[p.id] = [x, y]; });
  }
  if (talkMark && performance.now() < talkMark.until && at[talkMark.id] && Math.floor(t / 250) % 2 === 0) { const [x, y] = at[talkMark.id]; drawMark(x, y); }
  if (storm) { cx.fillStyle = '#c9a9b8'; for (let i = 0; i < 40; i++) { const rx = (i * 37 + t / 6) % W, ry = (i * 53 + t / 4) % H; cx.fillRect(rx, ry, 1, 3); } }
  if (fog) { cx.globalAlpha = 0.45; px(0, 30, W, 50, '#e8d8e0'); cx.globalAlpha = 1; }
  requestAnimationFrame(draw);
}

/* ---------- 起動 ---------- */
$('ver').textContent = '版 ' + APP_VERSION;
// 開いたらすぐ音を用意し、スマホでも最初のタッチで鳴るように（スマホは「指を離したとき」しか音を許さないので pointerup・touchend・click も見る）
['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'].forEach(ev => document.addEventListener(ev, () => Snd.unlock(), { capture: true, passive: true }));
if (!document.hidden) Snd.unlock();
S = load();
if (new URLSearchParams(location.search).has('debug')) $('debug').classList.add('on');
catchUp();
render();
if (S.status !== 'play' && !$('modal').classList.contains('on')) showEnd();
requestAnimationFrame(draw);
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    reg.update();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update(); });
  });
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded || !navigator.serviceWorker.controller) return;
    reloaded = true; S.lastSeen = Date.now(); save(); location.reload();
  });
}
