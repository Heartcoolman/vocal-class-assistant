"""Synthesize test audio and ground truth for tools/test-transcribe.js.

Usage: python3 tools/transcribe-synth.py OUTDIR
Writes mono float WAVs and <case>-truth.json into OUTDIR:
  sun-sing / rain-sing  : singing-like voice, -30 cent detune, vibrato, portamento,
                          consonants, +-3% tempo drift; -voice (clean), -bleed (acc at -12 dB),
                          -bleed6 (-6 dB), -mix (-3 dB), -acc (accompaniment alone)
  sun-s2 / rain-s2      : same songs, other random seed
  waltz / hop / minor   : 3/4 with pickups and melismas, 2/4 with eighths and rests, minor key
  rain-piano            : piano melody stem (demo minus accompaniment) and mix, from render_songs
  sun-piano             : truth only; audio is the app's bundled demo WAVs
"""
import json
import os
import sys

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, fftconvolve, sosfilt

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import render_songs as rs  # noqa: E402

SR = rs.SR
rng = np.random.default_rng(11)
DETUNE = -0.30
VOWELS = {
    'a': (1000, 1550, 3300), 'o': (680, 1150, 3200), 'e': (650, 1450, 3250),
    'i': (420, 3000, 3850), 'u': (450, 1050, 3100), 'v': (430, 2450, 3400),
}
BW = (110, 150, 230)


def total_beats(song):
    if 'meter' in song:
        _, _, end = song_notes(song)
        return end + 2 * song['meter']
    return (len(song['intro']) + sum(len(l['chords']) for l in song['lines']) + len(song['outro'])) * 2


def tempo_map(song, depth):
    step = 1 / 64
    b = np.arange(0, total_beats(song) + 16 + step, step)
    ph = rng.uniform(0, 2 * np.pi, 2)
    r = 1 + depth * (0.7 * np.sin(2 * np.pi * b / 23 + ph[0]) + 0.3 * np.sin(2 * np.pi * b / 9 + ph[1]))
    t = np.concatenate([[0], np.cumsum(60 / (song['bpm'] * r[:-1]) * step)])
    return lambda x: float(np.interp(x, b, t))


def render_acc(song, T):
    do = song['do']
    halves = song['intro'] + [c for l in song['lines'] for c in l['chords']] + song['outro']
    acc = np.zeros((int((T(len(halves) * 2) + 3.0) * SR), 2), np.float32)
    for i, chord in enumerate(halves):
        b0 = 2 * i
        t0, t1 = T(b0), T(b0 + 1)
        beat = t1 - t0
        last = i == len(halves) - 1
        voiced, bass = rs.triad(chord, do)
        rs.add(acc, t0, rs.piano(bass, beat * (4 if last else 1.6), 0.55, 0.5))
        if last:
            for m in voiced:
                rs.add(acc, t0, rs.piano(m, beat * 4, 0.3, 1.2))
            rs.add(acc, t0, rs.KICK * 0.45)
            continue
        for m in voiced:
            rs.add(acc, t1, rs.piano(m, beat * 0.8, 0.28))
            rs.add(acc, T(b0 + 1.5), rs.piano(m, beat * 0.4, 0.18))
        bib = (i % 2) * 2
        rs.add(acc, t0, (rs.KICK if bib == 0 else rs.SNARE) * (0.42 if bib == 0 else 0.22))
        rs.add(acc, t1, rs.SNARE * 0.22 if bib == 0 else rs.KICK * 0.3)
        for h in range(4):
            rs.add(acc, T(b0 + h / 2), rs.HAT * (0.10 if h % 2 == 0 else 0.06))
    return rs.reverb(acc).mean(axis=1)


