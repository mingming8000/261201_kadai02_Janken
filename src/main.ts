// =====================================================
// 磯野家じゃんけん v4（TypeScript 版）
//  - v3.6（jQuery 版）を TypeScript ＋ 素の DOM 操作に書き直した
//  - 型は src/globals.d.ts にまとめている
//  - npm run build で js/main.js に変換される（ブラウザが読むのは js/ の方）
// =====================================================

// ---------- DOM を取る小さな関数（jQuery の $ の代わり） ----------
// <T extends Element = HTMLElement> … 取りたい要素の型を指定できる（省略時は HTMLElement）
function $<T extends Element = HTMLElement>(selector: string): T {
    const el = document.querySelector<T>(selector);
    if (!el) throw new Error(`${selector} が見つかりません`);
    return el;
}
function $$<T extends Element = HTMLElement>(selector: string): T[] {
    return Array.from(document.querySelectorAll<T>(selector));
}
function setText(selector: string, text: string | number): void {
    $(selector).textContent = String(text);
}
function setHidden(selector: string, hidden: boolean): void {
    $$(selector).forEach((el) => (el.hidden = hidden));
}

const HANDS = ["グー", "チョキ", "パー"] as const;   // as const で中身を変えられない配列に
const WIN_COUNT = 3;          // 何勝で試合終了か
const MAX_WAIT_MS = 8000;     // 動画が終わらないときの保険（ミリ秒）

let win = 0;
let lose = 0;
let draw = 0;
let isPlaying = false;        // 動画再生中は次の手を選べないようにする
let soundOn = true;           // 音のON/OFF

// 指定ミリ秒まつ（await sleep(500) のように使う）
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// 0〜2 の数字を Hand 型にする（計算結果の number を Hand として扱うため）
const toHand = (n: number): Hand => (((n % 3) + 3) % 3) as Hand;

// localStorage は使えない環境（プライベートモード等）があるので try/catch で包む
function storageGet(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
}
function storageSet(key: string, value: string): void {
    try { localStorage.setItem(key, value); } catch { /* 保存できなくてもゲームは続ける */ }
}

// =====================================================
// 効果音（音声ファイルを使わず Web Audio API で「ピコッ」を作る）
// https://developer.mozilla.org/ja/docs/Web/API/Web_Audio_API
// =====================================================
let audioCtx: AudioContext | null = null;

/** [周波数Hz, 開始秒, 長さ秒] */
type Note = [number, number, number];

function playTones(notes: Note[], type: OscillatorType = "square"): void {
    if (!soundOn) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();   // 最初のクリック後に作る（ブラウザの自動再生ルール）
    const ctx = audioCtx;
    const now = ctx.currentTime;
    notes.forEach(([freq, start, dur]) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.12, now + start);
        gain.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + start);
        osc.stop(now + start + dur);
    });
}

// ド=523 ミ=659 ソ=784 高いド=1047
// Record<SoundName, Note[]> … 効果音の名前を1つでも書き忘れるとエラーになる
const SOUNDS: Record<SoundName, Note[]> = {
    click:   [[880, 0, 0.08]],
    call:    [[660, 0, 0.12]],
    pon:     [[990, 0, 0.2]],
    win:     [[523, 0, 0.12], [659, 0.12, 0.12], [784, 0.24, 0.25]],
    lose:    [[392, 0, 0.18], [330, 0.18, 0.18], [262, 0.36, 0.35]],
    draw:    [[523, 0, 0.12], [523, 0.18, 0.12]],
    victory: [[523, 0, 0.15], [659, 0.15, 0.15], [784, 0.3, 0.15], [1047, 0.45, 0.5]],
    defeat:  [[330, 0, 0.3], [311, 0.3, 0.3], [294, 0.6, 0.3], [262, 0.9, 0.7]],
};
function sound(name: SoundName): void {
    playTones(SOUNDS[name], name === "lose" || name === "defeat" ? "triangle" : "square");
}

// 掛け声の声：AivisSpeech（まお・ノーマル）で作った音声ファイル（img/voice/*.mp3）
// ファイルがない言葉は、ブラウザの読み上げ（SpeechSynthesis）で代わりに読む
// https://developer.mozilla.org/ja/docs/Web/API/SpeechSynthesis
const VOICE_FILES: Record<string, string> = {
    "最初はグー": "saisho",
    "じゃんけん": "janken",
    "ぽん": "pon",
    "あっち向いて": "acchi",
    "ホイ": "hoi",
    "カツオの勝ち！": "win",
    "カツオの負け": "lose",
};
// 最初に1回だけ読み込んでおき、すぐ鳴らせるようにする
const voices = new Map<string, HTMLAudioElement>();
for (const [text, file] of Object.entries(VOICE_FILES)) {
    const audio = new Audio(`./img/voice/${file}.mp3`);
    audio.preload = "auto";
    voices.set(text, audio);
}
let currentVoice: HTMLAudioElement | null = null;

