/* =========================================================
   しゃべり続けエンジン（パイロット・検定 共通）
   - マイク音量で沈黙を判定（ゲームオーバー判定）
   - Chrome音声認識で文字数をカウント
   ========================================================= */

// Googleスプレッドシートの受信URL（Apps Script ウェブアプリ）
const ENDPOINT = "https://script.google.com/macros/s/AKfycbw81cpPMRgalMTcT6R05VORLLHxjkC8mv4HSSNLxCDuFParg5eCxCWZ-XM0RRIcPIY/exec";

const TEXTS = [
  { id:"A1", theme:"学歴なんていらない",
    body:"学歴なんて、もういらない時代だ。大学で四年間座っているより、社会に出て手を動かした方がよほど力がつく。企業の採用も実力重視に変わりつつあるし、ネットを使えば何でも独学できる。肩書きにしがみつく人ほど、中身がないものだ。" },
  { id:"A2", theme:"学歴なんていらない",
    body:"正直、学歴に意味なんてないと思う。いい大学を出ても仕事ができない人はいくらでもいるし、高卒で起業して成功した人もたくさんいる。偏差値で人の価値を測るなんて時代遅れだ。大事なのは学校名じゃなく、何ができるかだろう。" },
  { id:"B1", theme:"紙の本なんてしょうもない",
    body:"紙の本なんて、正直しょうもない。重いし、場所を取るし、検索もできない。電子書籍ならスマホ一台で何千冊も持ち歩けて、文字の大きさも自由に変えられる。それでも紙にこだわるのは、ただの懐古趣味かカッコつけにすぎない。" },
  { id:"B2", theme:"紙の本なんてしょうもない",
    body:"今どき紙の本を買う意味が分からない。電子書籍の方が安いし、発売日にすぐ読めるし、読み終わっても部屋が散らからない。紙の匂いがいいとか言う人もいるけど、それは内容と関係ない。本の価値は中身であって、紙じゃない。" },
  { id:"C1", theme:"都会vs田舎（都会派）",
    body:"田舎に住む意味なんてない。電車は一時間に一本、買い物は車がないと行けないし、遊ぶ場所もない。仕事も少なくて給料も安い。自然がいいなんて言うけど、それは旅行で行けば十分だ。若いうちは都会に出るべきだ。" },
  { id:"C2", theme:"都会vs田舎（田舎派）",
    body:"都会なんて人が住むところじゃない。家賃は高いのに部屋は狭いし、毎朝満員電車でくたくただ。隣に誰が住んでいるかも知らない。便利さと引き換えに、心の余裕をなくしているだけだ。暮らすなら田舎の方がいい。" },
];
const PRACTICE_TEXT = { id:"P", theme:"練習",
  body:"休みの日は、家でゴロゴロするのが一番だ。わざわざ出かけても人が多くて疲れるし、お金もかかる。家にいれば好きなときに寝られて、好きなものを食べられる。外に出る理由なんてない。" };

// お題の割り当て（参加者番号 n から決定）
//  テーマ順は A→B→C を n ごとにずらし、文の種類（1/2）は3人ごとに入れ替える
const THEMES = ["A","B","C"];
function themeRotation(n){ const k = (n-1) % 3; return [...THEMES.slice(k), ...THEMES.slice(0,k)]; }
function variantFor(n){ return Math.floor((n-1)/3) % 2 + 1; }
function pilotTexts(n){ const m = n + Math.floor((n-1)/6);   // 7人目以降は秒数順との組み合わせをずらす
  const v = variantFor(m); return themeRotation(m).map(t => t+v); }                                        // 3回：全部ちがうテーマ
function kenteiTexts(n){ const v = variantFor(n), th = themeRotation(n);                                  // 4回：④は①と同テーマの別の文
  return [th[0]+v, th[1]+v, th[2]+v, th[0]+(3-v)]; }
const textById = id => id === "P" ? PRACTICE_TEXT : TEXTS.find(t => t.id === id);

