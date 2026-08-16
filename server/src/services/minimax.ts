/**
 * MiniMax Music 3 engine adapter.
 *
 * ACE-Step's pipeline is two binaries (ace-lm produces audio codes, ace-synth
 * renders them). MiniMax Music 3 is a single binary: audiocpp_cli runs the
 * autoregressive stage, flow matching and the vocoder in one process. This
 * module maps the UI's GenerationParams onto that one invocation.
 *
 * The tuning flags below are the measured-best preset for a 12 GB card
 * (see the engine repo's README); they are exported as env so a deployment can
 * override any of them without touching this file.
 */
import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs/promises';
import path from 'path';
import { config } from '../config/index.js';

export interface MinimaxRunParams {
  lyrics: string;
  style: string;
  title?: string;
  instrumental?: boolean;
  duration?: number;
  bpm?: number;
  keyScale?: string;
  inferenceSteps?: number;
  guidanceScale?: number;
  seed?: number;
  vocalLanguage?: string;
  /** Maps to the engine's ar_guidance_scale (guidance on the autoregressive stage). */
  arGuidanceScale?: number;
  /** Maps to the engine's top_k (semantic-token sampling width). */
  topK?: number;
}

/** Tuned defaults — every one of these was measured, not guessed. */
export const ENGINE_DEFAULTS: Record<string, string> = {
  MM3_SOLVER: 'ab2',           // 2nd-order flow solver: 15 steps ≈ 30 Euler steps
  MM3_AR_CFG_FRAMES: '50',     // full guidance for 2 s, conditional-only after
  MM3_NO_ACT_CAST: '1',        // skip bf16 parity casts (213k fewer launches)
  MM3_DEPTH_B1: '1',           // batch-1 depth decoder after the guidance switch
  GGML_CUDA_MMVQ_MAX: '4',     // route ncols 5-8 matmuls to MMQ
};

/**
 * Build the checkpoint's Structured Caption from the UI fields.
 *
 * MiniMax Music 3 is trained on a three-section caption (Global Metadata /
 * Vocal Details / Arrangement). Feeding it a bare style string works but is
 * markedly weaker, so we synthesise the structure from whatever the user gave
 * us and let their free-text style drive the genre line.
 */
export function buildCaption(p: MinimaxRunParams): string {
  const bits: string[] = [];
  const basic: string[] = [];
  if (p.bpm) basic.push(`bpm is ${p.bpm}.`);
  if (p.keyScale) {
    const [key, scale] = p.keyScale.split(/\s+/);
    basic.push(scale ? `key is ${key}, and scale is ${scale}.` : `key is ${p.keyScale}.`);
  }
  basic.push(`${p.style || 'modern pop'}.`);

  bits.push('Global Metadata');
  bits.push(`Basic Attributes: ${basic.join(' ')}`);
  bits.push(
    'Global Emotional Progression: The arrangement builds gradually, holding tension ' +
    'through the verses and opening up in the chorus, with a reflective section before the final part.'
  );
  bits.push(`Sonics and Production Profile: Clean modern master, wide stereo image, ${
    p.instrumental ? 'full-range instrumental balance' : 'vocal centred and forward in the mix'
  }, controlled low end and clear high frequencies.`);

  bits.push('Vocal Details');
  if (p.instrumental) {
    bits.push('Vocal Gender and Timbre: Instrumental. No vocals anywhere in the track.');
    bits.push('Vocal Style: Instrumental only — melodic interest carried entirely by the instruments.');
  } else {
    bits.push('Vocal Gender and Timbre: Singer A. Clear expressive lead voice suited to the genre, sitting forward and present.');
    bits.push(
      `Vocal Style: Delivery follows the song sections, more restrained in the verses and fuller in the chorus.${
        p.vocalLanguage ? ` Sung in ${p.vocalLanguage}.` : ''
      }`
    );
    bits.push('Harmony and Backing Vocals: Lead doubled on the chorus with light supporting harmonies.');
  }

  bits.push('Arrangement');
  bits.push(
    'Instrument Lifecycle Description: Primary instrumentation carries the main melodic idea ' +
    'throughout, filtered back in the verses and opened fully in the chorus. Secondary layers ' +
    'enter after the first section and continue to the end.'
  );
  bits.push(
    'Groove and Foundation Progression: Drums and bass lock together and hold a consistent ' +
    'tempo, gaining intensity and fills approaching each chorus.'
  );
  bits.push(
    'Embellishments Textures and Spatial FX: Transitional swells between sections, tasteful ' +
    'reverb and delay, and brief dynamic contrast before the final section.'
  );
  return bits.join('\n');
}

