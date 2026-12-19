"""Render the bundled original demo songs from Salamander piano and Virtuosity Drums samples.

Usage: python3 tools/render_songs.py
Output:
  app/assets/demo/早安小太阳-示范.wav / -伴奏.wav / .lrc
  示例素材/小雨沙沙.mp3 (伴奏) / 小雨沙沙.lrc / 小雨沙沙-示范.m4a
"""
import itertools
import os
import subprocess
import wave

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAMPLE_DIR = os.path.join(ROOT, "build-src", "salamander-wav")
DRUM_DIR = os.path.join(ROOT, "build-src", "drums")
SR = 44100
MAJOR = [0, 2, 4, 5, 7, 9, 11]

rng = np.random.default_rng(7)


def load_samples():
    samples = {}
    offsets = {"A": 9, "C": 0, "Ds": 3, "Fs": 6}
    for name in os.listdir(SAMPLE_DIR):
        stem = name[:-4]
        letter = stem.rstrip("0123456789")
        octave = int(stem[len(letter):])
        midi = 12 * (octave + 1) + offsets[letter]
        with wave.open(os.path.join(SAMPLE_DIR, name)) as w:
            data = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
        samples[midi] = data.reshape(-1, 2).astype(np.float32) / 32768.0
    return samples


SAMPLES = load_samples()
SAMPLE_KEYS = np.array(sorted(SAMPLES))


def piano(midi, dur, gain, release=0.3):
    base = int(SAMPLE_KEYS[np.argmin(np.abs(SAMPLE_KEYS - midi))])
    src = SAMPLES[base]
    ratio = 2 ** ((midi - base) / 12)
    n = int((dur + release) * SR)
    pos = np.arange(n) * ratio
    pos = pos[pos < len(src) - 1]
    i = pos.astype(np.int64)
    frac = (pos - i)[:, None]
    out = src[i] * (1 - frac) + src[i + 1] * frac
    env = np.ones(len(out), dtype=np.float32)
    k = int(dur * SR)
    if k < len(out):
        t = np.arange(len(out) - k) / SR
        env[k:] = np.exp(-t / (release / 5))
    return out * env[:, None] * gain


def read_wav(path):
    with wave.open(path) as w:
        data = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
    return data.reshape(-1, 2).astype(np.float32) / 32768.0


def drum(takes, length, gain_db, fade=0.05):
    """Each take sums the mic files of one recorded hit; hits cycle round-robin."""
    hits = []
    for files in takes:
        x = sum(read_wav(os.path.join(DRUM_DIR, f)) for f in files)
        a = np.max(np.abs(x), axis=1)
        x = x[np.argmax(a > a.max() * 0.01):][: int(length * SR)].copy()
        k = int(fade * SR)
        x[-k:] *= np.linspace(1, 0, k, dtype=np.float32)[:, None]
        hits.append(x)
    scale = 10 ** (gain_db / 20) / max(np.max(np.abs(h)) for h in hits)
    return itertools.cycle([h * scale for h in hits])


KICK = drum([(f"kickmic_kick_snon_vl3_rr{i}.wav", f"oh_kick_snon_vl3_rr{i}.wav") for i in (1, 2)], 0.6, 1.0)
SNARE = drum([(f"snaremic_snare_center_vl{i}.wav", f"oh_snare_center_vl{i}.wav") for i in (26, 27)], 0.45, 10.3)
HAT = drum([(f"oh_hh_closed_vl3_rr{i}.wav",) for i in (1, 2, 3, 4)], 0.2, 13.0)


def add(buf, at, sig):
    s = int(round(at * SR))
    e = min(len(buf), s + len(sig))
    buf[s:e] += sig[: e - s]


def reverb(x, wet=0.16, decay=0.38):
    n = int(1.6 * SR)
    t = np.arange(n) / SR
    out = np.empty_like(x)
    size = 1 << int(np.ceil(np.log2(len(x) + n)))
    for c in range(2):
        ir = rng.standard_normal(n) * np.exp(-t / decay)
        ir[: int(0.012 * SR)] = 0
        ir /= np.sqrt(np.sum(ir ** 2))
        y = np.fft.irfft(np.fft.rfft(x[:, c], size) * np.fft.rfft(ir, size), size)[: len(x)]
        out[:, c] = x[:, c] + y * wet
    return out


def degree_midi(deg, do):
    """deg like 5, '1+' (high), '5-' (low)."""
    s = str(deg)
    shift = 12 * s.count("+") - 12 * s.count("-")
    d = int(s.strip("+-"))
    return do + MAJOR[d - 1] + shift


