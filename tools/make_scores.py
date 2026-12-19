"""Write vc-score files for the original demo songs defined in render_songs.py.

Usage: python3 tools/make_scores.py
Output: app/assets/demo/早安小太阳.score.json, tools/fixtures/小雨沙沙.score.json (test reference)
"""
import json
import os

from render_songs import MAJOR, ROOT, SUN, RAIN, degree_midi

QUALITY = {1: "", 2: "m", 3: "m", 4: "", 5: "", 6: "m", 7: "dim"}


def score(song):
    do = song["do"]
    notes, chords, phrases = [], [], []
    b = 0
    for line in song["lines"]:
        phrases.append(b)
        nb = b
        for ch, (deg, beats) in zip(line["text"], line["notes"]):
            notes.append({"b": nb, "d": beats, "m": degree_midi(deg, do), "w": ch})
            nb += beats
        b += len(line["chords"]) * 2
    halves = song["intro"] + [c for line in song["lines"] for c in line["chords"]] + song["outro"]
    start = -len(song["intro"]) * 2
    for k, deg in enumerate(halves):
        last = k == len(halves) - 1
        chords.append({"b": start + k * 2, "d": 4 if last else 2, "root": (do + MAJOR[deg - 1]) % 12, "q": QUALITY[deg]})
    return {
        "format": "vc-score", "version": 1, "title": song["title"],
        "keyPc": do % 12, "doMidi": do, "time": [4, 4], "bpm": song["bpm"],
        "beat0": len(song["intro"]) * 2 * 60 / song["bpm"], "tempoMap": None,
        "notes": notes, "chords": chords, "phrases": phrases, "source": "builtin",
    }


def write(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
        f.write("\n")


if __name__ == "__main__":
    write(os.path.join(ROOT, "app", "assets", "demo", "早安小太阳.score.json"), score(SUN))
    write(os.path.join(ROOT, "tools", "fixtures", "小雨沙沙.score.json"), score(RAIN))