/**
 * Lyrics contract: structure tags such as [verse] must each sit on their own
 * line — the checkpoint drops any text sharing a line with a leading tag.
 */
export function normaliseLyrics(lyrics: string, instrumental?: boolean): string {
  if (instrumental) return '[instrumental]';
  const out = (lyrics || '')
    .replace(/\r/g, '')
    .replace(/(\[[^\]]+\])[ \t]+(?=\S)/g, '$1\n')
    .trim();
  return out || '[verse]\nla la la';
}

/**
 * MiniMax Music 3's documented parameter ranges, from its model spec.
 *
 * These MUST be enforced here rather than trusted from the client. This UI
 * descends from an ACE-Step front-end whose defaults live on a completely
 * different scale — its guidance default is 9.0, where MiniMax is trained for
 * 1.7. Passing 9.0 through produced audio ~14 dB hot with 0.5% of samples
 * clipped: tonal, but distorted past the point of being usable. top_k also
 * defaulted to 0, which is below the engine's minimum of 1.
 */
/**
 * The ranges the UI is allowed to ask for.
 *
 * The bounds are not the engine's hard limits — they are where output was
 * measured to still hold together. Sweeping one parameter at a time at 20s and
 * measuring spectral flatness (higher = closer to noise) against a known-good
 * render at 0.0064, with the user's original broken file at 0.0236 for scale:
 *
 *   guidance     1.7 → 0.0064   2.0 → 0.0136   2.5 → 0.0186   3.0 → 0.0210
 *   ar_guidance  1.5 → 0.0064   2.0 → 0.0073   3.0 → 0.0128
 *   steps          4 → 0.0409     8 → 0.0241    10 → 0.0159    15 → 0.0064
 *
 * So steps below 10 and guidance at 3.0 land in the same territory as the
 * render that was reported unusable, and are kept out of reach. Flatness is a
 * degradation signal, not a quality verdict — it is used here only to exclude
 * settings, never to certify one.
 */
export const LIMITS = {
  duration:       { min: 5,   max: 360, def: 120 },
  steps:          { min: 10,  max: 60,  def: 15  },
  guidance:       { min: 0.5, max: 2.5, def: 1.7 },
  arGuidance:     { min: 0.5, max: 2.5, def: 1.5 },
  topK:           { min: 1,   max: 200, def: 50  },
} as const;

/**
 * Out-of-range values fall back to the model default rather than being clamped
 * to the nearest bound. A client sending 9.0 for guidance is speaking ACE-Step's
 * scale, not ours; pinning that to our maximum of 3.0 is still roughly twice
 * what the model was trained for, and top_k=0 pinned to 1 makes the
 * autoregressive stage effectively greedy. In both cases the honest reading is
 * "this value is not meaningful here", so the default is used.
 */
function coerce(
  value: number | undefined,
  { min, max, def }: { min: number; max: number; def: number },
  name: string,
): number {
  if (value === undefined || !Number.isFinite(value)) return def;
  if (value < min || value > max) {
    console.warn(`[minimax] ${name}=${value} is outside MiniMax's supported range ` +
                 `[${min}..${max}] — using the model default ${def}. ` +
                 `(ACE-Step-scale values distort this model.)`);
    return def;
  }
  return value;
}

export function buildArgs(p: MinimaxRunParams, outPath: string): string[] {
  const args = [
    '--task', 'gen',
    '--family', 'minimax_music3',
    '--model', config.minimax.modelDir,
    '--backend', config.minimax.backend,
    '--metrics',
    '--session-option', `minimax_music3.rvq_depth_decoder_gguf=${config.minimax.depthGguf}`,
    '--text', buildCaption(p),
    '--request-option', `lyrics=${normaliseLyrics(p.lyrics, p.instrumental)}`,
    // Duration is clamped rather than replaced: unlike the guidance scales, an
    // out-of-range value here is not a sign the caller is using another model's
    // units — 600 plainly means "a long song", and honouring that as far as we
    // can beats silently handing back the two-minute default.
    '--request-option', `duration_sec=${clampToRange(p.duration, LIMITS.duration, 'duration_sec')}`,
    '--request-option', `num_inference_steps=${Math.round(coerce(p.inferenceSteps, LIMITS.steps, 'num_inference_steps'))}`,
    '--request-option', `guidance_scale=${coerce(p.guidanceScale, LIMITS.guidance, 'guidance_scale')}`,
    '--request-option', `ar_guidance_scale=${coerce(p.arGuidanceScale, LIMITS.arGuidance, 'ar_guidance_scale')}`,
    '--request-option', `top_k=${Math.round(coerce(p.topK, LIMITS.topK, 'top_k'))}`,
    '--out', outPath,
  ];
  if (typeof p.seed === 'number' && Number.isFinite(p.seed) && p.seed >= 0) {
    args.push('--request-option', `seed=${Math.round(p.seed)}`);
  }
  if (config.minimax.lmGguf) {
    args.push('--session-option', `minimax_music3.language_model_gguf=${config.minimax.lmGguf}`);
  }
  return args;
}

