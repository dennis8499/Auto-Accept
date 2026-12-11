const assert = require('node:assert/strict');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { approval, frame, ESC, FOOTER } = require('../test/helpers.cjs');

const root = path.resolve(__dirname, '..');
const { TerminalScreen } = require(path.join(root, 'out', 'terminalScreen'));
const variants = [{ name: 'current', Screen: TerminalScreen, inspect: screen => screen.inspect().detection }];
if (process.argv[2]) {
  const baseline = path.resolve(process.argv[2]);
  const { TerminalScreen: Screen } = require(path.join(baseline, 'terminalScreen.js'));
  const { detectApproval } = require(path.join(baseline, 'approvalPrompt.js'));
  variants.unshift({ name: 'legacyTypeScript', Screen, inspect: screen => detectApproval(screen.snapshot()) });
}

const cards = [
  ...['command', 'edit', 'network', 'input', 'permissions'].map(kind => frame(approval(kind))),
  frame(approval('command', 'echo "中文 🧪 e\u0301 \ud800"')),
  frame(approval().replace('following command?', 'following command \r\n  ?')),
  frame(approval().replace('proceed (y)', 'proceed (q)')),
  frame(approval().replace('  3. No, and tell Codex what to do differently (esc)', '')),
  frame(approval().replace(FOOTER, '')),
  frame(approval() + '\r\nA choice follows\r\n› 1. Yes\r\n  2. No\r\n' + FOOTER),
  frame(approval() + '\r\nQuestion 1/1\r\n› 1. Yes\r\n  2. No\r\nenter to submit answer'),
  frame(approval() + 'or Esc to open thread'),
  frame('Working...' + ESC + ']8;;ignored' + ESC + '\\') + frame(approval()),
];
const chunks = cards.flatMap(card => [card.slice(0, 7), card.slice(7)]);
const denseText = ('build output '.repeat(8) + '\r\n').repeat(480);
const updates = Array.from({ length: 120 }, (_, index) => ESC + '[481;1H' + ESC + '[2Kprogress ' + index);
const rounds = 7;

function percentile(samples, fraction) {
  const sorted = samples.slice().sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * fraction)];
}

function ordinary(variant) {
  let approvals = 0;
  const start = performance.now();
  for (let iteration = 0; iteration < 300; iteration++) {
    const screen = new variant.Screen();
    const observe = () => { if (variant.inspect(screen).prompt) approvals++; };
    for (const chunk of chunks) { screen.write(chunk, observe); observe(); }
    screen.dispose?.();
  }
  assert.equal(approvals, 5400, variant.name + ' must identify the same prompts');
  return performance.now() - start;
}

function dense(variant) {
  const screen = new variant.Screen();
  screen.write(denseText);
  const samples = [];
  for (const update of updates) {
    const start = performance.now();
    screen.write(update);
    variant.inspect(screen);
    samples.push(performance.now() - start);
  }
  screen.dispose?.();
  return samples;
}

async function timerDelay(variant) {
  const screen = new variant.Screen();
  const start = performance.now();
  const timer = new Promise(resolve => setTimeout(() => resolve(performance.now() - start), 1));
  screen.write(denseText);
  variant.inspect(screen);
  const delay = await timer;
  screen.dispose?.();
  return delay;
}

function memory(variant) {
  global.gc?.();
  const before = process.memoryUsage();
  const screens = Array.from({ length: 8 }, () => {
    const screen = new variant.Screen();
    screen.write(denseText);
    return screen;
  });
  global.gc?.();
  const after = process.memoryUsage();
  for (const screen of screens) screen.dispose?.();
  return { heapDeltaMiB: (after.heapUsed - before.heapUsed) / 1048576, rssDeltaMiB: (after.rss - before.rss) / 1048576 };
}

(async () => {
  const samples = Object.fromEntries(variants.map(variant => [variant.name, { ordinary: [], dense: [], timers: [] }]));
  for (const variant of variants) { ordinary(variant); dense(variant); }
  for (let round = 0; round < rounds; round++) {
    const order = round % 2 ? variants.slice().reverse() : variants;
    for (const variant of order) {
      const result = samples[variant.name];
      result.ordinary.push(ordinary(variant));
      result.dense.push(...dense(variant));
      result.timers.push(await timerDelay(variant));
    }
  }
  const results = Object.fromEntries(variants.map(variant => {
    const values = samples[variant.name];
    return [variant.name, {
      ordinaryMedianMs: percentile(values.ordinary, 0.5),
      denseP95Ms: percentile(values.dense, 0.95),
      oneMillisecondTimerP95Ms: percentile(values.timers, 0.95),
      eightScreens: memory(variant),
    }];
  }));
  console.log(JSON.stringify({ node: process.version, electron: process.versions.electron, rounds,
    ordinaryChunksPerRound: chunks.length * 300, denseUpdatesPerRound: updates.length,
    gcExposed: typeof global.gc === 'function', results }, null, 2));
  if (results.legacyTypeScript) {
    assert.ok(results.current.ordinaryMedianMs <= results.legacyTypeScript.ordinaryMedianMs * 1.1,
      'ordinary median exceeds 110% of the legacy TypeScript baseline');
    assert.ok(results.current.denseP95Ms <= results.legacyTypeScript.denseP95Ms,
      'dense p95 exceeds the legacy TypeScript baseline');
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