function stopVoice(): void {
    if (currentVoice) {
        currentVoice.pause();
        currentVoice.currentTime = 0;
        currentVoice = null;
    }
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}

function speak(text: string): void {
    if (!soundOn) return;
    stopVoice();   // 前の声が残っていたら止める
    const audio = voices.get(text);
    if (audio) {
        currentVoice = audio;
        audio.play().catch(() => { /* 再生できないときは声なしで進める */ });
        return;
    }
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "ja-JP";
    u.rate = 1.4;
    window.speechSynthesis.speak(u);
}

// =====================================================
// カウントダウン「最初はグー、じゃんけん、ぽん！」
// =====================================================
const CALLS = ["最初はグー", "じゃんけん", "ぽん！"];

async function countdown(words: string[] = CALLS): Promise<void> {
    const call = $("#call");
    for (let i = 0; i < words.length; i++) {
        const isLast = i === words.length - 1;
        // クラスを付け直してアニメーションを毎回最初から動かす
        call.classList.remove("is-pop", "is-pon");
        const span = document.createElement("span");
        span.textContent = words[i];
        call.replaceChildren(span);
        void call.offsetWidth;
        call.classList.add("is-pop");
        call.classList.toggle("is-pon", isLast);
        speak(words[i].replace("！", ""));
        sound(isLast ? "pon" : "call");
        await sleep(isLast ? 500 : 750);
    }
    window.setTimeout(() => call.replaceChildren(), 300);   // 「ぽん！」が消えたら片付け
}

// =====================================================
// 紙吹雪（canvas-confetti）https://github.com/catdad/canvas-confetti
// =====================================================
function celebrate(): void {
    if (typeof confetti !== "function") return;   // ライブラリが読めなくてもゲームは動く
    const fire = confetti;
    const end = Date.now() + 2500;
    (function frame() {
        fire({ particleCount: 6, angle: 60, spread: 70, origin: { x: 0 } });
        fire({ particleCount: 6, angle: 120, spread: 70, origin: { x: 1 } });
        if (Date.now() < end) requestAnimationFrame(frame);
    })();
    fire({ particleCount: 150, spread: 100, origin: { y: 0.6 } });
}

// ---------- 勝敗判定 ----------
// 例) 自分=グー(0), 相手=チョキ(1) → (1-0+3)%3 = 1 → 勝ち
function judge(me: Hand, pc: Hand): Result {
    const diff = (pc - me + 3) % 3;
    if (diff === 0) return "draw";
    if (diff === 1) return "win";
    return "lose";
}

// =====================================================
// サザエさんの強さ ＆ カツオのクセの学習
// =====================================================
const LEVELS: Record<Level, { label: string; desc: string }> = {
    easy:   { label: "やさしい", desc: "カツオのクセを読んで、わざと負けてくれることも…" },
    normal: { label: "ふつう",   desc: "サザエさんはランダムに出します" },
    hard:   { label: "つよい",   desc: "カツオのクセを覚えて、次の手を読んできます！" },
};
const LEVEL_KEY = "isono-janken-level";
const HABIT_KEY = "isono-janken-habit";
let level: Level = "normal";
let pcRead = false;           // 今回サザエさんが「読んで」出したか

// 文字列が Level かどうかを調べる（「型ガード」：true なら value は Level 型として扱える）
function isLevel(value: unknown): value is Level {
    return value === "easy" || value === "normal" || value === "hard";
}

const randomHand = (): Hand => toHand(Math.floor(Math.random() * 3));
const beats = (h: Hand): Hand => toHand(h + 2);    // h に勝つ手（グー→パー）
const losesTo = (h: Hand): Hand => toHand(h + 1);  // h に負ける手（グー→チョキ）

function defaultHabit(): Habit {
    return { counts: [0, 0, 0], next: [[0, 0, 0], [0, 0, 0], [0, 0, 0]], last: null };
}
function loadHabit(): Habit {
    try {
        return Object.assign(defaultHabit(), JSON.parse(storageGet(HABIT_KEY) ?? "null"));
    } catch {
        return defaultHabit();
    }
}
function saveHabit(): void {
    storageSet(HABIT_KEY, JSON.stringify(habit));
}
let habit: Habit = loadHabit();

