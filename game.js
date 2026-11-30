'use strict';
const HOUR = 3600000;
const GOAL = 100;
const KEY = 'himori-save-v1';
const ROLES = { watch: '見張り', fish: '漁', repair: '修理', light: '灯り番', rest: '休み' };
const ROLE_KEYS = ['watch', 'fish', 'repair', 'light', 'rest'];
const NAMES = ['源次', '千代', '鉄平', 'お凛', '浜吉'];
const EXTRA = ['弥助', 'おとき', '権六', '小春', '与市', 'お菊', '佐吉', 'たえ', '文蔵', 'おまつ', '勘太', 'おせん'];
const CONDS = {
  oil_lt: { t: '灯油が', v: true }, food_lt: { t: '食料が', v: true }, dur_lt: { t: '灯台の耐久が', v: true },
  hp_lt: { t: '体力の平均が', v: true }, storm: { t: '嵐の日', v: false }, fog: { t: '霧の日', v: false },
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
    flags: { storm: 0, fog: 0, afterStorm: 0, warned: 0, shipLate: 0, rotRecent: 0, newcomers: 0 },
    today: { storm: false, fog: false },
    log: [], status: 'play', endReason: ''
  };
}
function load() {
  try { const d = JSON.parse(localStorage.getItem(KEY)); if (d && d.v === 1) return d; } catch (e) { }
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
    case 'hp_lt': return avgHp(s) <= rule.val;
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

/* ---------- 1日の計算 ---------- */
function simDay(s) {
  const r = rng(s.seed + s.day * 7919);
  const L = [];
  let bad = false;
  const f = s.flags;
  const today = { storm: false, fog: false };

  // 天気
  if (f.storm > 0) { today.storm = true; f.storm--; L.push('嵐が続いている。'); }
  else {
    const p = 0.07 + Math.min(s.day, GOAL) * 0.0013;
    if (r() < p) { today.storm = true; f.storm = Math.floor(r() * 3); L.push('嵐が来た。海が荒れ狂う。'); }
  }
  if (!today.storm) {
    if (f.fog > 0) { today.fog = true; f.fog--; L.push('霧が晴れない。'); }
    else if (r() < 0.1) { today.fog = true; f.fog = r() < 0.4 ? 1 : 0; L.push('濃い霧が島を包んだ。'); }
  }
  if (today.storm && f.storm === 0) f.afterStorm = 2;
  s.today = today;

  // 役割（指示札を反映）
  const alive = s.residents;
  const roleOf = new Map(alive.map(p => [p.id, effRole(p)]));
  s.rules.forEach((rule, i) => {
    if (!rule || rule.from === rule.to || !condMet(s, rule, today)) return;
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
      const k = today.fog ? 0.5 : 1;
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
    if (today.fog && watch === 0) { L.push('霧の中で叫び声がした。見張りがおらず、船は見つからなかった。'); s.unrest += 5; }
    else if (s.policy.wreck === 'save') {
      const n = 1 + (r() < 0.4 ? 1 : 0);
      const names = [];
      for (let i = 0; i < n; i++) {
        const p = { id: s.nextId++, name: pickName(s), hp: 40, role: 'rest', sick: 0, strike: 0 };
        if (r() < 0.25) p.sick = 3;
        alive.push(p); roleOf.set(p.id, 'rest'); names.push(p.name + (p.sick ? '（熱あり）' : ''));
      }
      s.food -= 8 * n;
      f.newcomers = 3;
      L.push(`難破船を見つけ、${names.join('と')}を助けた。食料${8 * n}を分けた。`);
    } else { L.push('難破船を見送った。住人たちは目をそらした。'); s.unrest += 10; }
  }
  // 来訪者
  if (r() < 0.04) {
    if (s.policy.visitor === 'refuse') L.push('謎の来訪者の小舟を追い返した。');
    else {
      const t = r();
      if (t < 0.4) {
        if (s.food >= 10) { s.food -= 10; s.oil += 20; L.push('謎の来訪者が食料10と灯油20を交換していった。'); }
        else L.push('謎の来訪者は取引できるものがないと去った。');
      } else if (t < 0.7) {
        if (watch > 0) L.push('謎の来訪者が倉庫に忍び込もうとしたが、見張りが追い払った。');
        else { s.oil -= 15; s.food -= 10; L.push('謎の来訪者に灯油15と食料10を盗まれた。'); bad = true; }
      } else { f.warned = 1; L.push('謎の来訪者が「次の嵐は厳しい」と告げて去った。'); }
    }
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
  const needOil = oilNeed(keepers, today.storm, today.fog);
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
  for (let i = 0; i < n && S.status === 'play'; i++) entries.push(simDay(S));
  save();
  render();
  if (entries.length) showJournal(entries, el);
  else if (S.status !== 'play') showEnd();
}

/* ---------- 画面 ---------- */
function curWeather() {
  if (S.status === 'over') return 'over';
  if (S.flags.storm > 0 || (S.today && S.today.storm)) return 'storm';
  if (S.flags.fog > 0 || (S.today && S.today.fog)) return 'fog';
  return 'clear';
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
  const unrestTxt = S.unrest >= 70 ? '<span class="warn">かなり高い</span>' : S.unrest >= 40 ? '高め' : '落ち着いている';
  $('forecast').innerHTML =
    `晴れの夜の見込み：灯油 <b>−${need}</b>（漁で+${gain}）、食料 <b>−${eat}</b>（漁で+${fishers * 10}）<br>` +
    `住人 <b>${S.residents.length}人</b>・不満 ${unrestTxt}` +
    (keepers === 0 ? '<br><span class="warn">灯り番がいません。このままでは今夜灯りが消えます。</span>' : '') +
    (S.residents.some(p => effRole(p) === 'collapse') ? '<br><span class="warn">倒れそうな住人がいます。</span>' : '');

  renderRes(); renderRules(); renderPol(); renderLog();
  renderSnd(); Snd.setWeather(curWeather());
}
function renderRes() {
  $('p-res').innerHTML = S.residents.map(p => {
    const tags = (p.sick ? `<span class="tag red">病気 ${p.sick}日</span>` : '') + (p.strike ? `<span class="tag red">反乱中</span>` : '') + (effRole(p) === 'collapse' ? `<span class="tag red">倒れそう</span>` : '');
    return `<div class="res"><div class="top"><span class="name">${p.name}${tags}</span><span style="font-size:13px;color:var(--muted)">体力 ${Math.round(p.hp)}</span></div>
    <div class="bar ${p.hp < 35 ? 'low' : ''}"><i style="width:${p.hp}%"></i></div>
    <div class="roles">${ROLE_KEYS.map(k => `<button data-pid="${p.id}" data-role="${k}" class="${p.role === k ? 'on' : ''}">${ROLES[k]}</button>`).join('')}</div></div>`;
  }).join('') || '<div class="entry">島には誰も残っていない。</div>';
}
function opt(list, cur) { return list.map(([v, t]) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${t}</option>`).join(''); }
function renderRules() {
  const roleList = ROLE_KEYS.map(k => [k, ROLES[k]]);
  $('p-rules').innerHTML = S.rules.map((r, i) => {
    if (!r) return `<div class="rule"><div class="h"><span>指示札${i + 1}</span></div><button class="btn small ghost" data-add="${i}">＋ 札を置く</button></div>`;
    const c = CONDS[r.cond];
    return `<div class="rule"><div class="h"><span>指示札${i + 1}</span><button class="btn small ghost" data-del="${i}">外す</button></div>
      もし <select data-i="${i}" data-k="cond">${opt(Object.keys(CONDS).map(k => [k, CONDS[k].t]), r.cond)}</select>
      ${c.v ? `<select data-i="${i}" data-k="val">${opt(THRESH.map(t => [t, t]), r.val)}</select> 以下なら` : 'なら'}<br>
      <select data-i="${i}" data-k="from">${opt(roleList, r.from)}</select> の1人を
      <select data-i="${i}" data-k="to">${opt(roleList, r.to)}</select> へ回す</div>`;
  }).join('') + '<div class="help">指示札は毎日、上から順に確かめます。条件を満たした日だけ、その日に限り1人を別の役割へ回します。休みへ回すときは一番疲れた人、それ以外は一番元気な人が選ばれます。</div>';
}
function renderPol() {
  const seg = (key, a, b) => `<div class="seg"><button data-pol="${key}" data-val="${a[0]}" class="${S.policy[key] === a[0] ? 'on' : ''}">${a[1]}</button><button data-pol="${key}" data-val="${b[0]}" class="${S.policy[key] === b[0] ? 'on' : ''}">${b[1]}</button></div>`;
  $('p-pol').innerHTML =
    `<div class="pol"><p>難破船を見つけたら（助けると住人が増えるが、食料が減り病気も持ち込まれやすい。見送ると不満が増す）</p>${seg('wreck', ['save', '助ける'], ['ignore', '見送る'])}</div>` +
    `<div class="pol"><p>謎の来訪者が来たら（取引・盗み・予言のどれか。見張りがいれば盗みは防げる）</p>${seg('visitor', ['welcome', '迎える'], ['refuse', '追い返す'])}</div>` +
    `<div class="help">嵐のあとは難破船と食料の腐敗が増え、腐敗や助けた人から病気が広がり、病気と空腹は不満を高め、不満が限界を超えると反乱が起きます。反乱の夜に見張りがいないと灯室が襲われます。</div>`;
}
function entryHtml(e) { return `<div class="entry ${e.bad ? 'bad' : ''}"><div class="d">第${e.day}日 ${e.w === 'storm' ? '嵐' : e.w === 'fog' ? '霧' : '晴れ'}</div>${e.lines.join('<br>')}</div>`; }
function renderLog() {
  const l = S.log.slice(-40).reverse();
  $('p-log').innerHTML = l.length ? l.map(entryHtml).join('') : '<div class="entry">まだ日誌はない。アプリを閉じると、島の時間が動き出す。</div>';
}

/* ---------- モーダル ---------- */
function openSheet(html) { $('sheet').innerHTML = html; $('modal').classList.add('on'); }
function closeSheet() { $('modal').classList.remove('on'); if (S.status !== 'play') showEnd(); }
function showJournal(entries, el) {
  const h = Math.floor(el / HOUR), m = Math.floor((el % HOUR) / 60000);
  const away = h ? `${h}時間${m}分` : `${m}分`;
  openSheet(`<h2>灯守の日誌</h2><div class="sub">留守の${away}のあいだに、${entries.length}日が過ぎた。</div>
    <div class="body">${entries.map(entryHtml).join('')}</div>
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
    return;
  }
  if (S.status !== 'play' && !['restart', 'closeSheet', 'resetBtn'].includes(t.id)) return;
  if (t.dataset.role) {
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
const POS = { light: [[56, 30], [60, 30], [52, 30]], watch: [[96, 56], [100, 56]], repair: [[48, 62], [66, 62], [44, 62]], rest: [[28, 62], [32, 62], [24, 62], [36, 62], [20, 62]] };
function drawPerson(x, y, c) { px(x, y, 2, 2, '#f3d2b0'); px(x, y + 2, 2, 3, c); }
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
  // 住人
  const used = {};
  const col = { watch: '#8fd18a', repair: '#7aa7ff', light: '#ffd968', rest: '#c9a9b8', fish: '#e9774a', sick: '#ff6b6b', strike: '#ff6b6b', collapse: '#c9a9b8' };
  let fishN = 0;
  S.residents.forEach(p => {
    let r = effRole(p);
    if (r === 'fish') { fishN++; return; }
    const key = ['sick', 'strike', 'collapse'].includes(r) ? 'rest' : r;
    used[key] = (used[key] || 0);
    const list = POS[key]; const i = used[key]++;
    const [x, y] = list[i % list.length];
    drawPerson(x + Math.floor(i / list.length) * 3, y - (key === 'light' ? 0 : 5), col[r]);
  });
  if (fishN && !storm) {
    const bx = 112 + Math.sin(t / 900) * 4, by = 74 + Math.sin(t / 500);
    px(bx, by, 16, 3, '#1a1024'); px(bx + 2, by + 3, 12, 1, '#1a1024');
    for (let i = 0; i < fishN; i++) drawPerson(bx + 3 + i * 4, by - 5, col.fish);
  }
  if (storm) { cx.fillStyle = '#c9a9b8'; for (let i = 0; i < 40; i++) { const rx = (i * 37 + t / 6) % W, ry = (i * 53 + t / 4) % H; cx.fillRect(rx, ry, 1, 3); } }
  if (fog) { cx.globalAlpha = 0.45; px(0, 30, W, 50, '#e8d8e0'); cx.globalAlpha = 1; }
  requestAnimationFrame(draw);
}

/* ---------- 起動 ---------- */
['pointerdown', 'touchend', 'keydown'].forEach(ev => document.addEventListener(ev, () => Snd.unlock(), { passive: true }));
S = load();
if (new URLSearchParams(location.search).has('debug')) $('debug').classList.add('on');
catchUp();
render();
if (S.status !== 'play' && !$('modal').classList.contains('on')) showEnd();
requestAnimationFrame(draw);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