const Engine = (() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const PAUSE_MIN_MS = 250, SPEECH_ON_FRAMES = 2, TICK_MS = 30;
  const READ_SEC = 5;                // 意見の文章を見られる秒数（そのまま開始）
  const SHOW_PROMPT_IN_ROUND = true;  // 話している間も文章を表示する
  // 「えー」「あのー」など（フィラー）：文字数に数えない
  const FILLER_RE = /(えーっと|えーと|えっと|えー+|エー+|あのー+|アノー+|あー+|アー+|うーん|うー+|ん[ーん]+|まー+|そのー+)/g;
  const st = { audio:null, noiseDb:-60, beatNoiseDb:null, sens:0, beat:null, beatUrl:null, vadMode:"vad" };
  // スマホ判定（iPadOSはMacと名乗るのでタッチ数でも判定）
  const MOBILE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  // iOS等で止まったAudioContextをタップのたびに再開
  document.addEventListener("click", () => { if (st.audio && st.audio.ctx.state === "suspended") st.audio.ctx.resume(); }, true);
  const q = (root, sel) => root.querySelector(sel);
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  /* ---------- マイク ---------- */
  async function initMic(){
    if (st.audio) return true;
    try{
      const stream = await navigator.mediaDevices.getUserMedia({ audio:{ echoCancellation:true, noiseSuppression:true, autoGainControl:true } });
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const analyser = ctx.createAnalyser(); analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
      st.audio = { ctx, analyser, stream, buf:new Float32Array(analyser.fftSize) };
      return true;
    }catch(e){ return false; }
  }
  function levelDb(){
    st.audio.analyser.getFloatTimeDomainData(st.audio.buf);
    let s = 0; for (const v of st.audio.buf) s += v*v;
    return 20*Math.log10(Math.sqrt(s/st.audio.buf.length) + 1e-9);
  }
  function threshold(withBeat){
    const base = (withBeat && st.beatNoiseDb != null) ? Math.max(st.noiseDb, st.beatNoiseDb) : st.noiseDb;
    return Math.max(base + 12, -55) - st.sens;
  }
  async function measure(ms, pct=0.5){
    const xs = []; const t0 = performance.now();
    while (performance.now() - t0 < ms){ xs.push(levelDb()); await sleep(50); }
    xs.sort((a,b)=>a-b); return xs[Math.floor(xs.length*pct)];
  }
  const pct = v => Math.min(100, Math.max(0, (v+80)/80*100));

  /* ---------- マイク確認画面 ----------
     スマホでは音声認識とマイク音量の同時取得ができない機種があるため、
     確認中に両方を動かし、音量で声を検出できなければ「音声認識で沈黙判定」に切り替える */
  // opts.requireAsr: 音声認識が実際に言葉を返すまで「次へ」を押せない（本実験モード用。ほかの画面は今まで通り）
  async function micCheck(el, opts = {}){
    el.innerHTML = `<div class="card"><div class="step">準備</div><h1>マイクの確認</h1>
      <p>「マイクをオンにする」を押して、マイクの使用を<b>許可</b>してください。</p>
      <div class="row" id="mc-startrow"><button id="mc-start">マイクをオンにする</button></div>
      <p id="mc-status"></p>
      <div id="mc-ui" class="hidden">
        <p class="note">① まず<b>2秒ほど黙って</b>いてください（周りの音を測っています）。<br>② そのあと「こんにちは、よろしくお願いします」など<b>文章を声に出し</b>、<span class="voicedot on"></span>緑の丸が点くことを確認してください。</p>
        <div class="meter"><div class="fill" id="mc-fill"></div><div class="thr" id="mc-thr"></div></div>
        <p><span class="voicedot" id="mc-dot"></span><span id="mc-lab">無音</span></p>
        <p class="note">聞き取った言葉：<span id="mc-asr">—</span></p>
        <label class="f">感度（話しても緑にならないときは右へ、黙っていても緑になるときは左へ）</label>
        <input type="range" id="mc-sens" min="-10" max="10" step="1" value="${st.sens}" style="width:100%">
        <div class="row"><button id="mc-next" disabled>確認できた（次へ）</button></div>
      </div><p class="err" id="mc-err"></p></div>`;
    window.scrollTo(0,0);
    let rec = null, asrHits = 0, asrOn = true;
    await new Promise(r => q(el,"#mc-start").onclick = () => {
      // 音声認識はタップの直後に開始する（iPhone対策）
      try{
        rec = new SR(); rec.lang = "ja-JP"; rec.continuous = !MOBILE; rec.interimResults = true;
        rec.onresult = ev => { asrHits++; let t = ""; for (let i = 0; i < ev.results.length; i++) t += ev.results[i][0].transcript; q(el,"#mc-asr").textContent = t; };
        rec.onend = () => { if (asrOn){ try{ rec.start(); }catch(e){} } };
        rec.onerror = () => {};
        rec.start();
      }catch(e){}
      r();
    });
    q(el,"#mc-startrow").classList.add("hidden");
    q(el,"#mc-status").textContent = "マイクを準備しています…";
    if (!await initMic()){
      asrOn = false; try{ rec && rec.stop(); }catch(e){}
      q(el,"#mc-status").textContent = "";
      q(el,"#mc-err").textContent = "マイクが使えませんでした。ブラウザの設定でこのサイトのマイクを「許可」にして、ページを再読み込みしてください。";
      return new Promise(()=>{});
    }
    q(el,"#mc-ui").classList.remove("hidden");
    q(el,"#mc-status").textContent = "周りの音を測定中…（黙っていてください）";
    q(el,"#mc-sens").oninput = e => st.sens = Number(e.target.value);
    let calibrated = false, heard = 0;
    const loop = setInterval(()=>{
      const db = levelDb();
      q(el,"#mc-fill").style.width = pct(db)+"%";
      q(el,"#mc-thr").style.left = pct(threshold(false))+"%";
      const on = calibrated && db > threshold(false);
      q(el,"#mc-dot").classList.toggle("on", on);
      q(el,"#mc-lab").textContent = on ? "声を検出中" : "無音";
      if (on) heard++;
      // 音量で声が取れた／または音声認識だけが動いている場合に次へ進める
      if (opts.requireAsr){
        if (calibrated && asrHits >= 3) q(el,"#mc-next").disabled = false;
        else if (calibrated && heard > 40 && !asrHits) q(el,"#mc-err").textContent = "声は届いていますが、言葉が聞き取れていません。iPhoneは「Safari」、パソコン・Androidは「Google Chrome」で開き直してください。";
        if (asrHits) q(el,"#mc-err").textContent = "";
      }
      else if (calibrated && (heard > 8 || asrHits >= 3)) q(el,"#mc-next").disabled = false;
    }, 50);
    st.noiseDb = await measure(2000);
    calibrated = true;
    q(el,"#mc-status").textContent = "測定完了。文章を声に出して、緑の丸が点くか確認してください。";
    await new Promise(r => q(el,"#mc-next").onclick = r);
    clearInterval(loop);
    asrOn = false; try{ rec && rec.stop(); }catch(e){}
    st.vadMode = heard > 8 ? "vad" : "asr"; st.asrHits = asrHits;
  }

  /* ---------- ビート ---------- */
  // opts.gain：ビートを Web Audio の音量（GainNode）で鳴らす（本実験モード用）。iPhone では audio.volume が効かないため。
  //   指定がなければ今まで通り audio.volume = 0.8
  function setBeat(url, opts){
    st.beatUrl = url; st.beat = new Audio(url); st.beat.loop = true; st.beat.preload = "auto"; st.beat.volume = 0.8;
    st.beatGainVal = opts && typeof opts.gain === "number" ? opts.gain : null; st.beatNode = null;
  }
  function beatGraph(){   // 最初の再生（タップの直後）で一度だけ作る
    if (st.beatGainVal === null || st.beatNode) return;
    try{
      const AC = window.AudioContext || window.webkitAudioContext;
      st.bctx = st.bctx || new AC();
      const src = st.bctx.createMediaElementSource(st.beat), g = st.bctx.createGain();
      g.gain.value = st.beatGainVal; st.beat.volume = 1;
      src.connect(g).connect(st.bctx.destination); st.beatNode = g;
    }catch(e){ st.beatGainVal = null; }
  }
  function startBeat(){
    if (!st.beat || !st.beat.paused) return;
    beatGraph(); if (st.bctx && st.bctx.state === "suspended") st.bctx.resume().catch(()=>{});
    st.beat.currentTime = 0; st.beat.play().catch(()=>{});
  }
  function stopBeat(){ if (st.beat) st.beat.pause(); }

  /* ---------- イヤホン確認画面 ---------- */
  async function earphoneCheck(el){
    let tries = 0;
    while (true){
      el.innerHTML = `<div class="card"><div class="step">準備</div><h1>イヤホンの確認</h1>
        <p>このあとのテストでは<b>ビート（曲）</b>が流れます。必ず<b>イヤホンかヘッドホン</b>を着けてください。<br>スピーカーで流すと、マイクが曲の音を拾って正しく測れません。</p>
        <ol class="steps"><li>イヤホンを着けてください。</li>
        <li>「再生する」を押すとビートが5秒流れます。その間は<b>黙って</b>いてください。</li>
        <li>聞きやすい音量になるよう、端末の音量を調整してください。</li></ol>
        <div class="row"><button id="ec-play">再生する</button></div>
        <p id="ec-msg"></p></div>`;
      window.scrollTo(0,0);
      await new Promise(r => q(el,"#ec-play").onclick = () => { startBeat(); r(); });
      q(el,"#ec-play").disabled = true;
      q(el,"#ec-msg").innerHTML = `<span class="note">ビート再生中…黙っていてください</span>`;
      await sleep(800);
      const bn = await measure(4000, 0.5);
      stopBeat();
      tries++;
      // 無音に近い環境で微小な差を誤検出しないよう -70dB を下限に比較
      const leak = Math.max(bn,-70) > Math.max(st.noiseDb,-70) + 6;
      if (!leak){
        st.beatNoiseDb = bn;
        q(el,"#ec-msg").innerHTML = `<p class="okmsg">確認できました。</p><div class="row"><button id="ec-next">次へ</button></div>`;
        await new Promise(r => q(el,"#ec-next").onclick = r);
        return { earphone_ok:true, earphone_tries:tries };
      }
      q(el,"#ec-msg").innerHTML = `<p class="err">マイクがビートの音を拾っているようです。</p>
        <p class="note">イヤホンが正しく着いているか、音がスピーカーから出ていないか確認して、もう一度試してください。</p>
        <div class="row"><button id="ec-retry">もう一度試す</button>${tries >= 2 ? `<button class="ghost" id="ec-force">このまま進む</button>` : ""}</div>`;
      const choice = await new Promise(r => {
        q(el,"#ec-retry").onclick = () => r("retry");
        const f = q(el,"#ec-force"); if (f) f.onclick = () => r("force");
      });
      if (choice === "force"){ st.beatNoiseDb = bn; return { earphone_ok:false, earphone_tries:tries }; }
    }
  }

  /* ---------- 音声認識 ---------- */
  function cleanText(s){ return s.replace(/[\s、。，．,.！？!?「」『』（）()・…〜~]/g, ""); }
  function contentText(s){ return cleanText(s).replace(FILLER_RE, "").replace(/ー/g, ""); }
  function fillerCount(s){ return (cleanText(s).match(FILLER_RE) || []).length; }

  /* ---------- 1ラウンド実行 ----------
     o = { prompt, limitSec, capSec, beat, overlay:'none'|'rec'|'face', videoStream, opponentUrl,
           promptHtml（任意：お題を装飾付きで表示）, onTick（任意：毎フレーム {sil, limit, elapsed, speaking, started, root}） } */
  function runRound(el, o){
    const R = { finals:[], interim:"", t0:0, asrPing:0 };
    const camHtml = o.overlay === "rec" ? `
      <div class="cam"><video id="g-video" autoplay muted playsinline></video>
        <div class="badge rec"><span class="dot"></span>REC <span id="g-rectime">00:00</span></div></div>`
      : o.overlay === "face" ? `
      <div class="duo">
        <div class="mini" id="g-oppbox" style="visibility:hidden"><video id="g-opp" src="${o.opponentUrl}" muted loop playsinline preload="auto"></video><div class="tag">傍観者</div></div>
        <div class="mini"><video id="g-video" autoplay muted playsinline class="self"></video><div class="tag">あなた</div>
          <div class="badge rec"><span class="dot"></span>REC <span id="g-rectime">00:00</span></div></div>
      </div>` : "";
    el.innerHTML = `${camHtml}
      <div id="g-count" class="card"><h2 style="text-align:center">この意見に反論してください</h2>
        <div class="prompt">${o.promptHtml || o.prompt}</div>
        <div class="count" id="g-num">${READ_SEC}</div>
        <p class="note" style="text-align:center">${o.beat ? "ビートが流れています。" : ""}「GO!」が出たら話し始めてください。文章は話している間も表示されます。</p></div>
      <div id="g-main" class="hidden">
        ${SHOW_PROMPT_IN_ROUND ? `<div class="prompt small">${o.promptHtml || o.prompt}</div>` : ""}
        <div class="hud"${o.hideLive ? ` style="grid-template-columns:1fr"` : ""}>
          <div class="stat${o.hideLive ? " hidden" : ""}"><div class="k">話した文字数</div><div class="v"><span id="g-chars">0</span><small> 字</small></div></div>
          <div class="stat"><div class="k">経過時間</div><div class="v"><span id="g-time">0.0</span><small> / ${o.capSec} 秒</small></div></div>
        </div>
        <div class="lifebar"><div class="fill" id="g-life"></div></div>
        <div class="lifelabel"><span><span class="voicedot" id="g-dot"></span><span id="g-state">話してください</span></span><span>沈黙 <span id="g-sil">0.0</span> / ${o.limitSec} 秒</span></div>
        <div class="capbar"><div class="fill" id="g-cap"></div></div>
        <div class="transcript${o.hideLive ? " hidden" : ""}" id="g-trans"></div>
      </div>`;
    window.scrollTo(0,0);
    if (o.overlay !== "none" && o.videoStream){ const v = q(el,"#g-video"); v.srcObject = o.videoStream; v.play().catch(()=>{}); }

    const render = () => {
      const tr = q(el,"#g-trans"); if (!tr) return;
      tr.innerHTML = ""; const f = document.createElement("span"); f.textContent = R.finals.map(x=>x.text).join(" ");
      const i = document.createElement("span"); i.className = "interim"; i.textContent = R.interim ? " "+R.interim : "";
      tr.append(f,i); tr.scrollTop = tr.scrollHeight;
      q(el,"#g-chars").textContent = count();
    };
    const allText = () => R.finals.map(f=>f.text).join("") + R.interim;
    const count = () => [...contentText(allText())].length;

    // 音声認識
    let recActive = true, onStopped = null;
    const rec = new SR();
    rec.lang = "ja-JP"; rec.continuous = !MOBILE; rec.interimResults = true;
    rec.onresult = ev => {
      let im = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++){
        const r = ev.results[i];
        if (r.isFinal) R.finals.push({ t:Math.round(performance.now()-R.t0), text:r[0].transcript });
        else im += r[0].transcript;
      }
      R.interim = im; R.asrPing = performance.now();
      render();
    };
    rec.onend = () => { if (recActive){ try{ rec.start(); }catch(e){} } else if (onStopped) onStopped(); };
    rec.onerror = () => {};
    try{ rec.start(); }catch(e){}
    if (o.beat) startBeat();   // クリック直後に呼ぶ（自動再生制限対策）

    const stopRec = () => new Promise(res => {
      recActive = false;
      let done = false;
      const fin = () => { if (done) return; done = true; if (R.interim){ R.finals.push({ t:-1, text:R.interim }); R.interim = ""; } res(); };
      onStopped = fin; try{ rec.stop(); }catch(e){ fin(); } setTimeout(fin, 2500);
    });

    return new Promise(async resolve => {
      if (o.beat && st.beat && o.introSec){
        // 曲あり：曲の再生位置に合わせ、イントロ（スクラッチ）が終わった瞬間に開始する
        const t0 = performance.now(); let shown = null;
        while (true){
          const pos = st.beat.paused ? 0 : st.beat.currentTime;
          const left = Math.ceil(o.introSec - pos);
          if (left !== shown){ shown = left; q(el,"#g-num").textContent = Math.max(left,1); if (left <= 3 && left >= 1) sfx("count"); }
          if (!st.beat.paused && pos >= o.introSec) break;
          if (performance.now() - t0 > (o.introSec + 6) * 1000) break;   // 曲が再生されない場合の保険
          await sleep(30);
        }
      } else {
        for (let n = READ_SEC; n > 0; n--){ q(el,"#g-num").textContent = n; if (n <= 3 && !o.quietCount) sfx("count"); await sleep(1000); }
      }
      q(el,"#g-num").textContent = "GO!"; q(el,"#g-num").classList.add("go"); if (!o.quietCount) sfx("go"); await sleep(250);
      R.finals = []; R.interim = "";
      q(el,"#g-count").classList.add("hidden"); q(el,"#g-main").classList.remove("hidden");
      const opp = q(el,"#g-opp"), oppBox = q(el,"#g-oppbox");   // 相手は話している間だけ映し、終わったら消す
      if (opp){ opp.currentTime = 0; opp.play().catch(()=>{}); oppBox.style.visibility = "visible"; }
      const start = performance.now(); R.t0 = start;
      const g = { lastVoice:start, run:0, speaking:false, first:null, pauses:[], voiced:0 };
      const limitMs = o.limitSec*1000, capMs = o.capSec*1000, withBeat = !!o.beat;
      const timer = setInterval(async () => {
        const t = performance.now();
        if (levelDb() > threshold(withBeat)){
          if (++g.run >= SPEECH_ON_FRAMES){
            const gap = t - g.lastVoice;
            if (g.first === null) g.first = Math.round(t - start);
            else if (gap >= PAUSE_MIN_MS) g.pauses.push({ at:Math.round(g.lastVoice-start), ms:Math.round(gap) });
            g.voiced += Math.min(gap, TICK_MS); g.lastVoice = t; g.speaking = true;
          }
        } else { g.run = 0; g.speaking = false; }
        // 音量で声が取れない端末：音声認識の更新を「話している」とみなす
        if (st.vadMode === "asr" && R.asrPing > g.lastVoice){
          const gap = R.asrPing - g.lastVoice;
          if (g.first === null) g.first = Math.round(R.asrPing - start);
          else if (gap >= PAUSE_MIN_MS) g.pauses.push({ at:Math.round(g.lastVoice-start), ms:Math.round(gap) });
          g.lastVoice = R.asrPing; g.speaking = (t - R.asrPing) < 400;
        }
        const sil = t - g.lastVoice, el2 = t - start;
        // 最初の一言までは猶予（startGraceSec）を使い、話し始めてからは沈黙ルール（limitSec）
        const curLimit = (g.first === null && o.startGraceSec) ? Math.max(o.startGraceSec*1000, limitMs) : limitMs;
        const remain = Math.max(0, 1 - sil/curLimit);
        const bar = q(el,"#g-life");
        bar.style.width = (remain*100)+"%";
        bar.style.background = remain > .5 ? "var(--ok)" : remain > .25 ? "var(--warn)" : "var(--bad)";
        q(el,"#g-sil").textContent = (sil/1000).toFixed(1);
        q(el,"#g-time").textContent = (Math.min(el2,capMs)/1000).toFixed(1);
        q(el,"#g-cap").style.width = Math.min(100, el2/capMs*100)+"%";
        q(el,"#g-dot").classList.toggle("on", g.speaking);
        q(el,"#g-state").textContent = g.speaking ? "話しています" : "話し続けて！";
        // トレーニング用フック：沈黙の秒数などを毎フレーム渡す（未指定なら何もしない）
        // onTick が "out" を返したら、その場でゲームオーバーにする（ビートゲーム用。返さなければ従来どおり）
        let ext = null;
        if (o.onTick){ try{ ext = o.onTick({ sil, limit:curLimit, elapsed:el2, speaking:g.speaking, started:g.first !== null, root:el }); }catch(e){} }
        const rt = q(el,"#g-rectime"); if (rt){ const s = Math.floor(el2/1000); rt.textContent = String(Math.floor(s/60)).padStart(2,"0")+":"+String(s%60).padStart(2,"0"); }

        let outcome = null, endAt = null;
        let reason = "";
        if (ext === "out"){ outcome = "gameover"; reason = "beat_miss"; endAt = t; }
        else if (sil >= curLimit){ outcome = "gameover"; reason = g.first === null ? "no_start" : "silence"; endAt = g.lastVoice + curLimit; }
        else if (el2 >= capMs){ outcome = "clear"; endAt = start + capMs; }
        if (!outcome) return;
        clearInterval(timer);
        if (o.beat) stopBeat();
        if (opp){ opp.pause(); oppBox.style.visibility = "hidden"; }
        sfx(outcome === "clear" ? "clear" : "over");
        q(el,"#g-main").insertAdjacentHTML("afterbegin",
          `<div class="card" style="text-align:center;margin-bottom:12px"><b style="font-size:1.6rem;color:${outcome==="clear"?"var(--ok)":"var(--bad)"}">${outcome==="clear"?(o.finishText||"CLEAR!"):"GAME OVER"}</b><br><span class="note">文字数を集計しています…</span></div>`);
        await stopRec();
        const p = g.pauses.map(x=>x.ms), talk = g.first === null ? 0 : Math.round(g.lastVoice - start);
        const chars = count();
        resolve({
          outcome,
          gameover_reason: reason,
          filler_count: fillerCount(R.finals.map(f=>f.text).join("")),
          cleared: outcome === "clear" ? 1 : 0,
          total_ms: Math.round(endAt - start),
          talk_span_ms: talk,
          first_voice_latency_ms: g.first,
          voiced_ms: Math.round(g.voiced),
          char_count: chars,
          chars_per_min: talk > 0 ? +(chars/(talk/60000)).toFixed(1) : 0,
          pause_count_250ms: p.length,
          pause_count_1s: p.filter(v=>v>=1000).length,
          pause_count_2s: p.filter(v=>v>=2000).length,
          pause_max_ms: p.length ? Math.max(...p) : 0,
          pause_mean_ms: p.length ? Math.round(p.reduce((a,b)=>a+b,0)/p.length) : 0,
          transcript: R.finals.map(f=>f.text).join(" "),
          pauses_json: JSON.stringify(g.pauses),
          finals_json: JSON.stringify(R.finals),
        });
      }, TICK_MS);
    });
  }

  /* ---------- 効果音（音源ファイル不要・その場で合成） ---------- */
  let sctx = null;
  function sfx(type){
    try{
      if (!sctx) sctx = new (window.AudioContext || window.webkitAudioContext)();
      if (sctx.state === "suspended") sctx.resume();
      const now = sctx.currentTime;
      const tone = (freq, t0, dur, vol=0.18, wave="sine") => {
        const o = sctx.createOscillator(), g = sctx.createGain();
        o.type = wave; o.frequency.value = freq;
        g.gain.setValueAtTime(0, now+t0); g.gain.linearRampToValueAtTime(vol, now+t0+0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, now+t0+dur);
        o.connect(g).connect(sctx.destination); o.start(now+t0); o.stop(now+t0+dur+0.02);
      };
      if (type === "tap")   tone(880, 0, 0.06, 0.08, "triangle");
      if (type === "count") tone(660, 0, 0.12, 0.2);
      if (type === "go")    tone(1320, 0, 0.18, 0.22);
      if (type === "clear") [523,659,784,1047].forEach((f,i) => tone(f, i*0.11, 0.25, 0.18, "triangle"));
      if (type === "over")  [392,330,262].forEach((f,i) => tone(f, i*0.16, 0.3, 0.18, "sawtooth"));
    }catch(e){}
  }
  // ボタンを押したときの音（測定中はボタンがないので鳴らない）
  document.addEventListener("click", e => { if (e.target.closest("button")) sfx("tap"); }, true);

  /* ---------- UI部品 ---------- */
  function likertHtml(name, left, right){
    return `<div class="likert">${[1,2,3,4,5].map(v=>`<label><input type="radio" name="${name}" value="${v}">${v}</label>`).join("")}</div>
      <div class="likert-ends"><span>1：${left}</span><span>5：${right}</span></div>`;
  }
  function choicesHtml(name, opts){
    return `<div class="choices">${opts.map(o=>`<label><input type="radio" name="${name}" value="${o}">${o}</label>`).join("")}</div>`;
  }
  const radioVal = (el, name) => { const r = el.querySelector(`input[name="${name}"]:checked`); return r ? r.value : null; };

  /* ---------- 送信・保存 ---------- */
  async function send(row){
    if (!ENDPOINT) return false;
    try{ await fetch(ENDPOINT, { method:"POST", mode:"no-cors", headers:{ "Content-Type":"text/plain;charset=utf-8" }, body:JSON.stringify(row) }); return true; }
    catch(e){ return false; }
  }
  function downloadCSV(name, rows){
    const keys = [...new Set(rows.flatMap(r=>Object.keys(r)))];
    const esc = v => `"${String(v ?? "").replace(/"/g,'""')}"`;
    const csv = "﻿" + keys.map(esc).join(",") + "\n" + rows.map(r=>keys.map(k=>esc(r[k])).join(",")).join("\n") + "\n";
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv],{type:"text/csv"})); a.download = name; a.click();
  }
  function envInfo(){ return { device_type: MOBILE ? "mobile" : "pc", vad_mode: st.vadMode, user_agent:navigator.userAgent, noise_floor_db:+st.noiseDb.toFixed(1), beat_noise_db: st.beatNoiseDb==null ? "" : +st.beatNoiseDb.toFixed(1), sensitivity:st.sens }; }

  return { READ_SEC, SR, MOBILE, sfx, micCheck, earphoneCheck, setBeat, startBeat, runRound, likertHtml, choicesHtml, radioVal, send, downloadCSV, envInfo, sleep };
})();