// 配列の中でいちばん多い手（データが少ないときは null、同数ならその中からランダム）
function mostFrequent(arr: Triple, minTotal: number): Hand | null {
    const total = arr[0] + arr[1] + arr[2];
    if (total < minTotal) return null;
    const max = Math.max(...arr);
    const tops = ([0, 1, 2] as Hand[]).filter((h) => arr[h] === max);
    return tops[Math.floor(Math.random() * tops.length)];
}

// カツオの次の手を予想する
//  ① 前の手のあとに何を出しがちか（例：グーのあとはパーが多い）
//  ② それがまだ分からなければ、全体でいちばん多い手
function predictHand(): Hand | null {
    if (habit.last !== null) {
        const p = mostFrequent(habit.next[habit.last], 2);
        if (p !== null) return p;
    }
    return mostFrequent(habit.counts, 3);
}

// サザエさんの手を決める（カツオが今回選んだ手は見ない！過去のクセだけで決める）
function getPcHand(): Hand {
    pcRead = false;
    if (level === "normal") return randomHand();

    const guess = predictHand();
    if (guess === null) return randomHand();   // データが少ないうちはランダム

    if (level === "hard" && Math.random() < 0.75) {
        pcRead = true;
        return beats(guess);                    // 読んだ手に勝つ手
    }
    if (level === "easy" && Math.random() < 0.6) {
        return losesTo(guess);                  // 読んだ手に、わざと負ける手
    }
    return randomHand();                        // たまにランダムを混ぜて読まれにくくする
}

// カツオが出した手を覚える
function learnHand(me: Hand): void {
    habit.counts[me]++;
    if (habit.last !== null) habit.next[habit.last][me]++;
    habit.last = me;
    saveHabit();
    renderHabit();
}

// クセの棒グラフを表示
function renderHabit(): void {
    const total = habit.counts[0] + habit.counts[1] + habit.counts[2];
    const max = Math.max(...habit.counts);
    ([0, 1, 2] as Hand[]).forEach((h) => {
        const pct = total ? Math.round((habit.counts[h] / total) * 100) : 0;
        const fill = $(`.habit__fill[data-hand="${h}"]`);
        fill.style.width = pct + "%";
        fill.classList.toggle("is-top", total > 0 && habit.counts[h] === max);
        setText(`.habit__pct[data-hand="${h}"]`, total ? pct + "%" : "-");
    });
    if (!total) {
        setText("#habit_note", "まだデータがありません");
    } else {
        const top = HANDS[habit.counts.indexOf(max)];
        setText("#habit_note", `これまで ${total} 回。いちばん多いのは「${top}」`);
    }
}

function setLevel(value: string | null): void {
    const lv: Level = isLevel(value) ? value : "normal";
    level = lv;
    $<HTMLInputElement>(`input[name="level"][value="${lv}"]`).checked = true;
    setText("#level_desc", LEVELS[lv].desc);
    storageSet(LEVEL_KEY, lv);
    renderSettingsSummary();
}

// ---------- サザエさんの動画（枠は1つ。選ばれた手の動画だけを見せて再生） ----------
// 3本とも「3秒・2.2秒目で手が出る」ようにそろえてあるので、掛け声と同時に流すと「ぽん！」で手が出る
// 再生が終わったら解決する Promise を返す（await で待てる）
const pcScreen = $("#pc_screen");
const pcVideos = $$<HTMLVideoElement>(".pc-video");

function playPcVideo(pc: Hand): Promise<void> {
    resetPcScreen();
    const video = pcVideos[pc];
    pcVideos.forEach((v, i) => v.classList.toggle("is-active", i === pc));
    pcScreen.classList.add("is-playing");

    return new Promise((resolve) => {
        let finished = false;
        function done(): void {
            if (finished) return;   // ended と保険タイマーの二重実行を防ぐ
            finished = true;
            resolve();
        }
        video.currentTime = 0;      // 2回目以降も最初から再生する
        video.onended = done;
        video.play().catch(done);   // 再生できない環境ではすぐ結果を出す
        window.setTimeout(done, MAX_WAIT_MS);
    });
}

// 出し終わったら、画面の下に「グー！」と手の画像を大きく重ねる
function showPcResult(pc: Hand): void {
    pcScreen.classList.remove("is-playing");
    pcScreen.classList.add("is-done");
    $<HTMLImageElement>("#pc_result_img").src = HAND_IMG[pc];
    setText("#pc_result_name", HANDS[pc] + "！");
    $("#pc_result").hidden = false;
    setText("#played_sazae_name", `サザエさんは「${HANDS[pc]}」`);
}

