'use strict';

// 无 Kotlin 编译器时：从 WallPanelParser.kt 抽出实际 feed/flush/tryParse/drop 方法，
// 仅做少量语法替换后在 Node 中执行；协议 Profile 与事件对象用 JS 等价表示。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const serialDir = path.join(__dirname, 'app', 'src', 'main', 'java', 'com', 'xvj', 'app', 'serial');
const read = name => fs.readFileSync(path.join(serialDir, name), 'utf8');
const parserSource = read('WallPanelParser.kt');
const dmxSource = read('DmxLink.kt');
const wallSource = read('WallPanelLink.kt');

function kotlinFunction(name) {
  const signature = new RegExp(`(?:private\\s+)?fun\\s+${name}\\s*\\([^)]*\\)\\s*(?::\\s*[^={\\n]+)?\\s*\\{`).exec(parserSource);
  assert.ok(signature, `找不到 Kotlin 方法 ${name}`);
  const start = signature.index + signature[0].length;
  let depth = 1;
  for (let i = start; i < parserSource.length; i++) {
    if (parserSource[i] === '{') depth++;
    if (parserSource[i] === '}' && --depth === 0) {
      return { signature: signature[0], body: parserSource.slice(start, i) };
    }
  }
  throw new Error(`Kotlin 方法 ${name} 括号未闭合`);
}

