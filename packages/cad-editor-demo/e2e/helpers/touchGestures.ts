import type { CDPSession } from '@playwright/test'

type TouchPoint = { x: number; y: number; id: number }

export async function dispatchTouchGesture(
  cdp: CDPSession,
  start: TouchPoint[],
  end: TouchPoint[]
) {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: start
  })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: end
  })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: []
  })
}