export interface RunHooks {
  onLine?: (line: string) => void;
  onProcess?: (proc: ChildProcess) => void;
}

/**
 * How long a single generation may run before it is killed. The engine is
 * roughly realtime-ish on a 3060, so even a 6-minute song finishes well inside
 * this; a job still running at the limit has hung, and leaving it there pins
 * the GPU and blocks the queue forever.
 */
const RUN_TIMEOUT_MS = Math.max(60_000, Number(process.env.MINIMAX_TIMEOUT_MS) || 45 * 60_000);

/** Lines kept from the engine's output so a failure can say what went wrong. */
const TAIL_LINES = 12;

/**
 * Pull the most explanatory line out of the engine's output.
 *
 * A bare "exited with code 1" is useless to whoever has to fix it, and the
 * reason is almost always sitting in stderr — a missing GGUF, an unsupported
 * quant, a CUDA OOM. Prefer a line that names the problem; fall back to the
 * last thing printed before the process died.
 */
function explainFailure(recent: string[]): string {
  const signal = recent.find((l) => /error|failed|cannot|unable|no such file|out of memory|assert/i.test(l));
  return (signal ?? recent[recent.length - 1] ?? '').trim();
}

/** Clamp into range, keeping the caller's intent, and say so when it happens. */
function clampToRange(
  value: number | undefined,
  { min, max, def }: { min: number; max: number; def: number },
  name: string,
): number {
  if (value === undefined || !Number.isFinite(value)) return def;
  const out = Math.min(Math.max(value, min), max);
  if (out !== value) {
    console.warn(`[minimax] ${name}=${value} is outside [${min}..${max}] — using ${out}.`);
  }
  return out;
}

/** Spawn audiocpp_cli once and resolve when the wav has been written. */
export function runMinimax(p: MinimaxRunParams, outPath: string, hooks: RunHooks = {}): Promise<void> {
  const bin = config.minimax.bin;
  const args = buildArgs(p, outPath);

  return new Promise<void>((resolve, reject) => {
    const proc = spawn(bin, args, {
      cwd: path.dirname(outPath),
      env: { ...ENGINE_DEFAULTS, ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    hooks.onProcess?.(proc);

    const recent: string[] = [];
    let tail = '';
    let settled = false;

    const emit = (line: string) => {
      recent.push(line);
      if (recent.length > TAIL_LINES) recent.shift();
      hooks.onLine?.(line);
    };
    const feed = (buf: Buffer) => {
      const text = tail + buf.toString();
      const lines = text.split('\n');
      tail = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) emit(line);
    };
    proc.stdout?.on('data', feed);
    proc.stderr?.on('data', feed);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      // SIGKILL rather than SIGTERM: a wedged CUDA process often ignores the
      // polite signal, and the GPU stays occupied until it is really gone.
      proc.kill('SIGKILL');
      reject(new Error(
        `Generation timed out after ${Math.round(RUN_TIMEOUT_MS / 60_000)} minutes and was stopped. ` +
        `Last output: ${explainFailure(recent) || '(none)'}`
      ));
    }, RUN_TIMEOUT_MS);

    proc.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err.code === 'ENOENT'
        ? new Error(
            `The engine binary was not found at "${bin}". Set MINIMAX_BIN to the ` +
            `audiocpp_cli path, or run ./setup.sh to build it.`)
        : err);
    });

    proc.on('close', async (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (tail.trim()) emit(tail);

      if (code !== 0) {
        const why = explainFailure(recent);
        reject(new Error(
          `The engine exited with code ${code}.` + (why ? ` ${why}` : '')
        ));
        return;
      }

      // Exit 0 is not proof of a render: if the model wrote nothing, failing
      // here gives a real message instead of a job that "succeeded" into a
      // missing or empty file the player cannot open.
      try {
        const { size } = await fs.stat(outPath);
        if (size < 1024) throw new Error(`only ${size} bytes`);
      } catch (e) {
        reject(new Error(
          `The engine reported success but produced no usable audio at ${outPath} ` +
          `(${(e as Error).message}). Last output: ${explainFailure(recent) || '(none)'}`
        ));
        return;
      }
      resolve();
    });
  });
}