/* ---------- 共通：事前アンケート ---------- */
async function preQuestionnaire(el){
  el.innerHTML = `<div class="card"><div class="step">事前アンケート</div><h1>あなたについて教えてください</h1>
    <label class="f">1. フリースタイルラップの経験はどのくらいですか？</label>
    ${Engine.choicesHtml("q_rap", ["まったくない","遊びで少しやったことがある","1年未満","1〜3年","3年以上"])}
    <label class="f">2. サイファーに行ったことはありますか？</label>
    ${Engine.choicesHtml("q_cypher", ["行ったことがない","見に行ったことはある（ラップはしていない）","参加してラップしたことがある","定期的に参加している"])}
    <label class="f">3. 人前で話すのは得意ですか？</label>
    ${Engine.likertHtml("q_speak","とても苦手","とても得意")}
    <p class="err" id="pq-err"></p>
    <div class="row"><button id="pq-next">次へ</button></div></div>`;
  window.scrollTo(0,0);
  while (true){
    await new Promise(r => el.querySelector("#pq-next").onclick = r);
    const a = { pre_rap_experience:Engine.radioVal(el,"q_rap"), pre_cypher_experience:Engine.radioVal(el,"q_cypher"), pre_public_speaking:Engine.radioVal(el,"q_speak") };
    if (Object.values(a).every(v=>v)) return a;
    el.querySelector("#pq-err").textContent = "すべての質問に答えてください。";
  }
}

