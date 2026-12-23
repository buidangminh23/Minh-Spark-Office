import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { playTransitionSound, startPresentationBgm, stopLoopingTransitionSound, stopPresentationBgm } from '../src/lib/slideAudio';

interface FakeNode {
  connect: () => void;
  start: () => void;
  stop: () => void;
  onended: (() => void) | null;
  type: string;
  frequency: { setValueAtTime: () => void; exponentialRampToValueAtTime: () => void; linearRampToValueAtTime: () => void };
  gain: { setValueAtTime: () => void; exponentialRampToValueAtTime: () => void; linearRampToValueAtTime: () => void };
}

let created: FakeNode[] = [];
let stops = 0;

function param() {
  return { setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} };
}

class FakeContext {
  currentTime = 0;
  state = 'running';
  destination = {};
  resume() {}
  createOscillator() {
    const node: FakeNode = { connect() {}, start() {}, stop() { stops++; }, onended: null, type: '', frequency: param(), gain: param() };
    created.push(node);
    return node;
  }
  createGain() {
    return { connect() {}, gain: param() };
  }
  createBiquadFilter() {
    return { connect() {}, type: '', frequency: param(), Q: param() };
  }
  createBufferSource() {
    return { connect() {}, start() {}, stop() { stops++; }, buffer: null };
  }
  createBuffer() {
    return { getChannelData: () => new Float32Array(16) };
  }
  get sampleRate() {
    return 44100;
  }
}

beforeEach(() => {
  created = [];
  stops = 0;
  (globalThis as unknown as { window: unknown }).window = { AudioContext: FakeContext };
});

afterEach(() => {
  stopLoopingTransitionSound();
  stopPresentationBgm();
});

test('a looping transition sound repeats until stopped', async () => {
  playTransitionSound('click', true);
  const first = created.length;
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.ok(created.length > first);
  stopLoopingTransitionSound();
  const frozen = created.length;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(created.length, frozen);
});

test('a non looping transition sound plays once', async () => {
  playTransitionSound('click', false);
  const once = created.length;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(created.length, once);
});

test('changing slide without a loop stops the previous loop', async () => {
  playTransitionSound('click', true);
  playTransitionSound('click', false);
  const once = created.length;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(created.length, once);
});

test('an animation sound does not cancel the slide loop', async () => {
  playTransitionSound('click', true);
  playTransitionSound('chime');
  const before = created.length;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(created.length > before);
});

test('ended background oscillators are released', () => {
  startPresentationBgm();
  const notes = created.slice();
  assert.equal(notes.length, 4);
  notes.forEach((node) => node.onended?.());
  stops = 0;
  stopPresentationBgm();
  assert.equal(stops, 0);
});