def song_notes(song):
    notes, lines = [], []
    if 'meter' not in song:
        b = len(song['intro']) * 2
        for li, line in enumerate(song['lines']):
            lines.append((b, line['text']))
            nb = b
            n = len(line['notes'])
            for k, ((deg, beats), ch) in enumerate(zip(line['notes'], line['text'])):
                notes.append(dict(beat=nb, beats=beats, m=rs.degree_midi(deg, song['do']), w=ch,
                                  line=li, first=k == 0, last=k == n - 1))
                nb += beats
            b += len(line['chords']) * 2
        return notes, lines, b
    b = song['intro_bars'] * song['meter'] - song.get('pickup', 0)
    for li, line in enumerate(song['lines']):
        sung = [x for x in line if x[0] is not None]
        lines.append((None, ''.join(x[2] for x in sung)))
        k = 0
        for deg, beats, ch in line:
            if deg is not None:
                if k == 0:
                    lines[-1] = (b, lines[-1][1])
                notes.append(dict(beat=b, beats=beats, m=rs.degree_midi(deg, song['do']), w=ch,
                                  line=li, first=k == 0, last=k == len(sung) - 1))
                k += 1
            b += beats
    return notes, lines, b


def bar1_beat(song):
    return song['intro_bars'] * song['meter'] if 'meter' in song else len(song['intro']) * 2


def render_acc_generic(song, T):
    M, do = song['meter'], song['do']
    notes, _, end = song_notes(song)
    nbars = int(np.ceil(end / M)) + 1
    cands = [6, 4, 3, 5, 1, 2] if song.get('minor') else [1, 4, 5, 6, 2]
    chords = []
    for bar in range(nbars):
        if bar < song['intro_bars']:
            chords.append(song['intro_chords'][bar % len(song['intro_chords'])])
            continue
        w = np.zeros(12)
        for n in notes:
            ov = min(n['beat'] + n['beats'], (bar + 1) * M) - max(n['beat'], bar * M)
            if ov > 0:
                w[n['m'] % 12] += ov
        best = max(cands, key=lambda c: (sum(w[m % 12] for m in rs.triad(c, do)[0] + [rs.triad(c, do)[1]]), -cands.index(c)))
        chords.append(best if w.sum() else cands[0])
    chords[-1] = cands[0]
    acc = np.zeros((int((T(nbars * M) + 3.0) * SR), 2), np.float32)
    for bar, chord in enumerate(chords):
        b0 = bar * M
        last = bar == nbars - 1
        voiced, bass = rs.triad(chord, do)
        beat = T(b0 + 1) - T(b0)
        rs.add(acc, T(b0), rs.piano(bass, beat * (M if last else M * 0.8), 0.55, 0.5))
        rs.add(acc, T(b0), rs.KICK * 0.42)
        if last:
            for m in voiced:
                rs.add(acc, T(b0), rs.piano(m, beat * M, 0.3, 1.2))
            continue
        for k in range(1, M):
            for m in voiced:
                rs.add(acc, T(b0 + k), rs.piano(m, beat * 0.7, 0.26))
            if M != 3 and k % 2 == 1:
                rs.add(acc, T(b0 + k), rs.SNARE * 0.22)
        for h in range(2 * M):
            rs.add(acc, T(b0 + h / 2), rs.HAT * (0.09 if h % 2 == 0 else 0.05))
    return rs.reverb(acc).mean(axis=1)


def sig(x):
    return 1 / (1 + np.exp(-x))


def ramp(n):
    return 0.5 - 0.5 * np.cos(np.linspace(0, np.pi, max(n, 2)))


def bandnoise(n, lo, hi):
    sos = butter(2, [lo / (SR / 2), hi / (SR / 2)], btype='band', output='sos')
    return sosfilt(sos, rng.standard_normal(n + 512))[512:]


