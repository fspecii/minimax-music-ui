/**
 * Engine capability map.
 *
 * This UI began life as an ACE-Step front-end. MiniMax Music 3 is a different
 * model with a much narrower surface: per its model spec it accepts exactly
 * seven request options (lyrics, duration_sec, num_inference_steps,
 * guidance_scale, ar_guidance_scale, top_k, seed) and declares capabilities
 * `lyrics` + `style_control` only. It has one task — text-to-music.
 *
 * Everything ACE-Step could do that MiniMax cannot is gated off here rather
 * than deleted, so the diff against upstream stays reviewable and a future
 * engine that regains a feature only has to flip a flag.
 */
export const CAPS = {
  /** Text-to-music from lyrics + a style caption. The only task MiniMax has. */
  text2music: true,
  /** Sing user-provided lyrics, or render an instrumental. */
  lyrics: true,
  instrumental: true,
  /** Free-text style, folded into the checkpoint's Structured Caption. */
  styleControl: true,
  /** Flow-matching steps, CFG scale, AR CFG scale, top-k, seed. */
  inferenceSteps: true,
  guidanceScale: true,
  arGuidanceScale: true,
  topK: true,
  seed: true,
  /** Upper bound only — the model stops when the song is done. */
  duration: true,
  /** BPM / key are not engine parameters; they are written into the caption. */
  bpmKeyHints: true,

  // ── Not supported by MiniMax Music 3 ──────────────────────────────────
  /** No audio-conditioned modes: the engine has no source-audio input. */
  cover: false,
  repaint: false,
  lego: false,
  referenceAudio: false,
  sourceAudio: false,
  audioCodes: false,
  /** No audio->metadata analysis model in this stack. */
  understand: false,
  /** No adapter loading in the GGUF runtime. */
  lora: false,
  /** One song per invocation; the CLI has no batch mode. */
  batchSize: false,
  /** ACE-Step's planner LLM knobs — MiniMax's AR stage is not exposed this way. */
  lmParams: false,
  thinking: false,
  chainOfThought: false,
  /** Sampler/scheduler extras that exist only in ACE-Step's DiT. */
  inferMethod: false,
  shift: false,
  customTimesteps: false,
  adg: false,
  /** Scoring / LRC extraction endpoints do not exist here. */
  scores: false,
  lrc: false,
  /** DiT/LM checkpoint pickers — MiniMax quants are chosen by env, not per-request. */
  modelPicker: false,
  /**
   * Lyric auto-generation runs on the Google Gemini cloud API and needs an API
   * key, so it is off by default: this build's whole point is that nothing
   * leaves your machine. Set VITE_ENABLE_CLOUD_LYRICS=1 and supply a key to
   * opt in explicitly.
   */
  cloudLyricAssist: import.meta.env?.VITE_ENABLE_CLOUD_LYRICS === '1',
} as const;

export type Capability = keyof typeof CAPS;
