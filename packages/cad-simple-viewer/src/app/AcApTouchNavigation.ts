/** Touch gestures used while the 3D orbit view is active. */
export interface AcApTouchNavigation3d {
  /** One-finger navigation. */
  oneFinger: 'rotate' | 'pan'
  /** Two-finger pinch with either panning or rotation. */
  twoFinger: 'dolly-pan' | 'dolly-rotate'
}

/** An invalid 3D touch navigation configuration. */
export class AcApTouchNavigationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AcApTouchNavigationError'
  }
}

/** Returns the default 3D touch gestures. */
export function acapDefaultTouchNavigation3d(): AcApTouchNavigation3d {
  return { oneFinger: 'rotate', twoFinger: 'dolly-pan' }
}

/** Validates and copies the two independent 3D touch gestures. */
export function acapResolveTouchNavigation3d(
  input: unknown
): AcApTouchNavigation3d {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new AcApTouchNavigationError('Expected 3D touch navigation settings')
  }
  const value = input as Record<string, unknown>
  if (
    Object.keys(value).some(
      key => key !== 'oneFinger' && key !== 'twoFinger'
    ) ||
    (value.oneFinger !== 'rotate' && value.oneFinger !== 'pan') ||
    (value.twoFinger !== 'dolly-pan' && value.twoFinger !== 'dolly-rotate')
  ) {
    throw new AcApTouchNavigationError('Invalid 3D touch navigation settings')
  }
  return { oneFinger: value.oneFinger, twoFinger: value.twoFinger }
}