function resetPcScreen(): void {
    pcScreen.classList.remove("is-playing", "is-done");
    $("#pc_result").hidden = true;
    pcVideos.forEach((v) => {
        v.pause();
        v.currentTime = 0;
        v.classList.remove("is-active");
    });
    setText("#played_sazae_name", "サザエさんの手");
}

// ---------- 画面の表示を更新 ----------
function showResult(me: Hand, pc: Hand, result: Result, wasRead: boolean): void {
    const label: Record<Result, string> = { win: "カツオの勝ち！", lose: "カツオの負け…", draw: "あいこ" };

    // つよいモードで読みが当たったら、サザエさんのひとこと
    const taunt = $("#taunt");
    if (wasRead && result === "lose") {
        taunt.textContent = `サザエ「カツオ、次は${HANDS[me]}だと思ったわよ！」`;
        taunt.hidden = false;
    } else if (wasRead && result === "win") {
        taunt.textContent = "サザエ「あら、読みが外れたわ…」";
        taunt.hidden = false;
    } else {
        taunt.hidden = true;
    }

    showPcResult(pc);
    showMoods(result);
    setText("#judgement", label[result]);
    $("#judgement").dataset.result = result;
    sound(result);
    recordRound(result);
}

function renderScoreText(): void {
    setText("#result", `${win}勝 ${lose}敗 ${draw}引き分け`);
}

// ---------- ダッシュボード：いまの状況と「次にやること」 ----------
const GUIDE_CHOOSE = "下のグー・チョキ・パーを押してね（1・2・3キー、カメラでもOK）";

function setStatus(status: string, guide: string): void {
    setText("#status", status);
    setText("#guide", guide);
}

// ---------- 「出した手」の大きな表示 ----------
const HAND_IMG = ["./img/Gu_300px.png", "./img/Choki_300px.png", "./img/Par_300px.png"] as const;

// カツオが出した手。hand が null なら「？」に戻す。via は「カメラ 92%」など、どうやって出したか
function showPlayed(hand: Hand | null, via = ""): void {
    const box = $("#played_katuo");
    const name = $("#played_katuo_name");
    box.classList.toggle("is-filled", hand !== null);
    if (hand === null) {
        box.replaceChildren(span("played__empty", "？"));
        name.textContent = "カツオの手";
        return;
    }
    const img = document.createElement("img");
    img.src = HAND_IMG[hand];
    img.alt = HANDS[hand];
    box.replaceChildren(img);
    name.replaceChildren(HANDS[hand]);
    if (via) name.append(span("played__via", via));
}

// ---------- 表情（勝ったら笑顔でジャンプ、負けたらくやしがる） ----------
type Mood = "happy" | "sad" | "draw";
const MOOD_TEXT: Record<Who, Record<Mood, string>> = {
    katuo: { happy: "😆 やった！", sad: "😣 くやしい…", draw: "😮 あいこ！" },
    sazae: { happy: "😄 ほらね！", sad: "😤 もう！", draw: "😮 あいこね" },
};

// 表情の画像（img/faces/ に ふつう・勝ち・負け の3枚ずつ）
const FACE_IMG: Record<Who, Record<Mood | "normal", string>> = {
    katuo: { normal: "katuo_normal", happy: "katuo_win", sad: "katuo_lose", draw: "katuo_normal" },
    sazae: { normal: "sazae_normal", happy: "sazae_win", sad: "sazae_lose", draw: "sazae_normal" },
};

function setMood(who: Who, mood: Mood | null): void {
    const avatar = $(`#avatar_${who}`);
    const bubble = $(`#mood_${who}`);
    avatar.classList.remove("is-happy", "is-sad");
    $<HTMLImageElement>(`#face_${who}`).src = `./img/faces/${FACE_IMG[who][mood ?? "normal"]}.jpg`;
    if (!mood) {
        bubble.hidden = true;
        return;
    }
    if (mood !== "draw") avatar.classList.add(mood === "happy" ? "is-happy" : "is-sad");
    bubble.className = `mood mood--${mood}`;
    bubble.textContent = MOOD_TEXT[who][mood];
    bubble.hidden = false;
}

// カツオから見た結果で、2人の表情をまとめて変える
function showMoods(result: Result): void {
    if (result === "draw") {
        setMood("katuo", "draw");
        setMood("sazae", "draw");
    } else {
        setMood("katuo", result === "win" ? "happy" : "sad");
        setMood("sazae", result === "win" ? "sad" : "happy");
    }
}

