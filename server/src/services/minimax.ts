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
    '--request-option', `duration_sec=${Math.min(Math.max(p.duration ?? 120, 5), 360)}`,
    '--request-option', `num_inference_steps=${Math.min(Math.max(p.inferenceSteps ?? 15, 4), 60)}`,
    '--out', outPath,
  ];
  if (p.guidanceScale) args.push('--request-option', `guidance_scale=${p.guidanceScale}`);
  if (typeof p.seed === 'number') args.push('--request-option', `seed=${p.seed}`);
  if (config.minimax.lmGguf) {
    args.push('--session-option', `minimax_music3.language_model_gguf=${config.minimax.lmGguf}`);
  }
  return args;
}

export interface RunHooks {
  onLine?: (line: string) => void;
  onProcess?: (proc: ChildProcess) => void;
}

/** Spawn audiocpp_cli once and resolve when the wav has been written. */
export function runMinimax(p: MinimaxRunParams, outPath: string, hooks: RunHooks = {}): Promise<void> {
  const bin = config.minimax.bin;
  const args = buildArgs(p, outPath);

  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, {
      cwd: path.dirname(outPath),
      env: { ...ENGINE_DEFAULTS, ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    hooks.onProcess?.(proc);

    let tail = '';
    const feed = (buf: Buffer) => {
      const text = tail + buf.toString();
      const lines = text.split('\n');
      tail = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) hooks.onLine?.(line);
    };
    proc.stdout?.on('data', feed);
    proc.stderr?.on('data', feed);

    proc.on('error', reject);
    proc.on('close', (code) => {
      if (tail.trim()) hooks.onLine?.(tail);
      code === 0 ? resolve() : reject(new Error(`audiocpp_cli exited with code ${code}`));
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
