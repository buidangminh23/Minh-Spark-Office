import test from 'node:test';
import assert from 'node:assert/strict';
import * as recorderModule from '../src/lib/slideRecorder';

const { PresentationRecorder, timelineToSlideSeconds } = recorderModule;

class FakeTrack {
  enabled = true;
  readyState = 'live';
  kind: string;
  constructor(kind: string) {
    this.kind = kind;
  }
  stop() {
    this.readyState = 'ended';
  }
  getSettings() {
    return { width: 640, height: 360, displaySurface: 'browser' };
  }
  addEventListener() {}
}

class FakeStream {
  tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = []) {
    this.tracks = [...tracks];
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === 'video');
  }
  addTrack(track: FakeTrack) {
    this.tracks.push(track);
  }
}

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported(mime: string) {
    return mime.startsWith('video/webm') || mime.startsWith('audio/webm');
  }
  state = 'inactive';
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(_stream: unknown, options: { mimeType?: string } = {}) {
    this.mimeType = options.mimeType ?? 'video/webm';
    FakeMediaRecorder.instances.push(this);
  }
  start() {
    this.state = 'recording';
  }
  pause() {
    this.state = 'paused';
  }
  resume() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(['data']) });
      this.onstop?.();
    });
  }
}

class FakeAudioContext {
  createMediaStreamDestination() {
    return { stream: new FakeStream([new FakeTrack('audio')]) };
  }
  createMediaStreamSource() {
    return { connect() {} };
  }
  close() {
    return Promise.resolve();
  }
}

const context = new Proxy({}, { get: (_target, key) => (key === 'canvas' ? { width: 10, height: 10 } : () => undefined), set: () => true });
Object.assign(globalThis, {
  MediaRecorder: FakeMediaRecorder,
  MediaStream: FakeStream,
  AudioContext: FakeAudioContext,
  window: { innerWidth: 800, innerHeight: 600 },
  document: {
    createElement: (tag: string) =>
      tag === 'canvas' ? { width: 0, height: 0, getContext: () => context, captureStream: () => new FakeStream([new FakeTrack('video')]) } : { play: () => Promise.resolve(), videoWidth: 0 },
  },
});

const setup = { cameraDeviceId: null, micDeviceId: '', captureScreen: false, captureSystemAudio: false, cameraShape: 'circle' as const, mirror: false, fps: 30 };

async function readyRecorder(narration = true) {
  FakeMediaRecorder.instances = [];
  const recorder = new PresentationRecorder(setup);
  recorder.enableNarration(narration);
  await recorder.acquire(new FakeStream([new FakeTrack('audio')]) as unknown as MediaStream);
  return recorder;
}

test('the slide shown before recording starts is the first timeline entry', async () => {
  const recorder = await readyRecorder();
  recorder.markSlide(3);
  recorder.start();
  recorder.markSlide(4);
  const result = await recorder.stop();
  assert.deepEqual(result?.slideTimeline.map((entry) => entry.slideIndex), [3, 4]);
  assert.equal(result?.slideTimeline[0].atMs, 0);
  assert.deepEqual(result?.narrations.map((entry) => entry.slideIndex).sort(), [3, 4]);
  assert.ok([...timelineToSlideSeconds(result!.slideTimeline, result!.durationMs).keys()].includes(3));
});

test('moving during the countdown credits the slide on screen when recording starts', async () => {
  const recorder = await readyRecorder();
  recorder.markSlide(0);
  recorder.markSlide(2);
  recorder.start();
  const result = await recorder.stop();
  assert.deepEqual(result?.slideTimeline.map((entry) => entry.slideIndex), [2]);
});

test('narration survives when the microphone disappears before the slide changes', async () => {
  const recorder = await readyRecorder();
  recorder.markSlide(1);
  recorder.start();
  const narration = FakeMediaRecorder.instances[1];
  narration.stop();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const result = await recorder.stop();
  assert.deepEqual(result?.narrations.map((entry) => entry.slideIndex), [1]);
});

test('a recorder disposed before its delayed start never starts', async () => {
  const recorder = await readyRecorder(false);
  recorder.markSlide(0);
  recorder.dispose();
  recorder.start();
  assert.equal(recorder.isRecording, false);
  assert.equal(FakeMediaRecorder.instances.length, 0);
});

test('a revisited slide keeps only its longest narration', () => {
  const blob = (size: number) => new Blob(['x'.repeat(size)]);
  const kept = recorderModule.longestNarrations([
    { slideIndex: 0, blob: blob(5) },
    { slideIndex: 1, blob: blob(9) },
    { slideIndex: 0, blob: blob(7) },
  ]);
  assert.deepEqual(kept.map((entry) => [entry.slideIndex, entry.blob.size]), [[0, 7], [1, 9]]);
});

test('recording file extension follows the container that was recorded', () => {
  assert.equal(recorderModule.extensionForMime('video/mp4;codecs=avc1'), 'mp4');
  assert.equal(recorderModule.extensionForMime('video/webm;codecs=vp9'), 'webm');
  assert.equal(recorderModule.extensionForMime(''), 'webm');
});

test('a saved device that is gone falls back to the default, a missing kind is switched off', () => {
  const devices = [{ deviceId: 'a', label: 'A' }];
  assert.equal(recorderModule.resolveDeviceChoice(null, devices), null);
  assert.equal(recorderModule.resolveDeviceChoice('', []), null);
  assert.equal(recorderModule.resolveDeviceChoice('gone', devices), '');
  assert.equal(recorderModule.resolveDeviceChoice('a', devices), 'a');
  assert.equal(recorderModule.resolveDeviceChoice('', devices), '');
});

test('media errors are described by their cause', () => {
  const named = (name: string) => Object.assign(new Error('x'), { name });
  assert.equal(recorderModule.mediaErrorText(named('NotFoundError'), 'mặc định'), 'Không tìm thấy camera hoặc micro.');
  assert.equal(recorderModule.mediaErrorText(named('OverconstrainedError'), 'mặc định'), 'Không tìm thấy camera hoặc micro.');
  assert.equal(recorderModule.mediaErrorText(named('NotAllowedError'), 'mặc định'), 'mặc định');
});
