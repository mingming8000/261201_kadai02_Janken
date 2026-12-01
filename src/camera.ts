// =====================================================
// カメラで手を認識してじゃんけん
//   Google の MediaPipe「Gesture Recognizer」を使う
//   https://ai.google.dev/edge/mediapipe/solutions/vision/gesture_recognizer/web_js?hl=ja
//   ・カメラの映像はブラウザの中だけで処理し、どこにも送信しない
//   ・ライブラリ（約10MB）は「カメラで遊ぶ」を押したときだけ読み込む
// =====================================================

// MediaPipe のうち、このゲームで使う部分だけの型（ライブラリ本体は CDN から読むので自分で書く）
interface GestureCategory { categoryName: string; score: number; }
interface Landmark { x: number; y: number; z: number; }
interface GestureRecognizerResult {
    gestures: GestureCategory[][];
    landmarks: Landmark[][];   // 手の21個の点（0=手首、8=人差し指の先 など）
}
interface GestureRecognizer {
    recognizeForVideo(video: HTMLVideoElement, timestamp: number): GestureRecognizerResult;
}
interface VisionModule {
    FilesetResolver: { forVisionTasks(wasmPath: string): Promise<unknown> };
    GestureRecognizer: {
        createFromOptions(fileset: unknown, options: {
            baseOptions: { modelAssetPath: string; delegate?: "CPU" | "GPU" };
            runningMode: "IMAGE" | "VIDEO";
            numHands?: number;
        }): Promise<GestureRecognizer>;
    };
}