/** Map engine stdout onto a coarse progress value for the UI. */
export function makeProgressHandler(job: { stage?: string; progress?: number; logs: string[] }) {
  return (line: string) => {
    job.logs.push(line);
    if (/graph warmup complete/i.test(line)) { job.stage = 'Loading model…'; job.progress = 5; }
    else if (/ar\.total_ms|semantic/i.test(line)) { job.stage = 'Flow matching…'; job.progress = 55; }
    else if (/flow\.total_ms/i.test(line))        { job.stage = 'Flow matching…'; job.progress = 75; }
    else if (/vocoder\.total_ms/i.test(line))     { job.stage = 'Vocoding…';      job.progress = 92; }
    else if (/metrics\.wall_ms/i.test(line))      { job.stage = 'Finishing…';     job.progress = 98; }
    else if (job.progress === undefined)          { job.stage = 'Generating…';    job.progress = 20; }
  };
}

export interface EngineReadiness {
  ready: boolean;
  problems: string[];
  modelDir: string;
  binary: string;
  backend: string;
  gpu?: string;
}

/**
 * Confirm the container can still see the GPU.
 *
 * `docker compose restart` (and a daemon reload under it) does not re-run the
 * NVIDIA runtime hook, so a container can come back up with its device request
 * intact but no working device — nvidia-smi answers
 * "Failed to initialize NVML: Unknown Error" and every generation dies on
 * "no CUDA-capable device is detected". Nothing about that points at the cause,
 * and the fix is unobvious: recreate the container rather than restart it.
 */
function probeGpu(): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    const proc = spawn('nvidia-smi', ['-L'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    proc.stdout?.on('data', (b) => { out += b.toString(); });
    proc.stderr?.on('data', (b) => { out += b.toString(); });
    proc.on('error', () => resolve({ ok: false, detail: 'nvidia-smi is not available in this container' }));
    proc.on('close', (code) => {
      const first = out.trim().split('\n')[0] ?? '';
      resolve(code === 0 && /^GPU \d+:/.test(first)
        ? { ok: true, detail: first }
        : { ok: false, detail: first || `nvidia-smi exited with code ${code}` });
    });
    setTimeout(() => { proc.kill('SIGKILL'); resolve({ ok: false, detail: 'nvidia-smi timed out' }); }, 10_000);
  });
}

/**
 * Check that the engine can actually run, before anyone asks it to.
 *
 * Without this the first symptom of a missing weight file or a bad
 * MINIMAX_MODEL_DIR is a generation that fails minutes later, which reads as
 * "the app is broken" rather than "one path is wrong". Checked at startup and
 * exposed on /health so the problem is visible without digging through logs.
 */
export async function checkEngineReadiness(): Promise<EngineReadiness> {
  const problems: string[] = [];
  const modelDir = config.minimax.modelDir;
  const binary = config.minimax.bin;
  const backend = config.minimax.backend;
  let gpu: string | undefined;

  if (backend === 'cuda') {
    const probe = await probeGpu();
    if (probe.ok) {
      gpu = probe.detail;
    } else {
      problems.push(
        `The CUDA backend is selected but no GPU is visible (${probe.detail}). ` +
        `If the container was restarted, recreate it instead — ` +
        `"docker compose up -d --force-recreate" — because a plain restart does ` +
        `not re-attach the NVIDIA devices. Otherwise check that ` +
        `nvidia-container-toolkit is installed and the driver is loaded.`
      );
    }
  }

  // An absolute path must exist and be executable; a bare name is resolved from
  // PATH at spawn time, which we cannot usefully check here.
  if (binary.includes('/')) {
    try {
      await fs.access(binary, (await import('fs')).constants.X_OK);
    } catch {
      problems.push(`Engine binary "${binary}" is missing or not executable (set MINIMAX_BIN).`);
    }
  }

  try {
    await fs.access(modelDir);
  } catch {
    problems.push(`Model directory "${modelDir}" does not exist (set MINIMAX_MODEL_DIR).`);
    return { ready: false, problems, modelDir, binary, backend, gpu };
  }

  // The language model quant is configurable; the rest are fixed names in the
  // GGUF package. A missing one means an incomplete or partial download.
  const required = [
    config.minimax.lmGguf || 'language_model_q4_0.gguf',
    config.minimax.depthGguf,
    'transformer_q4_k.gguf',
    'condition_encoder.gguf',
    'vocoder.gguf',
  ];

  for (const file of required) {
    try {
      const { size } = await fs.stat(path.join(modelDir, file));
      if (size === 0) problems.push(`Model file "${file}" is empty — the download did not finish.`);
    } catch {
      problems.push(`Model file "${file}" is missing from ${modelDir}.`);
    }
  }

  return { ready: problems.length === 0, problems, modelDir, binary, backend, gpu };
}