function toJsMethod(name, args, body) {
  body = body.replace(/\/\/[^\n]*/g, '');
  assert.ok(!/\/\*|\*\//.test(body), `${name} 的 JS 转换器不支持块注释`);
  body = body
    .replace(/\bval\b/g, 'const ')
    .replaceAll('buf.size', 'this.buf.length')
    .replace(/const\s+p = (.*?) \?: return null/g, 'const p = $1;\n                if (p == null) return null;')
    .replace(/\(1 until len\)\.firstOrNull \{ (.*?) \} \?: return null/g,
      '(() => { for (let it = 1; it < len; it++) { if ($1) return it; } return null; })();\n                if (next === null) return null;')
    .replaceAll('buf.copyOf(len)', 'this.buf.slice(0, this.len)')
    .replaceAll('buf.copyOf(p.length)', 'this.buf.slice(0, p.length)')
    .replaceAll('System.arraycopy(buf, n, buf, 0, len - n)', 'this.buf.copyWithin(0, n, this.len)')
    .replaceAll('b.toByte()', 'b')
    .replaceAll('WallPanelEvent.Unknown(frame)', 'new WallPanelEvent.Unknown(frame)')
    .replaceAll('WallPanelEvent.NumberSelect(data, f)', 'new WallPanelEvent.NumberSelect(data, f)')
    .replaceAll('WallPanelEvent.Command(family, qi(f[2]), data, f)', 'new WallPanelEvent.Command(family, qi(f[2]), data, f)')
    .replace(/(?<!\.)\b(buf|len|lastByteAt)\b/g, 'this.$1')
    .replace(/(?<!\.)\b(flush|tryParse|drop)\b/g, 'this.$1')
    .replace(/\bPROFILES\b/g, 'WallPanelParser.PROFILES')
    .replace(/\bqi\b/g, 'WallPanelParser.qi');
  return `  ${name}(${args}) {${body}\n  }`;
}

const qi = value => value & 0xff;
class WallPanelEvent {}
WallPanelEvent.Unknown = class Unknown {
  constructor(frame) { this.frame = Array.from(frame); }
};
WallPanelEvent.NumberSelect = class NumberSelect {
  constructor(number, frame) { this.number = number; this.frame = Array.from(frame); }
};
WallPanelEvent.Command = class Command {
  constructor(family, key, data, frame) {
    this.family = family; this.key = key; this.data = data; this.frame = Array.from(frame);
  }
};
class Profile {
  constructor(length, valid, decode) { this.length = length; this.valid = valid; this.decode = decode; }
}
const maxFrame = Number(/const val MAX_FRAME = (\d+)/.exec(parserSource)[1]);
const defaultGapMs = Number(/const val DEFAULT_GAP_MS = (\d+)L/.exec(parserSource)[1]);
class WallPanelParser {}
WallPanelParser.PROFILES = {
  0xf5: new Profile(6, b => qi(b[1]) === 0x05 && b[5] === 0, f =>
    qi(f[3]) === 0x21 ? new WallPanelEvent.NumberSelect(qi(f[4]), f)
      : new WallPanelEvent.Command(qi(f[3]), qi(f[2]), qi(f[4]), f)),
  0xc5: new Profile(6, b => qi(b[1]) === 0xfd && qi(b[2]) === 0x04 && b[5] === 0,
    f => new WallPanelEvent.Unknown(f)),
  0xfe: new Profile(5, b => qi(b[1]) === 0x04 && b[4] === 0, f => new WallPanelEvent.Unknown(f)),
  0xfd: new Profile(5, b => qi(b[1]) === 0x04 && b[4] === 0, f => new WallPanelEvent.Unknown(f)),
};
WallPanelParser.qi = qi;
WallPanelParser.DEFAULT_GAP_MS = defaultGapMs;
const feed = kotlinFunction('feed');
const reset = kotlinFunction('reset');
const flush = kotlinFunction('flush');
const tryParse = kotlinFunction('tryParse');
const drop = kotlinFunction('drop');
const parserClass = `
class WallPanelParser {
  constructor(gapMs = WallPanelParser.DEFAULT_GAP_MS) {
    this.gapMs = gapMs;
    this.buf = new Uint8Array(${maxFrame});
    this.len = 0;
    this.lastByteAt = 0;
  }
${toJsMethod('feed', 'b, nowMs', feed.body)}
${toJsMethod('reset', '', reset.body)}
${toJsMethod('flush', '', flush.body)}
${toJsMethod('tryParse', '', tryParse.body)}
${toJsMethod('drop', 'n', drop.body)}
  onIdle(nowMs) { return this.len > 0 && nowMs - this.lastByteAt >= this.gapMs ? this.flush() : null; }
  busy() { return this.len > 0; }
}
`;
const createParser = new Function('WallPanelEvent', 'Profile', 'Uint8Array', 'profiles', 'qiValue', 'gapValue',
  `${parserClass}\nWallPanelParser.PROFILES = profiles;\nWallPanelParser.qi = qiValue;\nWallPanelParser.DEFAULT_GAP_MS = gapValue;\nreturn WallPanelParser;`)(
    WallPanelEvent, Profile, Uint8Array, WallPanelParser.PROFILES, qi, defaultGapMs);

let checks = 0;
function test(name, fn) {
  fn();
  checks++;
  console.log(`ok ${checks} - ${name}`);
}
function bytes(event) { return event ? event.frame : null; }
function feedAll(parser, data, start = 0) {
  const events = [];
  data.forEach((b, i) => {
    const event = parser.feed(b, start + i);
    if (event) events.push(event);
  });
  return events;
}

test('已知 F5 帧按原协议解码', () => {
  const events = feedAll(new createParser(3), [0xf5, 0x05, 0x07, 0x21, 0x09, 0x00]);
  assert.equal(events.length, 1);
  assert.ok(events[0] instanceof WallPanelEvent.NumberSelect);
  assert.equal(events[0].number, 9);
  assert.deepEqual(bytes(events[0]), [0xf5, 0x05, 0x07, 0x21, 0x09, 0x00]);
});

test('未知前缀不再阻塞后续已知帧头', () => {
  const parser = new createParser(3);
  const events = feedAll(parser, [0x11, 0x22, 0xf5, 0x05, 0x07, 0x21, 0x09, 0x00]);
  assert.equal(events.length, 1, `len=${parser.len}, buf=${Array.from(parser.buf.slice(0, parser.len))}`);
  assert.equal(events[0].number, 9);
});

test('纯未知帧仍由空闲断帧完整保留', () => {
  const parser = new createParser(3);
  assert.deepEqual(feedAll(parser, [0x11, 0x22]), []);
  assert.deepEqual(bytes(parser.onIdle(9)), [0x11, 0x22]);
  assert.equal(parser.onIdle(12), null);
});

test('帧首 0x00 当线路噪声剪掉：长零段不再学成 64 字节长码', () => {
  const parser = new createParser(3);
  assert.deepEqual(feedAll(parser, Array(62).fill(0x00)), []);
  assert.equal(parser.busy(), false);
  assert.deepEqual(feedAll(parser, [0x0d, 0xf0]), []);
  assert.deepEqual(bytes(parser.onIdle(200)), [0x0d, 0xf0]);
});

test('帧内与帧尾的 0x00 照常保留，只剪帧首噪声', () => {
  const parser = new createParser(3);
  assert.deepEqual(feedAll(parser, [0x11, 0x00, 0x22, 0x00]), []);
  assert.deepEqual(bytes(parser.onIdle(200)), [0x11, 0x00, 0x22, 0x00]);
});

test('64 字节边界保留第 65 字节，不提前吞帧', () => {
  const parser = new createParser(1000);
  const data = Array.from({ length: 64 }, (_, i) => 0x11 + (i % 3));
  assert.deepEqual(feedAll(parser, data), []);
  assert.equal(parser.busy(), true);
  parser.feed(0x65, 64);
  assert.deepEqual(bytes(parser.onIdle(1064)), [...data.slice(1), 0x65]);
});

test('满缓冲时新到达的已知帧头仍能重同步', () => {
  const parser = new createParser(3);
  feedAll(parser, Array(64).fill(0x11));
  const events = feedAll(parser, [0xf5, 0x05, 0x07, 0x21, 0x09, 0x00], 64);
  assert.equal(events.length, 1);
  assert.equal(events[0].number, 9);
  assert.deepEqual(bytes(events[0]), [0xf5, 0x05, 0x07, 0x21, 0x09, 0x00]);
});

test('已知帧头校验失败后继续扫描后续合法帧头', () => {
  const events = feedAll(new createParser(3), [0xf5, 0x00, 0xfe, 0x04, 0x01, 0x02, 0x00]);
  assert.equal(events.length, 1);
  assert.deepEqual(bytes(events[0]), [0xfe, 0x04, 0x01, 0x02, 0x00]);
});

test('链路线程接收流的不可变局部快照并拒绝旧代', () => {
  for (const [name, source, threadShape] of [
    ['DmxLink.kt', dmxSource, /Thread\(\{\s*readLoop\(gen, stream\)\s*\}/],
    ['WallPanelLink.kt', wallSource, /Thread\(\{\s*readLoop\(gen, stream, parser\)\s*\}/],
  ]) {
    const loop = /private fun readLoop\([\s\S]*?\n    \}/.exec(source)?.[0];
    assert.ok(loop, name);
    assert.match(loop, /private fun readLoop\(gen: Int, stream: FileInputStream(?:, parser: WallPanelParser)?\)/, name);
    assert.match(source, threadShape, name);
    assert.doesNotMatch(loop, /val stream = input \?: return/, name);
    assert.match(loop, /if \(gen != generation \|\| !reading\) return\s+configurePort\(gen\)\s+if \(gen != generation \|\| !reading\) return/, name);
    assert.match(loop, /while \(reading && gen == generation\)/, name);
    assert.match(loop, /if \(reading && gen == generation\) broken =/, name);
    assert.match(loop, /if \(wantOpen && gen == generation\) main\.post \{ linkDropped\(gen, broken\) \}/, name);
  }
});

test('墙板链路具备半双工写通道：单写线程 + 静默等待 + Os.write + 自听抑制窗', () => {
  assert.match(wallSource, /@Volatile private var fd: FileDescriptor\? = null/);
  assert.match(wallSource, /private val writeQueue = LinkedBlockingQueue<ByteArray>\(\)/);
  assert.match(wallSource, /Thread\(\{\s*writeLoop\(gen\)\s*\}, WRITE_THREAD_NAME\)/);
  assert.match(wallSource, /fun send\(frame: ByteArray\): Boolean \{[\s\S]*?writeQueue\.offer\(frame\.copyOf\(\)\)/);
  assert.match(wallSource, /Os\.write\(outFd, frame, 0, frame\.size\)/);
  assert.match(wallSource, /val quietNeeded = gapMs \+ TX_GUARD_MS/);
  assert.match(wallSource, /SystemClock\.elapsedRealtime\(\) - lastRxMs < quietNeeded/);
  assert.match(wallSource, /selfTxUntilMs = startedAt \+ txMsOf\(frame\.size\) \+ quietNeeded/);
  // 自发的码（含本地回显/紧贴回帧）不能再喂解析器
  assert.match(wallSource, /lastRxMs = nowMs[\s\S]*?if \(nowMs < selfTxUntilMs\) continue/);
  assert.match(wallSource, /private fun txMsOf\(bytes: Int\): Long/);
});

test('发码表/指纹：帧形状下限 1 字节，emit/emit2 只进两张格→码表', () => {
  const framesSource = fs.readFileSync(path.join(serialDir, 'WallPanelFrames.kt'), 'utf8');
  assert.match(framesSource, /hex\.length in 2\.\.\(WallPanelParser\.MAX_FRAME \* 2\)/);
  assert.match(framesSource, /fun parse\(hex: String\): ByteArray\?/);
  assert.match(framesSource, /\(Character\.digit\(hex\[i \* 2\], 16\) shl 4\) or Character\.digit\(hex\[i \* 2 \+ 1\], 16\)/);
  assert.match(framesSource, /private val byFrame: Map<String, PanelAction>,\s+private val emitByFolder: Map<String, String>,\s+private val emit2ByFolder: Map<String, String>/);
  assert.match(framesSource, /fun emitFor\(folder: String\): String\? = emitByFolder\[folder\]/);
  assert.match(framesSource, /fun emit2For\(folder: String\): String\? = emit2ByFolder\[folder\]/);
  assert.match(framesSource, /SOURCE_EMIT -> emits\[fid\] = hex\s+SOURCE_EMIT2 -> emits2\[fid\] = hex\s+else -> table\[hex\] = PanelAction\.Folder\(fid\)/);
});

console.log(`serial regression selftest: ${checks} checks passed`);