/* ---------- 共通：各テスト後の緊張度 ---------- */
async function tensionQuestion(el, label, result, headHtml){
  el.innerHTML = `${headHtml ? `<div class="card" style="text-align:center">${headHtml}</div>` : `<div class="card" style="text-align:center">
      <b style="font-size:1.6rem;color:${result.cleared?"var(--ok)":"var(--bad)"}">${result.cleared?"CLEAR!":"GAME OVER"}</b>
      <p style="margin:6px 0 0">続いた時間 <b>${(result.total_ms/1000).toFixed(1)}秒</b> ／ 話した文字数 <b>${result.char_count}字</b></p></div>`}
    <div class="card"><h2>${label}のとき、どのくらい緊張しましたか？</h2>
    ${Engine.likertHtml("q_tension","まったく緊張しなかった","とても緊張した")}
    <p class="err" id="tq-err"></p><div class="row"><button id="tq-next">次へ</button></div></div>`;
  window.scrollTo(0,0);
  while (true){
    await new Promise(r => el.querySelector("#tq-next").onclick = r);
    const v = Engine.radioVal(el,"q_tension");
    if (v) return { tension:Number(v) };
    el.querySelector("#tq-err").textContent = "1〜5のどれかを選んでください。";
  }
}

/* ---------- 共通：お題を読む画面 ---------- */
// スタートを押した瞬間にラウンドを開始する（スマホの再生・音声認識の制限対策）
function readScreen(el, { stepLabel, title, notes }, roundOpts){
  el.innerHTML = `<div class="card"><div class="step">${stepLabel}</div><h1>${title}</h1>
    <p>${notes}</p>
    <p class="note">「スタート」を押すと、反論する意見が表示され、<b>5秒後</b>にスタートします。文章は話している間も表示されたままです。</p>
    <div class="row"><button id="rs-start">スタート</button></div></div>`;
  window.scrollTo(0,0);
  return new Promise(resolve => el.querySelector("#rs-start").onclick = () => {
    const startedAt = new Date().toISOString();
    Engine.runRound(el, roundOpts).then(res => resolve({ ...res, started_at:startedAt }));
  });
}

// 参加者の通し番号をスプレッドシートから受け取る（取れなければランダム）
async function nextNumber(app){
  try{
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(`${ENDPOINT}?action=next&app=${app}`, { signal:ctl.signal });
    clearTimeout(tm);
    const j = await r.json(); if (j && j.n) return { n:Number(j.n), auto:true };
  }catch(e){}
  return { n: 1000 + Math.floor(Math.random()*9000), auto:false };
}
const NAME_FIELD_HTML = `<label class="f">お名前（ニックネームでも構いません）</label>
      <input type="text" id="in-name" placeholder="例：しきだ" autocomplete="off">`;

function newSessionId(){ return Date.now().toString(36) + Math.random().toString(36).slice(2,7); }
