# 少儿声乐教学助手（第四版）

少儿声乐集体课教学软件，离线运行，包含练声、我的曲库、歌曲教学、智能备课四个页面。第二版增加动态简谱、分句教学、钢琴伴奏；第三版增加 AI 制谱、人声分离、智能备课，模型与算法全部在本机运行；第四版（4.1.0）增加多声部（合唱谱、分声部音轨、分组轮唱）、联网搜歌词，以及基于内置 Whisper base（int8）的本机歌声识别（用于候选排序、按首句搜歌、草稿编辑与辅助对时）。联网搜歌词是唯一的联网功能，只在点击搜索时向 LRCLIB 发送歌名、歌手和时长，歌声识别与歌词对时全部在本机完成。使用方法见 [使用说明.md](使用说明.md)，测试过程与结果见 [测试记录.md](测试记录.md)，第三方组件与素材许可见 [第三方许可.md](第三方许可.md)。

## 成品

`dist/` 下每个文件夹是一个可直接运行的版本，同名 zip 用于拷贝分发：

| 文件夹 | 运行环境 | Electron |
| --- | --- | --- |
| `少儿声乐教学助手-Mac-AppleSilicon` | Apple 芯片 Mac，macOS 12+ | 45.8.1 |
| `少儿声乐教学助手-Mac-Intel` | Intel Mac，macOS 10.13+ | 22.3.27 |
| `少儿声乐教学助手-Win10-Win11-64位` | Windows 10/11 x64 | 45.8.1 |
| `少儿声乐教学助手-Win7-Win8兼容版-32位` | Windows 7 SP1 / 8 / 8.1（32 或 64 位系统） | 22.3.27 |

Electron 22 是支持 Windows 7/8 的最后一个大版本（Chromium 108）。渲染层代码只使用 Chromium 108 已有的特性，两套运行环境共用同一份源码。

## 技术结构