def sing(song, T):
    notes, lines, end_beat = song_notes(song)
    N = int((T(end_beat) + 3.0) * SR)
    t = np.arange(N) / SR
    midi = np.zeros(N)
    amp = np.zeros(N)
    gate = np.ones(N)
    form = np.zeros((3, N))
    cons = np.zeros(N)
    vowel_names = list(VOWELS)

    for k, n in enumerate(notes):
        n['onset'] = T(n['beat']) + float(np.clip(rng.normal(0, 0.012), -0.025, 0.025))
        n['vowel'] = vowel_names[rng.integers(len(vowel_names))]
        prev = notes[k - 1] if k and not n['first'] else None
        if n['w'] == '':
            n['art'] = 'legato'
            n['vowel'] = prev['vowel']
            continue
        r = rng.random()
        if prev is not None and prev['m'] == n['m'] and rng.random() < 0.7:
            n['art'] = 'nasal' if rng.random() < 0.5 else 'glottal'
        elif r < 0.35:
            n['art'] = 'fric'
            n['cd'] = rng.uniform(0.05, 0.09)
        elif r < 0.65:
            n['art'] = 'plos'
            n['cd'] = rng.uniform(0.04, 0.06)
        elif r < 0.9:
            n['art'] = 'nasal'
        else:
            n['art'] = 'glottal'
    for k, n in enumerate(notes):
        n['vend'] = T(n['beat'] + n['beats'] - min(0.4, 0.3 * n['beats'])) if n['last'] else notes[k + 1]['onset']

    for li in range(len(lines)):
        ln = [n for n in notes if n['line'] == li]
        s0 = int((ln[0]['onset'] - 0.12) * SR)
        s1 = min(N, int((ln[-1]['vend'] + 0.08) * SR))
        tt = t[s0:s1]
        m = np.full(len(tt), ln[0]['m'] + DETUNE)
        L = 10 ** (rng.uniform(-2, 2, len(ln)) / 20)
        lvl = np.full(len(tt), L[0])
        f = np.zeros((3, len(tt)))
        f[:] = np.array(VOWELS[ln[0]['vowel']])[:, None]
        for j, n in enumerate(ln):
            if j:
                m += (n['m'] - ln[j - 1]['m']) * sig((tt - n['onset'] + 0.005) / 0.015)
                lvl += (L[j] - L[j - 1]) * sig((tt - n['onset']) / 0.01)
                w = sig((tt - n['onset']) / 0.012)
                f = f * (1 - w) + np.array(VOWELS[n['vowel']])[:, None] * w
            on, off = n['onset'], n['vend']
            inn = (tt >= on) & (tt < off)
            dt = tt[inn] - on
            depth = rng.uniform(30, 50) / 100
            rate = rng.uniform(5.0, 6.0)
            m[inn] += depth * np.clip((dt - 0.05) / 0.15, 0, 1) * np.sin(2 * np.pi * rate * dt)
            if rng.random() < 0.3:
                m[inn] -= rng.uniform(0.4, 0.8) * np.exp(-dt / 0.05)
            lvl[inn] *= 10 ** (-2 * dt / max(off - on, 0.1) / 20)
        drift = np.cumsum(rng.standard_normal(len(tt) // 441 + 2))
        drift = np.interp(np.arange(len(tt)) / 441, np.arange(len(drift)), drift - drift.mean())
        m += 0.08 * drift / (np.abs(drift).max() + 1e-9)

        env = np.ones(len(tt))
        a0 = int((ln[0]['onset'] - s0 / SR) * SR)
        env[:a0] = 0
        env[a0:a0 + int(0.03 * SR)] = ramp(int(0.03 * SR))
        rel = int(0.06 * SR)
        e1 = int((ln[-1]['vend'] - s0 / SR) * SR)
        env[e1 - rel:e1] *= ramp(rel)[::-1]
        env[e1:] = 0
        midi[s0:s1] = m
        amp[s0:s1] = env * lvl
        form[:, s0:s1] = f

    for n in notes:
        on = n['onset']
        i_on = int(on * SR)
        if n['art'] in ('fric', 'plos') and not n['first']:
            a, b = int((on - n['cd']) * SR), i_on
            r5 = int(0.006 * SR)
            gate[a:b] = 0
            gate[a - r5:a] = ramp(r5)[::-1]
            gate[b:b + r5] = ramp(r5)
        if n['art'] == 'fric':
            d = n['cd']
            lo, hi = (2500, 7500) if rng.random() < 0.5 else (1800, 5500)
            k = int(d * SR)
            cons[i_on - k:i_on] += bandnoise(k, lo, hi) * np.sin(np.linspace(0, np.pi, k)) ** 0.7 * 0.25
        elif n['art'] == 'plos':
            k = int(0.012 * SR)
            ka = int(rng.uniform(0, 0.03) * SR)
            cons[i_on - k - ka:i_on - ka] += bandnoise(k, 500, 8000) * np.hanning(k) * 0.45
            if ka:
                cons[i_on - ka:i_on] += bandnoise(ka, 900, 6000) * np.hanning(ka) * 0.12
        elif n['art'] != 'legato' and not n['first']:
            depth = rng.uniform(10, 16) if n['art'] == 'nasal' else rng.uniform(14, 20)
            w = rng.uniform(0.018, 0.026) if n['art'] == 'nasal' else 0.014
            dip = 1 - (1 - 10 ** (-depth / 20)) * np.exp(-0.5 * ((t[i_on - 4000:i_on + 2000] - (on - w)) / w) ** 2)
            amp[i_on - 4000:i_on + 2000] *= dip

    f0 = 440 * 2 ** ((midi - 69) / 12)
    f0[amp <= 0] = 220
    phase = 2 * np.pi * np.cumsum(f0) / SR
    shimmer = 1 + 0.06 * np.interp(np.arange(N) / 600, np.arange(N // 600 + 2), rng.standard_normal(N // 600 + 2))
    voice = np.zeros(N)
    chunk = 1 << 17
    for c0 in range(0, N, chunk):
        sl = slice(c0, min(N, c0 + chunk))
        if not np.any(amp[sl] > 0):
            continue
        f0c, ph, fm = f0[sl], phase[sl], form[:, sl]
        acc = np.zeros(sl.stop - sl.start)
        for h in range(1, 60):
            fh = h * f0c
            if fh.min() > 7800:
                break
            H = np.ones_like(fh)
            for i in range(3):
                Fi = fm[i]
                H *= Fi ** 2 / np.sqrt((Fi ** 2 - fh ** 2) ** 2 + (BW[i] * fh) ** 2)
            taper = np.clip((7800 - fh) / 800, 0, 1)
            acc += H * taper / h * np.sin(h * ph)
        voice[sl] = acc
    voice *= amp * gate * shimmer
    rms_v = np.sqrt(np.mean(voice[amp * gate > 0.2] ** 2))
    breath = bandnoise(N, 1200, 9000) * amp * gate
    breath *= rms_v * 10 ** (-18 / 20) / np.sqrt(np.mean(breath[amp * gate > 0.2] ** 2))
    cons *= rms_v / 0.25 * 10 ** (-6 / 20)
    dry = voice + breath + cons

    n_ir = int(1.2 * SR)
    ti = np.arange(n_ir) / SR
    ir = rng.standard_normal(n_ir) * np.exp(-ti / 0.22)
    ir[:int(0.015 * SR)] = 0
    ir /= np.sqrt(np.sum(ir ** 2))
    wet = fftconvolve(dry, ir)[:N]
    out = dry + wet * 0.25
    return out, notes, lines, end_beat


def rms(x):
    return float(np.sqrt(np.mean(x ** 2)))


def write(path, x):
    x = x / np.max(np.abs(x)) * 10 ** (-1 / 20)
    wavfile.write(path, SR, x.astype(np.float32))


def truth(song, notes, lines, end_beat, T, files, lrc_jitter=0.0):
    first = bar1_beat(song)
    lrc = []
    for b, text in lines:
        lrc.append({'t': round(T(b) + float(np.clip(rng.normal(0, lrc_jitter), -2 * lrc_jitter, 2 * lrc_jitter)) if lrc_jitter else T(b), 3), 'text': text})
    lrc.append({'t': round(T(end_beat), 3), 'text': ''})
    b0 = notes[0]['beat']
    span_b = notes[-1]['beat'] + notes[-1]['beats'] - b0
    span_t = T(notes[-1]['beat'] + notes[-1]['beats']) - T(b0)
    return {
        'title': song['title'], 'bpm': song['bpm'], 'bpmMean': 60 * span_b / span_t,
        'keyPc': song['do'] % 12, 'doMidi': song['do'], 'time': [song.get('meter', 4), 4],
        'firstBeat': first, 'files': files, 'lines': lrc,
        'beatTimes': [round(T(b), 4) for b in range(0, int(end_beat) + 9)],
        'notes': [{'q': n['beat'] - first, 'd': n['beats'], 't': round(T(n['beat']), 4), 'm': int(n['m']), 'w': n['w'],
                   'line': n['line']} for n in notes],
    }


WALTZ = dict(title='月亮船', bpm=104, do=67, meter=3, intro_bars=4, pickup=1, intro_chords=[1, 5, 1, 1], lines=[
    [('5-', 1, '月'), (1, 1, '亮'), (1, 1, '弯'), (3, 1, '弯'), (2, 2, '挂'), (1, 1, ''), (2, 1, '天'), (3, 1, '上'), (5, 1, '呀'), (1, 2, '摇')],
    [(5, 1, '小'), (6, 1, '船'), (5, 1, '轻'), (3, 1, '轻'), (5, 3, '荡'), (6, 1, '摇'), ('1+', 1, '到'), (6, 1, '梦'), (5, 2, '乡')],
    [(3, 1, '星'), (2, 1, '星'), (3, 1, '眨'), (5, 1, '眼'), (6, 2, '睛'), (5, 1, ''), (3, 1, '陪'), (2, 1, '我'), (1, 1, '睡'), (2, 2, '觉')],
    [('5-', 1, '晚'), (1, 1, '安'), (1, 1, '晚'), (3, 1, '安'), (2, 1, '好'), (2, 1, '梦'), (3, 1, '香'), (2, 1, '甜'), ('7-', 1, '又'), (2, 1, '长'), (1, 3, '呀')],
])
HOP = dict(title='小兔跳跳', bpm=126, do=62, meter=2, intro_bars=4, intro_chords=[1, 5, 1, 1], lines=[
    [(1, .5, '小'), (1, .5, '兔'), (5, .5, '跳'), (5, .5, '跳'), (6, .5, '跳'), (6, .5, '到'), (5, 1, '东'), (4, .5, '跳'), (4, .5, '到'), (3, .5, '西'), (3, .5, '边'), (2, 1, '玩'), (None, 1, '')],
    [(5, .5, '耳'), (5, .5, '朵'), (3, .5, '竖'), (5, .5, '起'), (6, 1, '来'), (5, 1, '听'), (3, .5, '风'), (2, .5, '儿'), (1, .5, '轻'), (2, .5, '轻'), (1, 1, '吹'), (None, 1, '')],
    [(1, .5, '蹦'), (1, .5, '蹦'), (1, .5, '蹦'), (3, .5, '蹦'), (5, .75, '跑'), (5, .25, '得'), (6, 1, '快'), (5, .5, '草'), (3, .5, '地'), (2, .5, '绿'), (3, .5, '油'), (5, 1, '油'), (None, 1, '')],
    [(6, .5, '太'), (6, .5, '阳'), (5, .5, '公'), (3, .5, '公'), (2, .5, '笑'), (3, .5, '哈'), (5, 1, '哈'), (3, .5, '小'), (2, .5, '兔'), (1, .5, '回'), (2, .5, '家'), (1, 1, '啦'), (None, 1, '')],
])
MINOR = dict(title='秋风', bpm=84, do=67, meter=4, intro_bars=2, intro_chords=[6, 6], minor=True, lines=[
    [('6-', 1.5, '秋'), ('7-', .5, '风'), (1, 1, '吹'), ('7-', 1, '过'), ('6-', 1, '山'), (3, 1, '岗'), (3, 2, '上')],
    [(3, 1.5, '落'), (2, .5, '叶'), (1, 1, '飘'), ('7-', 1, '呀'), ('6-', 1, '飘'), ('7-', 1, '向'), ('6-', 1, '远'), ('6-', 1, '方')],
    [('6-', 1, '大'), (1, 1, '雁'), (3, 1, '排'), (5, 1, '成'), (6, 1.5, '一'), (5, .5, '行'), (3, 2, '行')],
    [(5, 1, '飞'), (3, 1, '向'), (2, 1, '温'), (1, 1, '暖'), ('7-', 1, '的'), ('5-', 1, '南'), ('6-', 2, '方')],
])


def make_sing(out, key, song, seed):
    global rng
    rng = np.random.default_rng(seed)
    T = tempo_map(song, 0.03)
    voice, notes, lines, end_beat = sing(song, T)
    acc = render_acc_generic(song, T) if 'meter' in song else render_acc(song, T)
    n = max(len(voice), len(acc))
    voice = np.pad(voice, (0, n - len(voice)))
    acc = np.pad(acc, (0, n - len(acc)))
    sung = np.abs(voice) > 1e-4
    rv, ra = rms(voice[sung]), rms(acc[np.abs(acc) > 1e-4])
    write(os.path.join(out, f'{key}-voice.wav'), voice)
    write(os.path.join(out, f'{key}-bleed.wav'), voice + acc * (rv / ra) * 10 ** (-12 / 20))
    write(os.path.join(out, f'{key}-mix.wav'), voice + acc * (rv / ra) * 10 ** (-3 / 20))
    write(os.path.join(out, f'{key}-bleed6.wav'), voice + acc * (rv / ra) * 10 ** (-6 / 20))
    write(os.path.join(out, f'{key}-acc.wav'), acc * (rv / ra) * 10 ** (-3 / 20))
    files = {'voice': f'{key}-voice.wav', 'bleed': f'{key}-bleed.wav', 'bleed6': f'{key}-bleed6.wav', 'mix': f'{key}-mix.wav', 'acc': f'{key}-acc.wav'}
    with open(os.path.join(out, f'{key}-truth.json'), 'w', encoding='utf-8') as f:
        json.dump(truth(song, notes, lines, end_beat, T, files, lrc_jitter=0.06), f, ensure_ascii=False)


def main():
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    make_sing(out, 'sun-sing', rs.SUN, 11)
    make_sing(out, 'rain-sing', rs.RAIN, 12)
    for key, song, seed in (('sun-s2', rs.SUN, 23), ('rain-s2', rs.RAIN, 24), ('waltz', WALTZ, 31), ('hop', HOP, 32), ('minor', MINOR, 33)):
        make_sing(out, key, song, seed)

    for key, song in (('sun', rs.SUN), ('rain', rs.RAIN)):
        beat = 60 / song['bpm']
        T = lambda b, beat=beat: b * beat  # noqa: E731
        notes, lines, end_beat = song_notes(song)
        if key == 'rain':
            demo, acc, _ = rs.render(song)
            k = int(len(song['intro']) * 2 * beat * SR) - 2000
            d, a = demo[:k].ravel(), acc[:k].ravel()
            s = float(np.dot(d, a) / np.dot(a, a))
            write(os.path.join(out, 'rain-piano-mel.wav'), (demo - s * acc).mean(axis=1))
            write(os.path.join(out, 'rain-piano-mix.wav'), demo.mean(axis=1))
            write(os.path.join(out, 'rain-piano-acc.wav'), s * acc.mean(axis=1))
            files = {'mel': 'rain-piano-mel.wav', 'mix': 'rain-piano-mix.wav', 'acc': 'rain-piano-acc.wav'}
        else:
            files = {'diff': ['app/assets/demo/早安小太阳-示范.wav', 'app/assets/demo/早安小太阳-伴奏.wav'],
                     'lrc': 'app/assets/demo/早安小太阳.lrc'}
        with open(os.path.join(out, f'{key}-piano-truth.json'), 'w', encoding='utf-8') as f:
            json.dump(truth(song, notes, lines, end_beat, T, files), f, ensure_ascii=False)


if __name__ == '__main__':
    main()
