import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as fm from "../webapp/static/fm-patches.mjs";

const sampleRate = 48000;
const beatSeconds = .5;
const startSeconds = .1;
const output = process.argv[2] ?? fileURLToPath(new URL("../webapp/runtime/unified-fm-review/drum-comparison/", import.meta.url));
const source = fs.readFileSync(new URL("../webapp/static/fm-worklet.js", import.meta.url), "utf8");
const previous = spawnSync("git", ["show", "154a86bd:webapp/static/fm-worklet.js"], {
  cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8",
});
assert.equal(previous.status, 0, previous.stderr);
const bindings = ["DRUM_DEFAULTS", "DRUM_VOICES", "FACTORY_PATCHES", "PATCHES", "OPERATOR_ADSR_DEFAULTS",
  "OPERATOR_FIXED_HZ", "applyFmPatch", "normalizeDrumPatch", "normalizeFmPatch", "sharedFmPatch"];
const compile = code => new Function(...bindings, "sampleRate", "AudioWorkletProcessor", "registerProcessor",
  code.replace(/^import .*;\n/, "") + "\nreturn StreetArtFMProcessor;")(
  ...bindings.map(key => fm[key]), sampleRate, class { constructor() { this.port = {}; } }, () => {},
);
const PreviousProcessor = compile(previous.stdout);
const SharedProcessor = compile(source);

const pieces = [
  { note: 36, id: "kick", detail: "底鼓频率从 192 Hz 下坠至 46 Hz，鼓槌噪声有单独的带宽和尾巴。" },
  { note: 38, id: "dry-snare", detail: "FM 做鼓皮，独立噪声做军鼓的沙沙声。" },
  { note: 39, id: "tight-clap", detail: "三段噪声在 0、10.8 和 22.8 毫秒起音。" },
];
function render(events, seconds, sharedFm) {
  const processor = sharedFm ? new SharedProcessor() : new PreviousProcessor();
  for (const [beat, note, velocity] of events) {
    processor.handleMessage({ type: "note", role: "drums", note, velocity, duration: .075,
      time: startSeconds + beat * beatSeconds, onsetBeat: beat, beatSeconds, gemsWeights: "artwork", fixedPan: true });
  }
  const pcm = new Float32Array(Math.round(seconds * sampleRate));
  const block = new Float32Array(128);
  for (let frame = 0; frame < pcm.length; frame += block.length) {
    processor.process([], [[block]]);
    pcm.set(block.subarray(0, pcm.length - frame), frame);
  }
  return pcm;
}

function levels(pcm) {
  let squares = 0;
  let peak = 0;
  for (const sample of pcm) {
    assert.ok(Number.isFinite(sample));
    squares += sample * sample;
    peak = Math.max(peak, Math.abs(sample));
  }
  assert.ok(peak > .001, "Silent drum comparison");
  return { rms: Math.sqrt(squares / pcm.length), peak };
}

function writeMp3(name, pcm) {
  const file = path.join(output, "audio", name + ".mp3");
  const temporary = file + ".tmp";
  const result = spawnSync("ffmpeg", ["-nostdin", "-loglevel", "error", "-y", "-f", "f32le", "-ar", String(sampleRate),
    "-ac", "1", "-i", "pipe:0", "-c:a", "libmp3lame", "-b:a", "160k", "-f", "mp3", temporary],
  { input: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), timeout: 15000 });
  assert.equal(result.status, 0, String(result.error ?? result.signal ?? result.stderr));
  fs.renameSync(temporary, file);
}

function compare(id, events, seconds) {
  const current = render(events, seconds, false);
  const candidate = render(events, seconds, true);
  const a = levels(current);
  const b = levels(candidate);
  const target = Math.min(.08, .80 * a.rms / a.peak, .80 * b.rms / b.peak);
  const aMatched = current.map(sample => sample * target / a.rms);
  const bMatched = candidate.map(sample => sample * target / b.rms);
  const gap = Math.round(sampleRate * .5);
  const joined = new Float32Array(current.length + gap + candidate.length);
  joined.set(aMatched);
  joined.set(bMatched, current.length + gap);
  writeMp3(id + "-current", aMatched);
  writeMp3(id + "-fm", bMatched);
  writeMp3(id + "-ab", joined);
  console.log(id + " raw FM/current RMS: " + (20 * Math.log10(b.rms / a.rms)).toFixed(2) + " dB");
}

fs.mkdirSync(path.join(output, "audio"), { recursive: true });
for (const { note, id } of pieces) {
  const hits = [[0, .88], [1.25, .66], [2.5, .77], [3.5, .94]];
  compare(id, hits.map(([beat, velocity]) => [beat, note, velocity]), 2.55);
}
const kit = [];
for (let bar = 0; bar < 4; bar++) {
  const first = bar * 4;
  for (const beat of [0, 1.5, 2.75]) kit.push([first + beat, 36, beat === 0 ? .93 : .73]);
  for (const beat of [1, 3]) kit.push([first + beat, 38, .85]);
  kit.push([first + 3, 39, .77]);
  for (let half = 0; half < 8; half++) kit.push([first + half / 2, 42, half % 2 ? .48 : .64]);
}
compare("kit", kit, 8.45);

const cards = [...pieces.map(piece => ({ ...piece, name: fm.PROJECT_PRESET_NAMES.drums[piece.note] })),
  { id: "kit", name: "四小节鼓组", detail: "同一段节奏，B 版的四颗鼓都用共享 FM 合成。" }];
fs.writeFileSync(path.join(output, "index.html"), `<!doctype html>
<html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>鼓组 FM 对照试听</title><style>
body{margin:0;background:#eeeae1;color:#212925;font:16px/1.55 system-ui,sans-serif}
main{max-width:860px;margin:auto;padding:32px 18px}section{background:#fffdf7;border:1px solid #cbc9bb;border-radius:12px;padding:15px 18px;margin:14px 0}
h2,p{margin:0 0 8px}.pair{display:grid;grid-template-columns:1fr 1fr;gap:14px}label,audio{display:block}audio{width:100%;margin-top:4px}
@media(max-width:620px){.pair{grid-template-columns:1fr}}
</style><main><h1>鼓组 FM 对照试听</h1><p>120 BPM · 相同起音与力度 · RMS 电平匹配 · 干声</p>
${cards.map(({ id, name, detail }) => `<section><h2>${name}</h2><p>${detail}</p><div class="pair">
<label>A · 迁移前的鼓声<audio controls preload="none" src="audio/${id}-current.mp3"></audio></label>
<label>B · 共享 FM<audio controls preload="none" src="audio/${id}-fm.mp3"></audio></label>
</div></section>`).join("\n")}
</main><script>
const players = document.querySelectorAll('audio');
for (const player of players) player.addEventListener('play', () => {
  for (const other of players) if (other !== player) other.pause();
});
</script></html>`, "utf8");
