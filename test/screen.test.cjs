const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TerminalScreen } = require('../out/terminalScreen');
const { ESC, approval, frame } = require('./helpers.cjs');

test('cursor movement overwrites cells instead of appending history', () => {
  const screen = new TerminalScreen();
  screen.write('hello world\r' + ESC + '[2Knew\r\nnext');
  assert.deepEqual(screen.snapshot().lines, ['new', 'next']);
  screen.write(ESC + '[1A\r' + ESC + '[2Kchanged');
  assert.deepEqual(screen.snapshot().lines, ['changed', 'next']);
});
test('absolute positions and erase-to-end handle differential frames', () => {
  const screen = new TerminalScreen();
  screen.write('abcdefgh' + ESC + '[1;4H' + ESC + '[KXYZ');
  assert.deepEqual(screen.snapshot().lines, ['abcXYZ']);
  screen.write(ESC + '[1;2H' + ESC + '[J');
  assert.deepEqual(screen.snapshot().lines, ['a']);
});
test('split OSC and DCS strings are discarded', () => {
  const screen = new TerminalScreen();
  screen.write(ESC + ']0;window title');
  assert.equal(screen.snapshot().complete, false);
  screen.write(ESC);
  screen.write('\\visible' + ESC + 'Pignored');
  screen.write(ESC + '\\ end');
  assert.deepEqual(screen.snapshot().lines, ['visible end']);
});
test('OSC accepts a bell terminator across chunks', t => {
  const screen = new TerminalScreen();
  t.after(() => screen.dispose());
  screen.write('before' + ESC + ']0;window title');
  assert.equal(screen.inspect().complete, false);
  screen.write('\x07after');
  assert.equal(screen.inspect().complete, true);
  assert.deepEqual(screen.snapshot().lines, ['beforeafter']);
});
test('ignored control strings stay incomplete until a string terminator', t => {
  const cases = [
    ['DCS', ESC + 'Pq', '\\'], ['SOS', '\x98', '\\'], ['PM', '\x9e', '\\'], ['APC', '\x9f', '\x9c'],
  ];
  for (const [kind, start, terminator] of cases) {
    const screen = new TerminalScreen();
    t.after(() => screen.dispose());
    screen.write('before' + start + 'metadata');
    assert.equal(screen.inspect().complete, false, kind);
    screen.write('\x07more metadata' + ESC);
    assert.equal(screen.inspect().detection.state, 'partial', kind);
    assert.deepEqual(screen.snapshot().lines, ['before'], kind);
    screen.write(terminator + 'after');
    assert.equal(screen.inspect().complete, true, kind);
    assert.deepEqual(screen.snapshot().lines, ['beforeafter'], kind);
  }
});
test('alternate screen restores the previous screen without retaining its card', () => {
  const screen = new TerminalScreen();
  screen.write('shell prompt');
  screen.write(ESC + '[?1049h' + frame(approval()));
  assert.ok(screen.snapshot().lines.join('\n').includes('Yes, proceed'));
  screen.write(ESC + '[?1049l');
  assert.deepEqual(screen.snapshot().lines, ['shell prompt']);
});
test('save and restore cursor and scrolling regions', () => {
  const screen = new TerminalScreen();
  screen.write('a' + ESC + '7' + '\r\nb' + ESC + '8' + 'c');
  assert.deepEqual(screen.snapshot().lines, ['ac', 'b']);
  screen.write(ESC + '[1;2r' + ESC + '[2;1H' + '\r\nz');
  assert.deepEqual(screen.snapshot().lines, ['b', 'z']);
});
test('insert and delete cells retain the visible line', () => {
  const screen = new TerminalScreen();
  screen.write('abcdef' + ESC + '[1;3H' + ESC + '[2P');
  assert.deepEqual(screen.snapshot().lines, ['abef']);
  screen.write(ESC + '[2@xy');
  assert.deepEqual(screen.snapshot().lines, ['abxyef']);
});
test('invalid negative CSI parameters use the default count', t => {
  const screen = new TerminalScreen();
  t.after(() => screen.dispose());
  screen.write('A' + ESC + '[-2CB');
  assert.deepEqual(screen.snapshot().lines, ['A B']);
});
test('disposing during a completed frame stops processing the remaining chunk', () => {
  const screen = new TerminalScreen();
  let frames = 0;
  const endedOnFrame = screen.write(frame('first') + frame('second'), () => {
    frames++;
    screen.dispose();
  });
  assert.equal(endedOnFrame, false);
  assert.equal(frames, 1);
  assert.throws(() => screen.inspect(), /disposed/);
});
test('overwriting or erasing either half clears a wide glyph', t => {
  const screen = new TerminalScreen();
  t.after(() => screen.dispose());
  for (const [column, expected] of [[2, 'AY B'], [3, 'A YB']]) {
    screen.write(frame('A界B') + ESC + `[1;${column}HY`);
    assert.deepEqual(screen.snapshot().lines, [expected]);
    screen.write(frame('A界B') + ESC + `[1;${column}H` + ESC + '[X');
    assert.deepEqual(screen.snapshot().lines, ['A  B']);
  }
  screen.write(frame('界界Z') + ESC + '[1;2H新');
  assert.deepEqual(screen.snapshot().lines, [' 新 Z']);
});
test('cell shifts preserve whole wide glyphs and clear cut glyphs', t => {
  const screen = new TerminalScreen();
  t.after(() => screen.dispose());
  screen.write(frame('A界\u0301B') + ESC + '[1;2H' + ESC + '[@');
  assert.deepEqual(screen.snapshot().lines, ['A 界\u0301B']);
  screen.write(ESC + '[P');
  assert.deepEqual(screen.snapshot().lines, ['A界\u0301B']);
  screen.write(ESC + '[1;3H' + ESC + '[P');
  assert.deepEqual(screen.snapshot().lines, ['A B']);
  screen.write(frame('A界B') + ESC + '[1;3H' + ESC + '[@');
  assert.deepEqual(screen.snapshot().lines, ['A   B']);
  screen.write(frame('') + ESC + '[1;4095H界' + ESC + '[1;4095H' + ESC + '[@');
  assert.equal(screen.inspect().hasText, false);
});
test('inspection scans the final 128 rows and preserves full snapshots', t => {
  const screen = new TerminalScreen();
  t.after(() => screen.dispose());
  screen.write(approval() + ESC + '[129;1H ');
  assert.equal(screen.inspect().detection.state, 'approval');
  screen.write(ESC + '[130;1H ');
  const snapshot = screen.snapshot();
  assert.equal(snapshot.lines.length, 130);
  assert.match(snapshot.lines[1], /Would you like to run the following command/);
  assert.equal(screen.inspect().detection.state, 'other');
  assert.deepEqual(screen.snapshot(), snapshot);
});
test('inspection sees visible text above a blank detection window', t => {
  const screen = new TerminalScreen();
  t.after(() => screen.dispose());
  screen.write('earlier output' + ESC + '[200;1H \u00a0');
  assert.equal(screen.inspect().hasText, true);
  screen.write(ESC + '[H' + ESC + '[2K');
  assert.equal(screen.inspect().hasText, false);
});
test('storage remains bounded during long output', () => {
  const screen = new TerminalScreen();
  for (let index = 0; index < 2000; index++) screen.write('line ' + index + '\r\n');
  assert.ok(screen.snapshot().lines.length <= 512);
  assert.ok(screen.snapshot().lines.join('\n').includes('line 1999'));
});
test('a large single chunk retains the final visible line and respects the screen bounds', t => {
  const screen = new TerminalScreen();
  t.after(() => screen.dispose());
  const line = 'x'.repeat(4096);
  screen.write((line + '\r\n').repeat(512));
  const snapshot = screen.snapshot();
  assert.equal(snapshot.complete, true);
  assert.ok(snapshot.lines.length <= 512);
  assert.equal(snapshot.lines.at(-1), line);
  assert.equal(screen.inspect().hasText, true);
});
test('oversized ANSI or line data fails closed', () => {
  const screen = new TerminalScreen();
  screen.write(ESC + '[' + '1'.repeat(1100));
  assert.equal(screen.snapshot().complete, false);
  assert.ok(screen.snapshot().issue);
  const other = new TerminalScreen();
  other.write('x'.repeat(4200));
  assert.ok(other.snapshot().issue);
});
test('combining characters cannot grow a single cell without a bound', () => {
  const screen = new TerminalScreen();
  screen.write('a' + '\u0301'.repeat(10000));
  assert.ok(screen.snapshot().issue);
  assert.ok(screen.snapshot().lines.join('').length <= 32);
});
test('Unicode 16 mark classification is independent of the host Node version', t => {
  const cases = [
    ['Unicode 16 combining mark', 'A\u{10d69}B', 'A\u{10d69}Z'],
    ['Unicode 17 mark remains a separate cell', 'A\u1acfB', 'AZB'],
    ['spacing mark', 'A\u0903B', 'A\u0903Z'],
    ['enclosing mark', 'A\u20ddB', 'A\u20ddZ'],
  ];
  for (const [name, input, expected] of cases) {
    const screen = new TerminalScreen();
    t.after(() => screen.dispose());
    screen.write(input + ESC + '[1;2HZ');
    assert.deepEqual(screen.snapshot().lines, [expected], name);
  }
});
test('combining marks can finish a wide glyph at the column limit', t => {
  const screen = new TerminalScreen();
  t.after(() => screen.dispose());
  screen.write(ESC + '[1;4095H界');
  screen.write('\u0301');
  assert.equal(screen.inspect().complete, true);
  assert.equal(screen.snapshot().lines[0].slice(-2), '界\u0301');
  screen.write('x');
  assert.equal(screen.inspect().complete, false);
  assert.match(screen.inspect().issue, /單行內容超過解析上限/);
});
test('a wide glyph that would cross the column limit leaves the screen incomplete', t => {
  const screen = new TerminalScreen();
  t.after(() => screen.dispose());
  screen.write('visible' + ESC + '[1;4096H界');
  assert.equal(screen.inspect().complete, false);
  assert.match(screen.inspect().issue, /單行內容超過解析上限/);
  assert.deepEqual(screen.snapshot().lines, ['visible']);
});