```
app/
  main.js            主进程：窗口、菜单、曲库存储（library.json 原子写入）、文件对话框、自测模式
  lyrics-online.js   联网搜歌词：net.request 查询 LRCLIB，请求串行且间隔 ≥ 400 ms，遵守 429/503 的 Retry-After，结果按歌名、歌手、时长排序
  preload.js         渲染层可用的接口（contextIsolation 开启，nodeIntegration 关闭）
  renderer/
    index.html, css/app.css
    js/util.js       工具函数、音名与唱名、heardTime（扬声器实际发声时刻）
    js/lrc.js        LRC 解析（UTF-8/GBK、offset、多时间戳、空行间奏）
    js/player.js     歌曲播放：每条音轨一个 Signalsmith Stretch 节点，同步调度，切轨只切增益；分段时间表、scheduleAt、变更记录
    js/piano.js      钢琴：Salamander 采样（全局缓存）+ playbackRate 移调，可接入外部 AudioContext
    js/practice.js   练声型定义、逐轮移调、音域边界、柱状图高亮
    js/score.js      曲谱模型 vc-score：校验、时间换算、简谱拆分（拍组、下划线、附点、连音）、乐句
    js/jianpu.js     简谱渲染（HTML + SVG 连音线 / 圆滑线）、按宽度自适应字号、高亮
    js/accomp.js     自动配和弦（动态规划）、伴奏织体、ScorePiano（按播放器分段时间表排程钢琴）
    js/phrase.js     分句教学：句尾在音频时钟上精确停止 / 循环 / 跟唱停顿
    js/editor.js     曲谱编辑器
    js/tools.js      曲谱与工具对话框：导入导出、歌词搜索与对时、AI 制谱、人声分离流程、WAV 编码
    js/lyric-align.js   歌词对时（VC.alignLyrics）：人声起唱点检测，支持可选的识别时间锚点，整体平移 / 伸缩或逐句动态规划对时；页面、Worker、Node 通用
    js/lyric-match.js   歌词匹配（VC.LyricMatch）：内置繁简对照表、识别文本与候选歌词动态规划对齐（支持重复/跳段）、草稿生成；页面、Worker、Node 通用
    js/asr-core.js      歌声识别核心（VC.ASR）：16 kHz 重采样、400 点 log-mel、能量分段 VAD、Whisper 贪心解码与重复循环防护；Worker、Node 通用
    js/asr.js           VC.recognizeLyrics：在 Worker（workers/asr-worker.js）中按需顺序载入 Whisper encoder/decoder ONNX（降低峰值内存），支持 AbortSignal 取消
    js/lesson.js     智能备课：难点分析、移调建议、练声建议、课堂流程、教案 PDF
    js/teach.js      歌曲教学页：歌词 / 简谱视图、控制栏、拖动、歌词导入、钢琴音轨、声部选择
    js/library.js    曲库页：导入、拖放、搜索、分类、编辑、移出
    js/app.js        页面切换、快捷键、全屏、设置保存
    js/separate.js   人声分离（VC.separate）与“原唱减伴奏”人声提取（VC.extractByDifference），在 Worker 中运行
    js/workers/separate-worker.js   onnxruntime-web 推理 Spleeter 2-stems（STFT 512 帧移、11.9 秒分段重叠拼接）
    js/transcribe-core.js   旋律识别：pYIN 音高、分段切音、节拍跟踪、调性与拍号判断、歌词对位；页面、Worker、Node 通用
    js/transcribe.js   VC.transcribe：在 Worker 中运行 transcribe-core，file:// Worker 失败时改用 Blob Worker
    js/poly-core.js    多声部识别：Basic Pitch 分窗推理、伴奏泄漏相减、声部数判断、K 声部 Viterbi 分配、泛音声部剔除、分轨合并；节拍、调、量化复用 transcribe-core
    js/poly.js         VC.transcribeParts：在 Worker（workers/poly-worker.js）中运行 poly-core 与 onnxruntime-web
    vendor/onnxruntime-web/   onnxruntime-web 1.17.3 单线程 WASM（SIMD 与非 SIMD 两个版本）
    js/selftest.js   自动化测试（仅在 --selftest 参数下加载）
    vendor/SignalsmithStretch.js
  assets/demo/       内置示例曲《早安小太阳》（含 .score.json 曲谱）
  assets/models/spleeter-2stems/   人声分离模型（fp16 ONNX，共 39 MB）及来源、许可说明
  assets/models/basic-pitch/       多声部音高识别模型 nmp.onnx（225 KB）及来源、Apache-2.0 许可、NOTICE
  assets/models/whisper-base/      歌声识别模型 Whisper base int8（encoder 29 MB + decoder 50 MB + meta/vocab，共 79.2 MB）及 MIT 许可、来源与转换说明
  assets/piano/      钢琴采样（OGG）
示例素材/            《小雨沙沙》MP3 + M4A + LRC，用于测试导入
tools/
  selftest.js        自动化测试入口
  package.mjs        打包四个版本
  render_songs.py    用 Salamander 钢琴录音和 Virtuosity Drums 鼓录音（build-src/salamander-wav、build-src/drums）编配生成示例曲音频
  make_scores.py     由同一份旋律数据生成示例曲谱和测试用参考曲谱（tools/fixtures/）
  test-transcribe.js / transcribe-synth.py   旋律识别的离线测试（合成人声、串音、拍号、调式）
  test-poly.js / poly-synth.py / harness-poly/   多声部识别的离线测试（7 首合成二、三声部歌曲，6 种伴奏与分轨条件）与 Electron 测试架
  test-lyric-align.js   歌词对时的离线测试（平移、伸缩、纯文本、缺行、跨版本）
  test-asr.js           歌声识别与 LRCLIB 候选区分度的离线测试（支持 `--fp32`、`--nosimd`、`--dir`）
  harness-separate/  人声分离测试：MUSDB18 片段 SDR、差分提取、速度与内存、取消
  make_icons.py      生成应用图标
```

### 播放与歌词同步

- 变速不变调、变调不变速使用 Signalsmith Stretch（WASM AudioWorklet）。所有速度、调高、跳转、播放暂停都以“当前时刻 + 引擎延迟”为生效时刻提前排程。播放器记录每一段的（生效时刻、原曲位置、速度），由此推算任意时刻的原曲位置。
- 歌词按原曲时间换句。当前时间取 `AudioContext.getOutputTimestamp()` 推算的扬声器实际发声时刻，不是排程时刻。因此放慢、变调、跳转后歌词与听到的声音一致。
- 引擎节点以 `numberOfInputs: 1` 创建（输入端不连接）。该库 1.3.2 版在 `numberOfInputs: 0` 时，暂停状态的处理分支会抛出异常，AudioWorklet 处理器随即永久停止，表现为随机无声。详见 `player.js` 顶部注释。

### 钢琴与分句的时间基准

- 钢琴音轨不是预先渲染的音频，而是由 `ScorePiano` 每帧读取播放器的分段时间表（生效时刻、原曲位置、速度），把未来 0.3 秒内的音符换算到 AudioContext 时间后排程。钢琴与歌曲音频在同一个 AudioContext 中，因此变速、变调、跳转后两者不会错位。播放器每次改变排程都会记录变更时刻，钢琴据此切断已排程但已失效的音。
- 分句教学通过 `player.scheduleAt(T, x, active)` 在音频时钟上预先排好句尾的动作（循环回句首、停下、继续），不依赖画面刷新时机。句尾停止点为句末前 0.04 秒，保证画面停留在本句。

### 曲谱格式（vc-score）

