import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyCameraError,
  cleanupScannerResources,
  detectTorchSupport,
  setTrackTorch,
  type MediaTrackLike,
  type VideoElementLike,
} from './cameraCleanup.ts';

test('detectTorchSupport returns false when device track has no torch capability', () => {
  const track: MediaTrackLike = {
    kind: 'video',
    readyState: 'live',
    stop: () => {},
    getCapabilities: () => ({ facingMode: ['user'] }),
  };

  assert.equal(detectTorchSupport(track), false);
  assert.equal(detectTorchSupport(null), false);
});

test('detectTorchSupport returns true when MediaStreamTrack reports torch: true', () => {
  const track: MediaTrackLike = {
    kind: 'video',
    readyState: 'live',
    stop: () => {},
    getCapabilities: () => ({ torch: true }),
  };

  assert.equal(detectTorchSupport(track), true);
});

test('cleanupScannerResources turns off torch BEFORE stopping tracks and clears video srcObject', async () => {
  const events: string[] = [];

  const track: MediaTrackLike = {
    kind: 'video',
    readyState: 'live',
    getCapabilities: () => ({ torch: true }),
    applyConstraints: async (constraints) => {
      const advanced = (constraints.advanced as Array<{ torch?: boolean }>) ?? [];
      events.push(`torch:${String(advanced[0]?.torch)}`);
    },
    stop: () => {
      events.push('track:stop');
    },
  };

  const stream = {
    getTracks: () => [track],
  };

  const videoEl: VideoElementLike = {
    srcObject: stream,
    pause: () => {
      events.push('video:pause');
    },
    removeAttribute: (name: string) => {
      events.push(`video:removeAttribute:${name}`);
    },
  };

  const scanner = {
    isScanning: true,
    stop: async () => {
      events.push('scanner:stop');
    },
    clear: () => {
      events.push('scanner:clear');
    },
  };

  await cleanupScannerResources({
    scanner,
    containerEl: {
      querySelectorAll: () => [videoEl],
    },
    activeStream: stream,
  });

  assert.equal(videoEl.srcObject, null);
  assert.ok(events.includes('torch:false'));
  assert.ok(events.includes('track:stop'));
  assert.ok(events.includes('scanner:stop'));
  assert.ok(events.includes('scanner:clear'));
  assert.ok(
    events.indexOf('torch:false') < events.indexOf('track:stop'),
    'Torch must be turned off BEFORE track.stop()'
  );
});

test('cleanupScannerResources still stops tracks and clears video srcObject even if scanner.stop throws', async () => {
  let trackStopped = false;
  const track: MediaTrackLike = {
    kind: 'video',
    readyState: 'live',
    stop: () => {
      trackStopped = true;
    },
  };
  const stream = { getTracks: () => [track] };
  const videoEl: VideoElementLike = {
    srcObject: stream,
    pause: () => {},
  };

  await cleanupScannerResources({
    scanner: {
      isScanning: true,
      stop: async () => {
        throw new Error('scanner already stopped');
      },
      clear: () => {},
    },
    containerEl: {
      querySelectorAll: () => [videoEl],
    },
  });

  assert.equal(trackStopped, true);
  assert.equal(videoEl.srcObject, null);
});

test('setTrackTorch returns false cleanly when applyConstraints throws', async () => {
  const track: MediaTrackLike = {
    kind: 'video',
    readyState: 'live',
    stop: () => {},
    applyConstraints: async () => {
      throw new Error('Torch unsupported');
    },
  };

  const ok = await setTrackTorch(track, true);
  assert.equal(ok, false);
});

test('classifyCameraError distinguishes permission denied, missing camera, busy camera, and insecure context', () => {
  assert.equal(
    classifyCameraError(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })),
    'permission_denied'
  );
  assert.equal(
    classifyCameraError(Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' })),
    'not_found'
  );
  assert.equal(
    classifyCameraError(Object.assign(new Error('Could not start video source'), { name: 'NotReadableError' })),
    'in_use'
  );
  assert.equal(
    classifyCameraError(new Error('Camera requires a secure context (HTTPS)')),
    'insecure_context'
  );
});
