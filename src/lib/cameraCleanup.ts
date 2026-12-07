export interface TorchFeatureLike {
  isSupported?: () => boolean;
  apply?: (value: boolean) => Promise<void>;
}

export interface Html5ScannerLike {
  isScanning?: boolean;
  stop?: () => Promise<void>;
  clear?: () => void;
  getRunningTrackCameraCapabilities?: () => {
    torchFeature?: () => TorchFeatureLike | null | undefined;
  } | null;
}

export interface MediaTrackLike {
  kind?: string;
  readyState?: string;
  stop: () => void;
  getCapabilities?: () => object;
  applyConstraints?: (constraints: Record<string, unknown>) => Promise<void>;
}

export interface MediaStreamLike {
  getTracks: () => MediaTrackLike[];
  getVideoTracks?: () => MediaTrackLike[];
}

export interface VideoElementLike {
  srcObject: unknown;
  pause?: () => void;
  removeAttribute?: (name: string) => void;
}

export interface ContainerLike {
  querySelectorAll: (selector: string) => Iterable<VideoElementLike>;
}

function isMediaStreamLike(value: unknown): value is MediaStreamLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as MediaStreamLike).getTracks === 'function'
  );
}

/**
 * Inspects real device/browser capabilities on the active video MediaStreamTrack
 * (and html5-qrcode's torch feature if exposed). Never fakes support.
 */
export function detectTorchSupport(
  track: MediaTrackLike | null,
  scanner?: Html5ScannerLike | null
): boolean {
  try {
    const torchFeature = scanner?.getRunningTrackCameraCapabilities?.()?.torchFeature?.();
    if (torchFeature && typeof torchFeature.isSupported === 'function') {
      if (torchFeature.isSupported()) {
        return true;
      }
    }
  } catch {
    // Fall through to standard MediaStreamTrack capability inspection
  }

  if (!track || typeof track.getCapabilities !== 'function') {
    return false;
  }

  try {
    const caps = track.getCapabilities() as { torch?: unknown } | null | undefined;
    return Boolean(caps && 'torch' in caps && caps.torch);
  } catch {
    return false;
  }
}

/**
 * Applies a torch state (ON/OFF) to the active camera track.
 * Returns true if the constraint was applied cleanly, false otherwise.
 */
export async function setTrackTorch(
  track: MediaTrackLike | null,
  enabled: boolean,
  scanner?: Html5ScannerLike | null
): Promise<boolean> {
  if (track && typeof track.applyConstraints === 'function') {
    try {
      await track.applyConstraints({
        advanced: [{ torch: enabled }],
      });
      return true;
    } catch {
      // Try html5-qrcode torch feature wrapper as fallback
    }
  }

  try {
    const torchFeature = scanner?.getRunningTrackCameraCapabilities?.()?.torchFeature?.();
    if (
      torchFeature &&
      typeof torchFeature.isSupported === 'function' &&
      torchFeature.isSupported() &&
      typeof torchFeature.apply === 'function'
    ) {
      await torchFeature.apply(enabled);
      return true;
    }
  } catch {
    // Torch constraint unsupported or rejected by device
  }

  return false;
}

/**
 * Collects every active video/audio MediaStreamTrack from the scanner container
 * and optional stream reference, turns off torch when supported, stops html5-qrcode,
 * stops every MediaStreamTrack, and clears video.srcObject to guarantee zero leaks.
 */
export async function cleanupScannerResources(params: {
  scanner: Html5ScannerLike | null;
  containerEl: ContainerLike | null;
  activeStream?: MediaStreamLike | null;
}): Promise<void> {
  const { scanner, containerEl, activeStream } = params;
  const videoElements: VideoElementLike[] = [];
  const tracks = new Set<MediaTrackLike>();

  if (activeStream && isMediaStreamLike(activeStream)) {
    for (const track of activeStream.getTracks()) {
      tracks.add(track);
    }
  }

  if (containerEl) {
    try {
      for (const videoEl of containerEl.querySelectorAll('video')) {
        videoElements.push(videoEl);
        if (isMediaStreamLike(videoEl.srcObject)) {
          for (const track of videoEl.srcObject.getTracks()) {
            tracks.add(track);
          }
        }
      }
    } catch {
      // ignore DOM query errors during teardown
    }
  }

  // 1. Explicitly turn off torch BEFORE stopping tracks whenever supported
  for (const track of tracks) {
    if (track.readyState !== 'ended' && detectTorchSupport(track, null)) {
      await setTrackTorch(track, false, null);
    }
  }

  try {
    const torchFeature = scanner?.getRunningTrackCameraCapabilities?.()?.torchFeature?.();
    if (
      torchFeature &&
      typeof torchFeature.isSupported === 'function' &&
      torchFeature.isSupported() &&
      typeof torchFeature.apply === 'function'
    ) {
      await torchFeature.apply(false);
    }
  } catch {
    // ignore torch turn-off errors during cleanup
  }

  // 2. Stop html5-qrcode scanner instance if active
  if (scanner) {
    try {
      const shouldStop =
        typeof scanner.isScanning === 'boolean' ? scanner.isScanning : true;
      if (shouldStop && typeof scanner.stop === 'function') {
        await scanner.stop();
      }
    } catch {
      // ignore stop error if stream already halted or never started
    }

    try {
      scanner.clear?.();
    } catch {
      // ignore clear error if container already unmounted
    }
  }

  // 3. Re-collect any tracks still attached to video elements & force-stop every track
  for (const videoEl of videoElements) {
    if (isMediaStreamLike(videoEl.srcObject)) {
      for (const track of videoEl.srcObject.getTracks()) {
        tracks.add(track);
      }
    }
  }

  for (const track of tracks) {
    try {
      track.stop();
    } catch {
      // ignore individual track stop errors
    }
  }

  // 4. Clear every video element srcObject
  for (const videoEl of videoElements) {
    try {
      videoEl.pause?.();
      videoEl.srcObject = null;
      videoEl.removeAttribute?.('src');
    } catch {
      // ignore video cleanup errors
    }
  }
}

/**
 * Classifies browser getUserMedia / camera startup errors into user-friendly
 * categories so permission denials, missing cameras, busy devices, and insecure
 * HTTP contexts show clear guidance.
 */
export function classifyCameraError(err: unknown):
  | 'insecure_context'
  | 'permission_denied'
  | 'not_found'
  | 'in_use'
  | 'generic' {
  const name =
    typeof err === 'object' && err !== null && 'name' in err
      ? String((err as { name?: unknown }).name)
      : '';
  const message =
    typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message?: unknown }).message)
      : String(err ?? '');
  const combined = `${name} ${message}`.toLowerCase();

  if (
    combined.includes('secure context') ||
    combined.includes('https') ||
    combined.includes('mediadevices')
  ) {
    return 'insecure_context';
  }
  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    combined.includes('permission denied') ||
    combined.includes('notallowederror')
  ) {
    return 'permission_denied';
  }
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    combined.includes('notfounderror') ||
    combined.includes('requested device not found')
  ) {
    return 'not_found';
  }
  if (
    name === 'NotReadableError' ||
    name === 'TrackStartError' ||
    combined.includes('notreadableerror') ||
    combined.includes('could not start video source')
  ) {
    return 'in_use';
  }
  return 'generic';
}