曲谱为 UTF-8 JSON，位置与时值的单位都是四分音符（1 = 一个四分音符）：

```json
{
  "format": "vc-score",
  "version": 1,
  "title": "早安小太阳",
  "keyPc": 0,
  "doMidi": 60,
  "time": [4, 4],
  "bpm": 120,
  "beat0": 8.0,
  "tempoMap": null,
  "notes": [{ "b": 0, "d": 1, "m": 60, "w": "早" }],
  "chords": [{ "b": 0, "d": 2, "root": 0, "q": "" }],
  "phrases": [0, 8, 16],
  "source": "builtin"
}
```

| 字段 | 含义 |
| --- | --- |
| `keyPc` | 调的主音音级，0 = C，2 = D …… 11 = B |
| `doMidi` | 简谱“1”的 MIDI 音高（决定高低八度点） |
| `time` | 拍号，支持 2/4、3/4、4/4、6/8 |
| `bpm` | 每分钟四分音符数 |
| `beat0` | 原曲中位置 `b = 0`（第一小节第一拍）的秒数；`b` 可以为负，表示弱起或前奏 |
| `tempoMap` | 可选，`[[b, 秒], ...]` 分段线性对应，用于速度不稳定的录音；为 `null` 时按 `秒 = beat0 + b × 60 / bpm` |
| `notes` | `b` 起始位置，`d` 时值，`m` MIDI 音高（`null` 为休止），`w` 歌词字（空串表示延续上一个字） |
| `chords` | 可选，`root` 根音音级，`q` 为 `""`（大三）、`"m"`、`"7"`、`"dim"`、`"m7"`、`"maj7"`、`"sus4"`；缺省时自动配和弦 |
| `phrases` | 可选，乐句起点；有 LRC 歌词时以歌词行为准 |
| `source` | `builtin`（内置）、`ai`（AI 制谱）、`manual`（手工） |
| `partName` | 可选，多声部时 `notes` 所属声部的名称，缺省为“高声部” |
| `parts` | 可选，其余声部 `[{ "name": "低声部", "notes": [...] }]`，按从高到低排列，音符格式同 `notes`；各声部的歌词写在各自的音符上，其余声部可以不写歌词 |

多声部曲谱的 `notes` 为最高声部（带歌词，用于分句和备课的句子划分），`parts` 为其余声部，共用调号、拍号、速度和 `beat0`。没有 `parts` 的曲谱按单声部处理，与第三版的文件完全兼容。曲库中的音轨可带 `part` 字段（`高声部` / `中声部` / `低声部`），切到这条音轨时自动选中对应声部。

导入时由 `VC.Score.normalize` 校验：音高限制在合理范围，重叠音符截断，`doMidi` 对齐到 `keyPc`。

### 扩展预留

- 练声型是 `VC.PATTERNS` 中的数据（简谱度数 + 节奏），新增练声型只需加一项。
- 页面按 `data-page` 注册，导航栏增加一个按钮和一个 section 即可加入新页面（后续版本的互动游戏）。
- 播放器对外提供 `position()`（原曲秒数）和 `level()`（实时音量）；曲谱提供每个音的原曲时间（`VC.Score.secOf`）。音准识别可直接用 `transcribe-core.js` 的音高检测，对照曲谱判断学生唱的音高。

## 开发命令

```bash
npm install
```

```bash
npx electron .
```

```bash
npx electron22 .
```

```bash
node tools/selftest.js 45
```

```bash
node tools/selftest.js 22
```

```bash
node tools/selftest.js 45 test-output/e45 engine,full,persist,v2,lesson,ai,layout,parts,lyrics
```

```bash
node tools/test-lyric-align.js
```

```bash
node tools/test-poly.js
```

```bash
node tools/package.mjs
```

`selftest.js` 也可传入已打包程序的可执行文件路径，对成品运行同一套测试。测试阶段：`engine`（变速引擎离线渲染）、`full`（第一版界面流程）、`persist`（重启后数据）、`v2`（简谱、钢琴、分句、编辑器）、`lesson`（智能备课与教案 PDF）、`ai`（AI 制谱与人声分离）、`layout`（8 种教室屏幕尺寸）、`parts`（多声部简谱、钢琴声部重点、分组轮唱、编辑器、备课音域）、`lyrics`（联网搜歌词与歌声识别界面串联：断网提示、请求内容、候选列表、按歌声对时、曲库编辑入口、识别重排、按首句搜歌、草稿对时、离线不自动联网；歌词库与识别结果用模拟数据）、`asr`（本机歌声识别真实引擎：Worker 载入 Whisper base int8 模型、进度回调、AbortError 取消、30 秒真实人声片段识别）、`poly`（多声部 AI 制谱：用已知二声部曲谱合成三条音轨，检查分轨识别、自动判断和单声部三种方式）。