def triad(root_deg, do):
    notes = [do + MAJOR[(root_deg - 1 + k) % 7] + 12 * ((root_deg - 1 + k) // 7) for k in (0, 2, 4)]
    voiced = []
    for m in notes:
        while m < 52:
            m += 12
        while m > 64:
            m -= 12
        voiced.append(m)
    bass = notes[0]
    while bass > 47:
        bass -= 12
    while bass < 36:
        bass += 12
    return sorted(voiced), bass


def render(song):
    beat = 60 / song["bpm"]
    do = song["do"]
    halves = song["intro"] + [c for line in song["lines"] for c in line["chords"]] + song["outro"]
    total_beats = len(halves) * 2
    length = total_beats * beat + 3.0
    acc = np.zeros((int(length * SR), 2), dtype=np.float32)
    mel = np.zeros_like(acc)

    for i, chord in enumerate(halves):
        t0 = i * 2 * beat
        last = i == len(halves) - 1
        voiced, bass = triad(chord, do)
        add(acc, t0, piano(bass, beat * (4 if last else 1.6), 0.55, 0.5))
        if last:
            for m in voiced:
                add(acc, t0, piano(m, beat * 4, 0.3, 1.2))
            add(acc, t0, next(KICK) * 0.45)
            continue
        for m in voiced:
            add(acc, t0 + beat, piano(m, beat * 0.8, 0.28))
            add(acc, t0 + beat * 1.5, piano(m, beat * 0.4, 0.18))
        beat_in_bar = (i % 2) * 2
        add(acc, t0, next(KICK if beat_in_bar == 0 else SNARE) * (0.42 if beat_in_bar == 0 else 0.22))
        add(acc, t0 + beat, next(SNARE) * 0.22 if beat_in_bar == 0 else next(KICK) * 0.3)
        for h in range(4):
            add(acc, t0 + h * beat / 2, next(HAT) * (0.10 if h % 2 == 0 else 0.06))

    lrc = []
    t = len(song["intro"]) * 2 * beat
    for line in song["lines"]:
        lrc.append((t, line["text"]))
        nt = t
        for deg, beats in line["notes"]:
            add(mel, nt, piano(degree_midi(deg, do), beats * beat * 0.95, 0.85, 0.35))
            nt += beats * beat
        t += len(line["chords"]) * 2 * beat
    lrc.append((t, ""))

    acc = reverb(acc)
    demo = reverb(mel) + acc
    return normalize(demo), normalize(acc), lrc


def normalize(x, peak_db=-1.0):
    return x * (10 ** (peak_db / 20) / np.max(np.abs(x)))


def write_wav(path, x):
    pcm = (np.clip(x, -1, 1) * 32767).astype(np.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def write_lrc(path, song, lrc):
    lines = [f"[ti:{song['title']}]", f"[ar:{song['artist']}]", "[by:少儿声乐教学助手 原创示例]"]
    for t, text in lrc:
        m, s = divmod(t, 60)
        lines.append(f"[{int(m):02d}:{s:05.2f}]{text}")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")


Q, H = 1, 2


def line(text, degs, chords):
    return {"text": text, "notes": [(d, Q) for d in degs[:-1]] + [(degs[-1], H)], "chords": chords}


SUN = {
    "title": "早安小太阳",
    "artist": "原创示例",
    "bpm": 120,
    "do": 60,
    "intro": [1, 1, 4, 4, 5, 5, 1, 1],
    "lines": [
        line("早上好呀小太阳", [1, 1, 3, 5, 6, 6, 5], [1, 1, 4, 1]),
        line("推开窗户把歌唱", [4, 4, 3, 3, 2, 2, 1], [4, 1, 5, 1]),
        line("小鸟喳喳来伴奏", [5, 5, 3, 5, 6, 5, 3], [1, 1, 4, 1]),
        line("花儿点头笑洋洋", [4, 3, 2, 1, 2, 3, 2], [4, 1, 5, 5]),
        line("一二三四深呼吸", [1, 1, 3, 5, 6, 6, 5], [1, 1, 4, 1]),
        line("声音飞向蓝天上", ["1+", 6, 5, 6, 5, 3, 2], [4, 4, 1, 5]),
        line("我们一起唱呀唱", [5, 5, 6, "1+", 6, 5, 3], [1, 4, 4, 1]),
        line("快乐歌声传四方", [2, 3, 5, 3, 2, 2, 1], [5, 1, 5, 1]),
    ],
    "outro": [4, 5, 1],
}

RAIN = {
    "title": "小雨沙沙",
    "artist": "原创示例",
    "bpm": 96,
    "do": 65,
    "intro": [1, 4, 5, 5],
    "lines": [
        line("小雨小雨沙沙沙", [5, 5, 3, 5, 6, 5, 3], [1, 1, 4, 1]),
        line("落在屋顶滴答答", [3, 3, 2, 1, 2, 3, 2], [1, 1, 5, 5]),
        line("小草喝水长高啦", [5, 5, 3, 5, 6, 6, 5], [1, 1, 4, 1]),
        line("小花张开小嘴巴", ["1+", 6, 5, 3, 2, 3, 5], [4, 4, 5, 5]),
        line("我们撑伞去玩耍", [5, 3, 5, 6, 5, 3, 2], [1, 4, 1, 5]),
        line("一起唱着沙沙沙", [3, 2, 1, 2, 3, 2, 1], [1, 5, 5, 1]),
    ],
    "outro": [4, 5, 1],
}


def main():
    demo_dir = os.path.join(ROOT, "app", "assets", "demo")
    sample_dir = os.path.join(ROOT, "示例素材")
    os.makedirs(demo_dir, exist_ok=True)
    os.makedirs(sample_dir, exist_ok=True)

    demo, acc, lrc = render(SUN)
    write_wav(os.path.join(demo_dir, "早安小太阳-示范.wav"), demo)
    write_wav(os.path.join(demo_dir, "早安小太阳-伴奏.wav"), acc)
    write_lrc(os.path.join(demo_dir, "早安小太阳.lrc"), SUN, lrc)

    demo, acc, lrc = render(RAIN)
    tmp_demo = os.path.join(sample_dir, "_demo.wav")
    tmp_acc = os.path.join(sample_dir, "_acc.wav")
    write_wav(tmp_demo, demo)
    write_wav(tmp_acc, acc)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", tmp_acc, "-c:a", "libmp3lame", "-b:a", "192k",
                    os.path.join(sample_dir, "小雨沙沙.mp3")], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", tmp_demo, "-c:a", "aac", "-b:a", "192k",
                    os.path.join(sample_dir, "小雨沙沙-示范.m4a")], check=True)
    os.remove(tmp_demo)
    os.remove(tmp_acc)
    write_lrc(os.path.join(sample_dir, "小雨沙沙.lrc"), RAIN, lrc)


if __name__ == "__main__":
    main()