// ---------- 得点を入れる（"win" = カツオに1点、"lose" = サザエさんに1点） ----------
// Exclude<Result, "draw"> … Result から "draw" を除いた型（"win" | "lose"）
function addPoint(who: Exclude<Result, "draw">): void {
    if (who === "win") win++;
    else lose++;
    renderScoreText();

    // スコアの帯：勝った人のランプを1つ点ける
    const sel = who === "win"
        ? `.score[data-player="katuo"][data-n="${win}"]`
        : `.score[data-player="sazae"][data-n="${lose}"]`;
    $(sel).classList.add("is-on");
}

// =====================================================
// あっち向いてホイ
//   じゃんけんの勝者が指さし、負けた人が顔を向ける。
//   同じ方向なら指さした人に1点。違えば点は入らず、じゃんけんからやり直し
// =====================================================
const HOI_KEY = "isono-janken-hoi";
const DIRS: Dir[] = ["up", "down", "left", "right"];
const DIR_LABEL: Record<Dir, string> = { up: "上", down: "下", left: "左", right: "右" };
let hoiMode = false;
let hoiWaiting: ((dir: Dir) => void) | null = null;   // 方向ボタンを待っているときの resolve 関数

function isDir(value: unknown): value is Dir {
    return typeof value === "string" && (DIRS as string[]).includes(value);
}

// カツオが方向を選ぶのを待つ（ボタン or 矢印キー）
function waitForDirection(title: string): Promise<Dir> {
    setText("#hoi_title", title);
    const hoi = $("#hoi");
    hoi.hidden = false;
    // スマホでは結果パネルが下にあるので見える位置までスクロール
    hoi.scrollIntoView({ block: "center", behavior: "smooth" });
    return new Promise((resolve) => {
        hoiWaiting = resolve;
    });
}

function chooseDirection(dir: Dir): void {
    if (!hoiWaiting) return;
    const resolve = hoiWaiting;
    hoiWaiting = null;
    $("#hoi").hidden = true;
    sound("click");
    resolve(dir);
}

$$<HTMLButtonElement>(".dir-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
        const dir = btn.dataset.dir;
        if (isDir(dir)) chooseDirection(dir);
    });
});

// 顔の向き・指の向きを表示（dir が null なら元に戻す）
//   look … 顔ごとその方向へ大きく向ける / point … 指を出し、顔も少しその方向へ寄せる
function setPose(who: Who, kind: "point" | "look" | null, dir: Dir | null): void {
    const a = $(`#avatar_${who}`);
    a.classList.remove("point", ...DIRS.map((d) => `point-${d}`), ...DIRS.map((d) => `look-${d}`));
    if (!kind || !dir) return;
    if (kind === "point") a.classList.add("point", `point-${dir}`);
    else a.classList.add(`look-${dir}`);
}

// 1回分のホイ。指さした人が当てたら true
async function playHoi(katuoPoints: boolean): Promise<boolean> {
    setStatus("あっち向いて…", katuoPoints
        ? "カツオの勝ち！サザエさんが向きそうな方向を指さそう（下の⬆️⬅️➡️⬇️ か矢印キー）"
        : "サザエさんが指さすよ。指されない方向を選んで顔を向けよう（⬆️⬅️➡️⬇️ か矢印キー）");
    const katuoDir = await waitForDirection(
        katuoPoints ? "👉 どっちを指す？" : "🙂 どっちを向く？"
    );
    const sazaeDir = DIRS[Math.floor(Math.random() * DIRS.length)];

    // じゃんけんの表情をいったん「ふつう」に戻して、顔の向きが分かりやすいようにする
    setMood("katuo", null);
    setMood("sazae", null);
    await countdown(["あっち向いて", "ホイ！"]);
    setStatus("ホイ！", "指と顔の向きが同じなら、指さした人に1点");

    // 指さす人と、顔を向ける人を同時に表示
    if (katuoPoints) {
        setPose("katuo", "point", katuoDir);
        setPose("sazae", "look", sazaeDir);
    } else {
        setPose("sazae", "point", sazaeDir);
        setPose("katuo", "look", katuoDir);
    }

    const hit = katuoDir === sazaeDir;
    let msg: string;
    if (katuoPoints) {
        msg = hit ? `${DIR_LABEL[katuoDir]}で一致！カツオに1点 ☆` : `サザエさんは${DIR_LABEL[sazaeDir]}を向いた…セーフ！もう一度じゃんけん`;
    } else {
        msg = hit ? `${DIR_LABEL[katuoDir]}を向いてしまった！サザエさんに1点 ●` : `サザエさんは${DIR_LABEL[sazaeDir]}を指した…セーフ！もう一度じゃんけん`;
    }
    const hoiResult = $("#hoi_result");
    hoiResult.textContent = msg;
    hoiResult.hidden = false;
    sound(hit ? (katuoPoints ? "win" : "lose") : "draw");

    // 顔が向いたところを少し見せてから、勝ち負けの表情に変える
    await sleep(900);
    if (hit) showMoods(katuoPoints ? "win" : "lose");
    else showMoods("draw");

    await sleep(1300);
    setPose("katuo", null, null);
    setPose("sazae", null, null);
    return hit;
}

