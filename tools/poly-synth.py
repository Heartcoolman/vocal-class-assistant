"""Synthesize multi-part (choir) test songs and ground truth for tools/test-poly.js.

Usage: python3 tools/poly-synth.py OUTDIR
Each case <key> writes mono float WAVs and <key>-truth.json into OUTDIR:
  <key>-voices.wav   all parts sung together, no accompaniment
  <key>-bleed.wav    voices + accompaniment residue at -12 dB
  <key>-bleed6.wav   voices + accompaniment residue at -6 dB
  <key>-acc.wav      accompaniment alone (same level as in -bleed6)
  <key>-p<k>.wav     part k sung alone; <key>-p<k>-bleed.wav with -12 dB accompaniment
Voices come from tools/transcribe-synth.py (vibrato, formants, consonant onsets, reverb).
Cases: parallel thirds/sixths, contrary motion, holding against moving parts, unison passages,
a part resting while the other sings, 2/4 3/4 4/4, major and minor, two 3-part songs, and the
app's demo melody (app/assets/demo/早安小太阳.score.json) with a generated lower part over the
demo accompaniment.
"""
import importlib.util
import json
import os
import sys

import numpy as np
from scipy.io import wavfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
_spec = importlib.util.spec_from_file_location('ts', os.path.join(HERE, 'transcribe-synth.py'))
ts = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ts)
rs = ts.rs
SR = ts.SR


class Hit:
    """render_songs drum hits are round-robin iterators; transcribe-synth multiplies them directly."""

    def __init__(self, it):
        self.it = it

    def __mul__(self, g):
        return next(self.it) * g


for _k in ('KICK', 'SNARE', 'HAT'):
    setattr(rs, _k, Hit(getattr(rs, _k)))
DETUNES = (-0.30, -0.15, -0.35)
NAMES = {2: ['高声部', '低声部'], 3: ['高声部', '中声部', '低声部']}


def step_of(deg):
    s = str(deg)
    return int(s.strip('+-')) + 7 * (s.count('+') - s.count('-'))


def deg_of(step):
    o, k = divmod(step - 1, 7)
    return str(k + 1) + ('+' * o if o > 0 else '-' * -o)


def flat(lines):
    """[(line, onset, step|None, beats, char)] with onsets counted from the first line."""
    out, b = [], 0.0
    for li, line in enumerate(lines):
        for deg, beats, ch in line:
            out.append((li, b, None if deg is None else step_of(deg), beats, ch))
            b += beats
    return out


def unflat(events, nlines):
    lines = [[] for _ in range(nlines)]
    for li, _, st, beats, ch in events:
        lines[li].append((None if st is None else deg_of(st), beats, ch))
    return lines


def lyrics_from(top, events):
    onsets = {round(b, 6): ch for _, b, st, _, ch in top if st is not None}
    out = [(li, b, st, beats, onsets.get(round(b, 6), '') if st is not None else '') for li, b, st, beats, _ in events]
    for li in {e[0] for e in out}:
        first = next(e for e in out if e[0] == li and e[2] is not None)
        assert first[4], f'line {li} of a lower part must start on a syllable'
    return out


def interval_ok(d):
    return d in (0, 2, 4, 5, 7)


def gen_parallel(top, sixth_lines=(), unison_lines=(), unison_last=True):
    out = []
    for i, (li, b, st, beats, ch) in enumerate(top):
        if st is None:
            out.append((li, b, None, beats, ''))
            continue
        last = i + 1 == len(top) or top[i + 1][0] != li or all(e[2] is None for e in top[i + 1:] if e[0] == li)
        if li in unison_lines or (unison_last and last and st % 7 == 1):
            low = st
        elif li in sixth_lines:
            low = st - 5
        else:
            low = st - 2
        out.append((li, b, low, beats, ch))
    return out


def gen_contrary(top):
    out, prev_t, prev_l = [], None, None
    for li, b, st, beats, ch in top:
        if st is None:
            out.append((li, b, None, beats, ''))
            continue
        if prev_t is None:
            low = st - 2
        else:
            mv = st - prev_t
            low = prev_l - int(np.sign(mv)) * min(abs(mv), 2)
            while not interval_ok(st - low):
                low += -1 if st - low < 5 else 1
            if st - low > 7:
                low = st - 2
        out.append((li, b, low, beats, ch))
        prev_t, prev_l = st, low
    return out


