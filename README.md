<p align="center">
  <h1 align="center">🎵 MiniMax Music UI</h1>
</p>

<p align="center">
  <strong>A self-hosted Suno alternative. Full songs with real vocals, generated on your own GPU.</strong><br>
  <em>MiniMax Music 3 · no Python · no API keys · no subscription · nothing leaves your machine</em>
</p>

<p align="center">
  <img alt="gpu" src="https://img.shields.io/badge/runs%20on-RTX%203060%2012GB-76b900?style=for-the-badge&logo=nvidia&logoColor=white">
  <img alt="python" src="https://img.shields.io/badge/python-0%25-yellow?style=for-the-badge">
  <img alt="docker" src="https://img.shields.io/badge/docker-one%20command-2496ed?style=for-the-badge&logo=docker&logoColor=white">
  <img alt="licence" src="https://img.shields.io/badge/licence-Apache%202.0-lightgrey?style=for-the-badge">
</p>

<p align="center">
  Built by <a href="https://x.com/AmbsdOP"><b>@AmbsdOP</b></a> · <a href="https://github.com/fspecii">github.com/fspecii</a>
</p>

---

## 🎧 What it sounds like

Generated on a single RTX 3060 with this stack:

https://github.com/user-attachments/assets/5a503872-0509-49b5-87c4-376690fa2856

---

## 🚀 One command

```bash
git clone https://github.com/fspecii/minimax-music-ui
cd minimax-music-ui

# models once (~17 GB)
pip install -U "huggingface_hub[cli]"
hf download audio-cpp/MiniMax-Music3-GGUF --local-dir ./models/MiniMax-Music3-GGUF

docker compose up --build
```

Open **http://localhost:3001**, write some lyrics, press generate.

> Not on an RTX 30-series? Set `CUDA_ARCH` in `docker-compose.yml` — `89` for RTX 40xx, `120` for Blackwell.

---

## 🆚 Why not just use Suno?

| | Suno | MiniMax Music UI |
|---|---|---|
| Cost | subscription | **free** |
| Your lyrics & audio | uploaded to their servers | **never leave your machine** |
| Song limits | credits / monthly caps | **unlimited** |
| Works offline | ✗ | **✓** |
| Commercial terms | depends on tier | your own model licence |
| Speed | seconds (their datacentre) | ~45 s per 20 s of audio on a 3060 |

**The honest trade:** a cloud service with an H100 fleet will always return a song faster than your desktop. What you get instead is no bill, no queue, no content filter, no rug-pull, and your unreleased tracks staying on your own disk.

---

## ⚡ Performance

Measured on an **RTX 3060 12 GB** — a card people actually own.

| song length | generation time |
|---|---|
| 20 s | **43 s** |
| 75 s | **171 s** (2.28× realtime) |
| 2:24 | **361 s** |

Peak VRAM ~9 GiB of 11.9. Upstream MiniMax Music 3 documents **two** CUDA GPUs; the engine here is a [tuned fork](https://github.com/fspecii/audio.cpp-lowend-gpu) that runs the full 11 B stack on **one** card and is **3.2× faster** than the first working configuration.

---

## 🧱 How it fits together

```
 React + Vite UI  ──HTTP──▶  Node/Express server  ──spawn──▶  audiocpp_cli (C++/CUDA)
   (this repo)                 (this repo)                     (audio.cpp-lowend-gpu)
                                     │                                  │
                                 SQLite                        MiniMax Music 3 GGUF
                              songs, playlists                  ~17 GB, mounted
```

One binary per song: the autoregressive stage, flow matching and the vocoder all run in a single `audiocpp_cli` process. **No Python interpreter anywhere in the stack.**

The UI is adapted from [`acestep-cpp-ui`](https://github.com/audiohacking/acestep-cpp-ui) — the ACE-Step two-binary pipeline is replaced by MiniMax's single binary in [`server/src/services/minimax.ts`](server/src/services/minimax.ts), which also builds the checkpoint's Structured Caption from the UI fields.

---

## 🎛️ Getting good results

**Song length comes from your lyrics, not the duration slider.** Duration is only an upper bound — the model stops when the song is done. A four-line lyric gives ~30 s even if you ask for five minutes. Write full verses and choruses.

**Put each structure tag on its own line.** `[verse]`, `[chorus]`, `[bridge]`, `[outro]`. Text sharing a line with a tag is dropped by the checkpoint — the server fixes this automatically, but it is worth knowing.

**Describe the voice explicitly.** "warm female vocal, close and breathy" gets you far better results than a bare genre, because the caption's Vocal Details section is what drives vocal identity.

---

## ⚙️ Configuration

| variable | default | purpose |
|---|---|---|
| `MINIMAX_MODEL_DIR` | `/models/MiniMax-Music3-GGUF` | GGUF package location |
| `MINIMAX_BACKEND` | `cuda` | `cuda`, `vulkan`, `hip` or `cpu` |
| `MINIMAX_DEPTH_GGUF` | `rvq_depth_decoder_q4_k.gguf` | depth-decoder quant |
| `MINIMAX_LM_GGUF` | *(package default)* | language-model quant |
| `MM3_SOLVER` | `ab2` | 2nd-order flow solver — 15 steps ≈ 30 Euler steps |
| `GGML_CUDA_MMVQ_MAX` | `4` | routes ncols 5-8 matmuls to MMQ |

The `MM3_*` defaults are the measured-best preset for a 12 GB card, not guesses — see the [engine README](https://github.com/fspecii/audio.cpp-lowend-gpu) for how each was benchmarked.

---

## 📜 Licence

Apache 2.0. UI adapted from [`acestep-cpp-ui`](https://github.com/audiohacking/acestep-cpp-ui); engine from [`audio.cpp`](https://github.com/0xShug0/audio.cpp) (Copyright 2026 ShugoAI LLC). The MiniMax Music 3 weights carry their own community licence — review it before commercial use.

<p align="center">
  <sub>Built by <a href="https://x.com/AmbsdOP">@AmbsdOP</a> · <a href="https://github.com/fspecii">github.com/fspecii</a></sub>
</p>