const hoiCheckbox = $<HTMLInputElement>("#hoi_mode");

function setHoiMode(on: boolean): void {
    hoiMode = on;
    hoiCheckbox.checked = hoiMode;
    setText("#hoi_desc", hoiMode
        ? "じゃんけんに勝ったら「あっち向いてホイ」。当てたら1ポイント"
        : "じゃんけんに勝てば1ポイント");
    storageSet(HOI_KEY, hoiMode ? "on" : "off");
    renderSettingsSummary();
}

// たたんだ「設定」の横に、いまの設定を小さく表示（例：つよい・ホイON）
function renderSettingsSummary(): void {
    setText("#settings_summary", `${LEVELS[level].label}・ホイ${hoiMode ? "ON" : "OFF"}`);
}

hoiCheckbox.addEventListener("change", () => setHoiMode(hoiCheckbox.checked));

// 勝負中は設定（強さ・ホイ）を変えられないようにする
function lockSettings(locked: boolean): void {
    $<HTMLFieldSetElement>("#level").disabled = locked;
    hoiCheckbox.disabled = locked;
}

// =====================================================
// 通算成績（localStorage に JSON で保存）
// https://developer.mozilla.org/ja/docs/Web/API/Window/localStorage
// =====================================================
const STATS_KEY = "isono-janken-stats";
const HISTORY_MAX = 5;        // 「最近の試合」に残す数

function defaultStats(): Stats {
    return {
        matches: 0, matchWin: 0, matchLose: 0,     // 試合（3勝先取）
        streak: 0, bestStreak: 0,                  // 試合の連勝
        roundWin: 0, roundLose: 0, roundDraw: 0,   // じゃんけん1回ごと
        history: [],                               // 最近の試合
    };
}

// 読み込み（保存がない・壊れている・使えない環境では初期値）
function loadStats(): Stats {
    try {
        return Object.assign(defaultStats(), JSON.parse(storageGet(STATS_KEY) ?? "null"));
    } catch {
        return defaultStats();
    }
}

function saveStats(): void {
    storageSet(STATS_KEY, JSON.stringify(stats));
}

let stats: Stats = loadStats();

// じゃんけん1回ぶんを記録
function recordRound(result: Result): void {
    if (result === "win") stats.roundWin++;
    else if (result === "lose") stats.roundLose++;
    else stats.roundDraw++;
    saveStats();
    renderStats();
}

// 1試合ぶんを記録。表示用のメッセージ（なければ空文字）を返す
function recordMatch(isWin: boolean): string {
    const prevBest = stats.bestStreak;
    stats.matches++;
    if (isWin) {
        stats.matchWin++;
        stats.streak++;
        stats.bestStreak = Math.max(stats.bestStreak, stats.streak);
    } else {
        stats.matchLose++;
        stats.streak = 0;
    }
    stats.history.unshift({
        date: new Date().toISOString(),
        win: isWin,
        score: `${win}勝 ${lose}敗 ${draw}分`,
        level: level,
        hoi: hoiMode,
    });
    stats.history = stats.history.slice(0, HISTORY_MAX);
    saveStats();
    renderStats();

    if (isWin && stats.streak >= 2 && stats.streak > prevBest) return `🎉 自己ベスト更新！ ${stats.streak}連勝`;
    if (isWin && stats.streak >= 2) return `${stats.streak}連勝中！`;
    return "";
}

