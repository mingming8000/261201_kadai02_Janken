// =====================================================
// 型の定義（main.ts と camera.ts の両方から使う）
//   .d.ts は「型だけ」を書くファイル。JavaScript には出力されない
// =====================================================

/** 手の番号: 0=グー, 1=チョキ, 2=パー（0〜2 以外の数字を入れるとエラーになる） */
type Hand = 0 | 1 | 2;

/** じゃんけん1回の結果（カツオから見て） */
type Result = "win" | "lose" | "draw";

/** サザエさんの強さ */
type Level = "easy" | "normal" | "hard";

/** あっち向いてホイの方向 */
type Dir = "up" | "down" | "left" | "right";

/** 画面のキャラクター（HTML の id「avatar_katuo」などに対応） */
type Who = "katuo" | "sazae";

/** 効果音の名前 */
type SoundName = "click" | "call" | "pon" | "win" | "lose" | "draw" | "victory" | "defeat";

/** グー・チョキ・パーの3つぶんの数 */
type Triple = [number, number, number];

/** カツオのクセ（localStorage に保存） */
interface Habit {
    counts: Triple;                     // 各手を出した回数
    next: [Triple, Triple, Triple];     // next[前の手][次の手] = 回数
    last: Hand | null;                  // 前回の手
}

/** 「最近の試合」1件 */
interface HistoryEntry {
    date: string;       // ISO 形式の日時
    win: boolean;
    score: string;      // "3勝 1敗 2分"
    level?: Level;      // v3.4 より前の記録には無いので「?」（無くてもよい）
    hoi?: boolean;      // v3.5 より前の記録には無い
}

/** 通算成績（localStorage に保存） */
interface Stats {
    matches: number;
    matchWin: number;
    matchLose: number;
    streak: number;
    bestStreak: number;
    roundWin: number;
    roundLose: number;
    roundDraw: number;
    history: HistoryEntry[];
}

/** main.ts が camera.ts に公開する窓口 */
interface JankenGameApi {
    readonly HANDS: readonly string[];
    isBusy(): boolean;
    /** "playing"=勝負中 / "direction"=ホイの方向待ち / "again"=試合終了画面 / null=手を出せる */
    waitingFor(): "playing" | "direction" | "again" | null;
    play(hand: Hand, via: string): void;
}

/** camera.ts が公開する、動作確認用の窓口 */
interface JankenCameraApi {
    handleGesture(name: string, score: number, now: number, byShape?: boolean): void;
}

/** window に独自のプロパティを足すときは、ここで型を追加する */
interface Window {
    JankenGame: JankenGameApi;
    JankenCamera: JankenCameraApi;
    webkitAudioContext?: typeof AudioContext;   // 古い Safari 用
}

/** CDN から読み込む紙吹雪ライブラリ（読み込めない環境では undefined） */
declare const confetti: ((options?: Record<string, unknown>) => void) | undefined;