def gen_hold(top, meter, below=2):
    """One held note per bar: a third (or more) below the lowest top note sounding in that bar."""
    out = []
    end = max(b + d for _, b, _, d, _ in top)
    start = min(b for _, b, _, _, _ in top)
    bar = np.floor(start / meter) * meter
    while bar < end - 1e-9:
        inside = [e for e in top if e[2] is not None and e[1] < bar + meter - 1e-9 and e[1] + e[3] > bar + 1e-9]
        if inside:
            a = max(bar, min(e[1] for e in inside))
            z = min(bar + meter, max(e[1] + e[3] for e in inside))
            li = inside[0][0]
            low = min(e[2] for e in inside) - below
            if a > bar + 1e-9 and a > start:
                out.append((li, bar, None, a - bar, ''))
            out.append((li, a, low, z - a, ''))
            if z < bar + meter - 1e-9 and z < end - 1e-9:
                out.append((li, z, None, min(bar + meter, end) - z, ''))
        bar += meter
    return out


def gen_late(top, lines_late, meter):
    """Parallel thirds, but in lines_late the part rests until the first top onset in the line's second half."""
    base = gen_parallel(top)
    out = []
    for li in sorted({e[0] for e in base}):
        evs = [e for e in base if e[0] == li]
        if li in lines_late:
            b0 = evs[0][1]
            mid = b0 + meter * np.ceil((evs[-1][1] + evs[-1][3] - b0) / meter / 2)
            k = next(i for i, e in enumerate(evs) if e[1] >= mid - 1e-9 and e[2] is not None)
            out.append((li, b0, None, evs[k][1] - b0, ''))
            evs = evs[k:]
        out.extend(evs)
    return out


def check_order(parts):
    """Lower parts never sound above higher ones (no crossing)."""
    for hi, lo in zip(parts, parts[1:]):
        for _, b, s, d, _ in lo:
            if s is None:
                continue
            for _, b2, s2, d2, _ in hi:
                if s2 is not None and b2 < b + d - 1e-9 and b < b2 + d2 - 1e-9:
                    assert s <= s2, f'crossing at beat {b}'


def song_from_score(path):
    sc = json.load(open(path, encoding='utf-8'))
    do = sc['doMidi']
    lines, cur, phrases = [], [], set(sc['phrases'][1:])
    for n in sc['notes']:
        if n['b'] in phrases and cur:
            lines.append(cur)
            cur = []
        rel = n['m'] - do
        o, pc = divmod(rel, 12)
        step = 1 + rs.MAJOR.index(pc) + 7 * o
        cur.append((deg_of(step), n['d'], n.get('w', '')))
    lines.append(cur)
    bars = sc['beat0'] * sc['bpm'] / 60 / sc['time'][0]
    return dict(title=sc['title'], bpm=sc['bpm'], do=do, meter=sc['time'][0], intro_bars=int(round(bars)),
                intro_chords=[1, 1, 4, 5], lines=lines)


def rms(x):
    return float(np.sqrt(np.mean(x ** 2)))


def write(path, x, peak):
    wavfile.write(path, SR, (x / peak * 10 ** (-1 / 20)).astype(np.float32))