// main.ts と変数名がぶつからないように、全体を { } のブロックで囲む
{
    const MP_VERSION = "0.10.14";
    const MP_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
    const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task";

    // MediaPipe のジェスチャー名 → じゃんけんの手（0=グー, 1=チョキ, 2=パー）
    const GESTURE_TO_HAND: Record<string, Hand> = { Closed_Fist: 0, Victory: 1, Open_Palm: 2 };
    const HAND_IMG = ["./img/Gu_300px.png", "./img/Choki_300px.png", "./img/Par_300px.png"];

    // 誤認識を減らすための設定
    // 自信度がこれ以上のときだけ採用。パーは自信度が低めに出やすいので基準を下げる
    const MIN_SCORE: Record<string, number> = { Closed_Fist: 0.7, Victory: 0.7, Open_Palm: 0.5 };
    const HOLD_MS = 1000;       // 同じ手をこの時間キープしたら「出した」とみなす（途中で別の手に見えたらやり直し）
    const RELEASE_MS = 400;     // 手を出したあと、「さっき出した手」がこの時間見えなければ次を受け付ける
    const COOLDOWN_MS = 800;    // 勝負が終わってから、この時間は反応しない（手を下ろす途中の形を拾わない）

    const get = <T extends HTMLElement>(id: string): T => {
        const el = document.getElementById(id);
        if (!el) throw new Error(`#${id} が見つかりません`);
        return el as T;
    };
    const btn = get<HTMLButtonElement>("camera_btn");
    const box = get<HTMLDivElement>("camera");
    const statusEl = get<HTMLParagraphElement>("camera_status");
    const meter = get<HTMLSpanElement>("camera_meter");
    const video = get<HTMLVideoElement>("camera_video");
    const live = get<HTMLDivElement>("camera_live");
    const liveImg = get<HTMLImageElement>("camera_live_img");
    const liveText = get<HTMLSpanElement>("camera_live_text");

    let recognizer: GestureRecognizer | null = null;
    let stream: MediaStream | null = null;
    let running = false;
    let lastVideoTime = -1;

    let holdHand: Hand | null = null;   // いまキープしている手
    let holdSince = 0;                  // キープし始めた時刻
    // 手を出したあとは、同じ手をそのまま出し続けても次の勝負にしない（連続で勝負が始まらないように）
    // 「さっき出した手」が見えなくなれば OK。手を下ろす・別の手に変える、のどちらでも次に進める
    let needRelease = false;
    let playedHand: Hand | null = null;     // さっき出した手
    let playedSeenAt = 0;                   // さっき出した手が最後に見えた時刻
    let wasBusy = false;
    let readyAt = 0;                    // この時刻までは反応しない

    const setStatus = (text: string): void => { statusEl.textContent = text; };
    const setMeter = (ratio: number): void => { meter.style.width = Math.round(ratio * 100) + "%"; };

    // カメラ映像の上に「いま何の手に見えているか」を表示
    function showLive(hand: Hand | null, text: string, locked = false): void {
        live.hidden = false;
        live.classList.toggle("is-locked", locked);
        liveImg.hidden = hand === null;
        if (hand !== null) liveImg.src = HAND_IMG[hand];
        liveText.textContent = text;
    }

    // ---------- 指が何本のびているかを数える（パーの判定の助けにする） ----------
    // 人差し指〜小指の4本について、「指先」が「第2関節」より手首から遠ければ、のびているとみなす
    const FINGERS: [number, number][] = [[8, 6], [12, 10], [16, 14], [20, 18]];   // [指先, 第2関節]
    function countExtendedFingers(lm: Landmark[] | undefined): number {
        if (!lm || lm.length < 21) return -1;
        const wrist = lm[0];
        const dist = (p: Landmark) => Math.hypot(p.x - wrist.x, p.y - wrist.y);
        return FINGERS.filter(([tip, pip]) => dist(lm[tip]) > dist(lm[pip]) * 1.1).length;
    }

    // ---------- 認識結果を受け取って、手を出すか判断 ----------
    // name: "Closed_Fist" など / score: 0〜1 / now: 時刻(ms)
    // byShape: true なら「指が4本のびている」ことからパーと判定した（自信度は見ない）
    function handleGesture(name: string, score: number, now: number, byShape = false): void {
        const ok = name in GESTURE_TO_HAND && (byShape || score >= MIN_SCORE[name]);
        const hand = ok ? GESTURE_TO_HAND[name] : null;
        const pct = Math.round(score * 100);
        const detail = byShape ? "指の形から判定" : `自信度 ${pct}%`;
        const game = window.JankenGame;
        const busy = game.isBusy();

        // さっき出した手が見えているかを記録（見えなくなって RELEASE_MS たてば次を受け付ける）
        if (hand !== null && hand === playedHand) playedSeenAt = now;
        const released = now - playedSeenAt >= RELEASE_MS;

        // 勝負が終わった瞬間から少しの間は反応しない
        if (wasBusy && !busy) readyAt = now + COOLDOWN_MS;
        wasBusy = busy;

        // 勝負中・ホイの方向待ち・試合終了画面では、カメラでは進めないので、何をすればよいか案内する
        const waiting = game.waitingFor();
        const busyText = waiting === "direction" ? "ホイの方向は ⬅️⬆️⬇️➡️ ボタンか矢印キーで選んでね"
            : waiting === "again" ? "「もう一度あそぶ」を押すか Enter キーで次の試合へ"
            : "勝負中…";

        // 画面表示：見えている手
        if (hand !== null) showLive(hand, byShape ? `${game.HANDS[hand]}（指4本）` : `${game.HANDS[hand]} ${pct}%`);
        else if (name in GESTURE_TO_HAND) showLive(null, `はっきりしない（${pct}%）`);
        else showLive(null, name === "None" ? "手が見えません" : "グー・チョキ・パーではない形");

        if (needRelease && released) needRelease = false;
        if (needRelease) {
            holdHand = null;
            setMeter(0);
            setStatus(busy ? busyText : `次は、手を一度下ろすか、別の手を見せてね（同じ「${game.HANDS[playedHand ?? 0]}」は一度下ろしてから）`);
            return;
        }

        if (busy || now < readyAt) {
            holdHand = null;
            setMeter(0);
            setStatus(busy ? busyText : "準備中…");
            return;
        }

        if (hand === null) {
            holdHand = null;
            setMeter(0);
            setStatus("グー・チョキ・パーをカメラに見せて、1秒キープ");
            return;
        }

        // 別の手に見えたらキープのやり直し（途中で形が変わった手は出さない）
        if (hand !== holdHand) {
            holdHand = hand;
            holdSince = now;
        }
        const progress = Math.min(1, (now - holdSince) / HOLD_MS);
        setMeter(progress);
        setStatus(`「${game.HANDS[hand]}」に見えています…そのままキープ！`);

        if (progress >= 1) {
            holdHand = null;
            needRelease = true;
            playedHand = hand;
            playedSeenAt = now;
            setMeter(0);
            showLive(hand, `${game.HANDS[hand]}で決定！`, true);
            game.play(hand, `カメラで認識（${detail}）`);
        }
    }

    // ---------- 毎フレーム認識する ----------
    function loop(): void {
        if (!running || !recognizer) return;
        if (video.currentTime !== lastVideoTime) {
            lastVideoTime = video.currentTime;
            const now = performance.now();
            const result = recognizer.recognizeForVideo(video, now);
            const g = result.gestures[0]?.[0];   // ?. … 無ければ undefined（エラーにしない）
            const name = g ? g.categoryName : "None";
            const score = g ? g.score : 0;
            // グー・チョキとはっきり分かったとき以外で、指が4本のびていればパーとみなす
            const sureOther = (name === "Closed_Fist" || name === "Victory") && score >= MIN_SCORE[name];
            if (!sureOther && countExtendedFingers(result.landmarks[0]) === 4 && !(name === "Open_Palm" && score >= MIN_SCORE[name])) {
                handleGesture("Open_Palm", score, now, true);
            } else {
                handleGesture(name, score, now);
            }
        }
        requestAnimationFrame(loop);
    }

    // ---------- カメラ ON ----------
    async function start(): Promise<void> {
        box.hidden = false;
        if (!navigator.mediaDevices?.getUserMedia) {
            setStatus("このブラウザではカメラが使えません");
            return;
        }
        btn.disabled = true;
        btn.textContent = "📷 準備中…";
        try {
            if (!recognizer) {
                setStatus("手を認識するAIを読み込み中…（初回は少し時間がかかります）");
                // import() で必要になったときだけ読み込む（URL を変数にすると TypeScript は中身を調べない）
                const url = `${MP_URL}/vision_bundle.mjs`;
                const vision = (await import(url)) as VisionModule;
                const fileset = await vision.FilesetResolver.forVisionTasks(`${MP_URL}/wasm`);
                recognizer = await vision.GestureRecognizer.createFromOptions(fileset, {
                    baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
                    runningMode: "VIDEO",
                    numHands: 1,
                });
            }
            setStatus("カメラの使用を許可してください");
            stream = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240, facingMode: "user" }, audio: false });
            video.srcObject = stream;
            await video.play();
            running = true;
            needRelease = false;
            holdHand = null;
            playedHand = null;
            document.body.classList.add("is-camera");
            btn.disabled = false;
            btn.textContent = "📷 カメラを止める";
            btn.setAttribute("aria-pressed", "true");
            requestAnimationFrame(loop);
        } catch (e) {
            console.warn(e);
            // catch の e は unknown 型。DOMException か確かめてから name を見る
            const name = e instanceof DOMException ? e.name : "";
            const denied = name === "NotAllowedError" || name === "SecurityError";
            const noDevice = name === "NotFoundError" || name === "OverconstrainedError";
            setStatus(denied ? "カメラが許可されませんでした（ボタン・キーボードで遊べます）"
                : noDevice ? "カメラが見つかりませんでした（ボタン・キーボードで遊べます）"
                : "読み込みに失敗しました。ネット接続を確認してください");
            stop(false);
        }
    }

    // ---------- カメラ OFF ----------
    function stop(hideBox = true): void {
        running = false;
        stream?.getTracks().forEach((t) => t.stop());
        stream = null;
        video.srcObject = null;
        document.body.classList.remove("is-camera");
        setMeter(0);
        live.hidden = true;
        btn.disabled = false;
        btn.textContent = "📷 カメラで遊ぶ";
        btn.setAttribute("aria-pressed", "false");
        if (hideBox) box.hidden = true;
    }

    btn.addEventListener("click", () => {
        if (running) stop();
        else start();
    });

    // 動作確認用（コンソールから JankenCamera.handleGesture("Open_Palm", 0.4, performance.now(), true) のように呼べる）
    window.JankenCamera = { handleGesture };
}