// 日付を「11/28 10:45」の形に
function formatDate(iso: string): string {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// <span class="...">text</span> を作る
function span(className: string, text: string): HTMLSpanElement {
    const el = document.createElement("span");
    if (className) el.className = className;
    el.textContent = text;
    return el;
}

// 画面に反映
function renderStats(): void {
    const s = stats;
    setText("#st_matches", s.matches);
    setText("#st_match_wl", `${s.matchWin}勝 ${s.matchLose}敗`);
    setText("#st_rate", s.matches ? `${Math.round((s.matchWin / s.matches) * 100)}%` : "-");
    setText("#st_streak", s.streak);
    setText("#st_best", `最高 ${s.bestStreak} 連勝`);
    setText("#st_rounds", s.roundWin + s.roundLose + s.roundDraw);
    setText("#st_round_wld", `${s.roundWin}勝 ${s.roundLose}敗 ${s.roundDraw}分`);

    const list = $("#st_history");
    if (s.history.length === 0) {
        const li = document.createElement("li");
        li.className = "history__empty";
        li.textContent = "まだ試合がありません";
        list.replaceChildren(li);
        return;
    }
    list.replaceChildren(...s.history.map((h) => {
        const li = document.createElement("li");
        li.append(
            span("history__badge" + (h.win ? "" : " history__badge--lose"), h.win ? "勝ち" : "負け"),
            span("", h.score),
            span("history__level", (h.level && isLevel(h.level) ? LEVELS[h.level].label : "") + (h.hoi ? "・ホイ" : "")),
            span("history__date", formatDate(h.date)),
        );
        return li;
    }));
}

// ---------- 試合終了チェック ----------
const modal = $("#modal");
const againBtn = $<HTMLButtonElement>("#owari");

function checkGameOver(): void {
    if (win < WIN_COUNT && lose < WIN_COUNT) {
        setStatus("次の手を選んでね", `カツオ あと${WIN_COUNT - win}勝／サザエさん あと${WIN_COUNT - lose}勝。${GUIDE_CHOOSE}`);
        isPlaying = false;
        return;
    }
    const isWin = win >= WIN_COUNT;
    setStatus("試合終了！", "「もう一度あそぶ」（Enter キー）で新しい試合を始められます");
    const recordMsg = recordMatch(isWin);
    window.setTimeout(() => {
        const record = $("#record");
        record.textContent = recordMsg;
        record.hidden = recordMsg === "";
        setText("#kekka", `${win}勝 ${lose}敗 ${draw}引き分けで カツオの${isWin ? "勝ち！" : "負け…"}`);
        modal.classList.remove("modal--win", "modal--lose");
        modal.classList.add(isWin ? "modal--win" : "modal--lose");
        modal.hidden = false;
        againBtn.focus();
        if (isWin) {
            sound("victory");
            speak("カツオの勝ち！");
            celebrate();
        } else {
            sound("defeat");
            speak("カツオの負け");
        }
    }, 1000);
}

// ---------- 1回分のじゃんけん ----------
const handButtons = $$<HTMLButtonElement>(".hand-btn");

// via … どうやって手を出したか（「ボタン」「キーボード」「カメラ 92%」など。画面に表示する）
async function playJanken(me: Hand, via: string): Promise<void> {
    if (isPlaying) return;      // 連打防止
    isPlaying = true;
    document.body.classList.add("is-playing");
    sound("click");
    lockSettings(true);
    setHidden("#taunt, #hoi_result", true);

    const pc = getPcHand();     // ← 先にサザエさんの手を決めてから
    const wasRead = pcRead;
    learnHand(me);              // ← カツオの手を覚える（ズルしない順番）
    const result = judge(me, pc);

    handButtons.forEach((b, i) => b.classList.toggle("is-selected", i === me));
    showPlayed(me, via);
    setMood("katuo", null);
    setMood("sazae", null);
    setText("#judgement", "VS");
    delete $("#judgement").dataset.result;
    setStatus("じゃん けん ぽん！", "サザエさんが手を出すのを待ってね");

    // 掛け声とサザエさんの動画を同時にスタートし、両方終わるのを待つ
    await Promise.all([countdown(), playPcVideo(pc)]);

    showResult(me, pc, result, wasRead);

    if (result === "draw") {
        draw++;
        renderScoreText();
    } else if (!hoiMode) {
        addPoint(result);                       // ふつうのルール：じゃんけんの勝ちで1点
    } else {
        await sleep(800);                       // 結果を少し見せてからホイへ
        const hit = await playHoi(result === "win");
        if (hit) addPoint(result);              // ホイで当てたときだけ1点
    }

    document.body.classList.remove("is-playing");
    lockSettings(false);
    checkGameOver();
}

// ---------- リセット（location.reload を使わずに最初の状態へ） ----------
function resetGame(): void {
    win = 0;
    lose = 0;
    draw = 0;
    isPlaying = false;
    $$(".score").forEach((pip) => pip.classList.remove("is-on"));
    setText("#judgement", "VS");
    delete $("#judgement").dataset.result;
    renderScoreText();
    setStatus("手を選んでね", GUIDE_CHOOSE);
    showPlayed(null);
    setMood("katuo", null);
    setMood("sazae", null);
    setHidden("#taunt, #hoi, #hoi_result", true);
    lockSettings(false);
    hoiWaiting = null;
    setPose("katuo", null, null);
    setPose("sazae", null, null);
    handButtons.forEach((b) => b.classList.remove("is-selected"));
    resetPcScreen();
    modal.hidden = true;
}

// ---------- イベント登録 ----------
handButtons.forEach((btn) => {
    btn.addEventListener("click", () => playJanken(toHand(Number(btn.dataset.hand)), "ボタンで選択"));
});

// モーダルは最初からHTMLにあるので、ここで登録しても効く
againBtn.addEventListener("click", () => {
    sound("click");
    resetGame();
});

// 音のON/OFF（設定も localStorage に覚えておく）
const SOUND_KEY = "isono-janken-sound";
const soundBtn = $<HTMLButtonElement>("#sound_btn");

function applySound(): void {
    soundBtn.setAttribute("aria-pressed", String(soundOn));
    soundBtn.textContent = soundOn ? "🔊 音あり" : "🔇 音なし";
    if (!soundOn) stopVoice();
}

soundBtn.addEventListener("click", () => {
    soundOn = !soundOn;
    storageSet(SOUND_KEY, soundOn ? "on" : "off");
    applySound();
});

// 成績リセット
$("#stats_reset").addEventListener("click", () => {
    if (!window.confirm("通算成績とカツオのクセの記録をすべて消します。よろしいですか？")) return;
    stats = defaultStats();
    saveStats();
    renderStats();
    habit = defaultHabit();
    saveHabit();
    renderHabit();
});

// サザエさんの強さを切り替え
$$<HTMLInputElement>('input[name="level"]').forEach((radio) => {
    radio.addEventListener("change", () => setLevel(radio.value));
});

// =====================================================
// キーボード操作
// https://developer.mozilla.org/ja/docs/Web/API/Element/keydown_event
//   1 / G = グー、2 / C = チョキ、3 / P = パー
//   Enter = もう一度（モーダル表示中）、M = 音のON/OFF、矢印 = ホイの方向
// =====================================================
const KEY_TO_HAND: Record<string, Hand> = { "1": 0, g: 0, "2": 1, c: 1, "3": 2, p: 2 };
const ARROWS: Record<string, Dir> = { arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right" };

// 押した感じを出すために一瞬へこませる
function flash(btn: HTMLElement): void {
    btn.classList.add("is-pressed");
    window.setTimeout(() => btn.classList.remove("is-pressed"), 150);
}

document.addEventListener("keydown", (e) => {
    // Ctrl+C などのショートカットや、押しっぱなしの連続入力は無視
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const key = e.key.toLowerCase();

    if (key === "m") {
        soundBtn.click();
        return;
    }

    // あっち向いてホイの方向を待っているときは矢印キー
    if (hoiWaiting && key in ARROWS) {
        e.preventDefault();                   // 画面がスクロールしないように
        const btn = $(`.dir-btn[data-dir="${ARROWS[key]}"]`);
        flash(btn);
        btn.click();
        return;
    }

    if (!modal.hidden) {
        if (key === "enter" || key === " ") {
            e.preventDefault();               // ボタンのクリックと二重にならないように
            againBtn.click();
        }
        return;                               // モーダル中は手を出せない
    }

    if (key in KEY_TO_HAND) {
        const hand = KEY_TO_HAND[key];
        if (!isPlaying) flash(handButtons[hand]);
        playJanken(hand, "キーボードで選択");
    }
});

// ---------- カメラ認識（camera.ts）から使う窓口 ----------
window.JankenGame = {
    HANDS: HANDS,
    // 勝負中・ホイの方向待ち・試合終了画面のときは手を出せない
    isBusy: () => isPlaying || hoiWaiting !== null || !modal.hidden,
    // いま何を待っているか（カメラの案内文に使う）
    waitingFor: () => !modal.hidden ? "again" : hoiWaiting !== null ? "direction" : isPlaying ? "playing" : null,
    play: (hand, via) => playJanken(hand, via),
};

// ---------- ページを開いたとき ----------
soundOn = storageGet(SOUND_KEY) !== "off";
applySound();
renderStats();
renderHabit();
setLevel(storageGet(LEVEL_KEY));
setHoiMode(storageGet(HOI_KEY) === "on");