def make(out, key, song, parts_ev, seed, acc_file=None, tempo_depth=0.03):
    ts.rng = np.random.default_rng(seed)
    check_order(parts_ev)
    nl = len(song['lines'])
    T = (lambda b: b * 60 / song['bpm']) if acc_file else ts.tempo_map(song, tempo_depth)
    voices, truths = [], []
    first = ts.bar1_beat(song)
    for p, ev in enumerate(parts_ev):
        ts.rng = np.random.default_rng(seed * 10 + p)
        ts.DETUNE = DETUNES[p]
        sp = dict(song, lines=unflat(ev, nl))
        v, notes, lines, end_beat = ts.sing(sp, T)
        v *= 10 ** (ts.rng.uniform(-1.5, 1.5) / 20)
        voices.append(v)
        truths.append(dict(name=NAMES[len(parts_ev)][p], notes=[
            {'q': n['beat'] - first, 'd': n['beats'], 't': round(T(n['beat']), 4), 'm': int(n['m']), 'w': n['w'], 'line': n['line']}
            for n in notes]))
        if p == 0:
            top_lines, top_end = lines, end_beat
    ts.DETUNE = DETUNES[0]
    ts.rng = np.random.default_rng(seed + 7)
    if acc_file:
        sr, a = wavfile.read(acc_file)
        acc = (a.astype(np.float32) / 32768).mean(axis=1)
    else:
        acc = ts.render_acc_generic(song, T)
    n = max(max(len(v) for v in voices), len(acc))
    voices = [np.pad(v, (0, n - len(v))) for v in voices]
    acc = np.pad(acc, (0, n - len(acc)))
    mix = sum(voices)
    sung = np.abs(mix) > 1e-4
    ra = rms(acc[np.abs(acc) > 1e-4])
    rv = rms(mix[sung])
    acc *= rv / ra
    peak = np.max(np.abs(mix + acc * 10 ** (-6 / 20)))
    write(os.path.join(out, f'{key}-voices.wav'), mix, peak)
    write(os.path.join(out, f'{key}-bleed.wav'), mix + acc * 10 ** (-12 / 20), peak)
    write(os.path.join(out, f'{key}-bleed6.wav'), mix + acc * 10 ** (-6 / 20), peak)
    write(os.path.join(out, f'{key}-acc.wav'), acc * 10 ** (-6 / 20), peak)
    files = {'voices': f'{key}-voices.wav', 'bleed': f'{key}-bleed.wav', 'bleed6': f'{key}-bleed6.wav', 'acc': f'{key}-acc.wav', 'parts': [], 'partsBleed': []}
    for p, v in enumerate(voices):
        rp = rms(v[np.abs(v) > 1e-4])
        pk = np.max(np.abs(v + acc * rp / rv * 10 ** (-12 / 20)))
        write(os.path.join(out, f'{key}-p{p}.wav'), v, pk)
        write(os.path.join(out, f'{key}-p{p}-bleed.wav'), v + acc * rp / rv * 10 ** (-12 / 20), pk)
        files['parts'].append(f'{key}-p{p}.wav')
        files['partsBleed'].append(f'{key}-p{p}-bleed.wav')
    ts.rng = np.random.default_rng(seed + 9)
    t0 = dict(ts.truth(song, [dict(beat=x['q'] + first, beats=x['d'], m=x['m'], w=x['w'], line=x['line']) for x in truths[0]['notes']],
                       top_lines, top_end, T, files, lrc_jitter=0.0 if acc_file else 0.06))
    t0.pop('notes')
    t0['parts'] = truths
    t0['durationSec'] = round(n / SR, 3)
    with open(os.path.join(out, f'{key}-truth.json'), 'w', encoding='utf-8') as f:
        json.dump(t0, f, ensure_ascii=False)
    print(key, f'{n / SR:.1f}s', [len(t['notes']) for t in truths])


RAIN = dict(title='小雨沙沙', bpm=96, do=65, meter=4, intro_bars=2, intro_chords=[1, 5], lines=[
    [(d, b, c) for (d, b), c in zip(l['notes'], l['text'])] for l in rs.RAIN['lines']])


def main():
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)

    sun = song_from_score(os.path.join(ROOT, 'app/assets/demo/早安小太阳.score.json'))
    top = flat(sun['lines'])
    low = lyrics_from(top, gen_parallel(top, sixth_lines=(2, 5)))
    make(out, 'duo-sun', sun, [top, low], 101, acc_file=os.path.join(ROOT, 'app/assets/demo/早安小太阳-伴奏.wav'))

    top = flat(RAIN['lines'])
    make(out, 'duo-rain', RAIN, [top, lyrics_from(top, gen_late(top, (1, 3, 5), 4))], 102)

    top = flat(ts.WALTZ['lines'])
    make(out, 'duo-waltz', ts.WALTZ, [top, lyrics_from(top, gen_contrary(top))], 103)

    hop = dict(ts.HOP, bpm=112)
    top = flat(hop['lines'])
    make(out, 'duo-hop', hop, [top, lyrics_from(top, gen_hold(top, 2))], 104)

    top = flat(ts.MINOR['lines'])
    make(out, 'duo-minor', ts.MINOR, [top, lyrics_from(top, gen_parallel(top, unison_lines=(0, 2)))], 105)

    top = flat(RAIN['lines'])
    mid = lyrics_from(top, gen_parallel(top, unison_last=False))
    bot = lyrics_from(top, gen_hold(mid, 4))
    make(out, 'trio-rain', dict(RAIN, title='小雨沙沙（三声部）', do=62, bpm=92), [top, mid, bot], 106)

    w = ts.WALTZ
    top = flat(w['lines'])
    shift = w['pickup']
    mid = lyrics_from(top, gen_parallel(top, unison_last=False))
    bot = [(li, b + shift, s, d, c) for li, b, s, d, c in gen_hold([(li, b - shift, s, d, c) for li, b, s, d, c in mid], 3)]
    make(out, 'trio-waltz', dict(w, title='月亮船（三声部）'), [top, mid, lyrics_from(top, bot)], 107)


if __name__ == '__main__':
    main()
