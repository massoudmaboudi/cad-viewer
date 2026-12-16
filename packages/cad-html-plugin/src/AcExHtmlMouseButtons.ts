import type {
  AcApMouseBindingMode,
  AcApMouseBindings,
  AcApMouseButton
} from '@mlightcad/cad-simple-viewer'
import { MOUSE } from 'three'

const CONTROL_BUTTONS: Record<AcApMouseButton, 'LEFT' | 'MIDDLE' | 'RIGHT'> = {
  left: 'LEFT',
  middle: 'MIDDLE',
  right: 'RIGHT'
}

const BUTTONS: AcApMouseButton[] = ['left', 'middle', 'right']

/**
 * Maps the active CAD bindings to OrbitControls, allowing the pan tool to
 * temporarily use the selection button without changing the saved bindings.
 */
export function acexHtmlMouseButtons(
  bindings: AcApMouseBindings,
  mode: AcApMouseBindingMode,
  selectionPans: boolean
): Partial<Record<'LEFT' | 'MIDDLE' | 'RIGHT', MOUSE>> {
  const active = bindings[mode]
  const result: Partial<Record<'LEFT' | 'MIDDLE' | 'RIGHT', MOUSE>> = {
    [CONTROL_BUTTONS[active.pan]]: MOUSE.PAN
  }
  if ('orbit' in active) {
    result[CONTROL_BUTTONS[active.orbit]] = MOUSE.ROTATE
  }
  if (active.zoom != null) {
    result[CONTROL_BUTTONS[active.zoom]] = MOUSE.DOLLY
  }
  if (selectionPans) {
    result[CONTROL_BUTTONS[active.select]] = MOUSE.PAN
  }
  return result
}

/**
 * Like {@link acexHtmlMouseButtons}, but restores pan on a shared zoom/pan
 * button when modifiers request temporary orbit (OrbitControls Shift-swap).
 */
export function acexHtmlMouseButtonsForPointer(
  bindings: AcApMouseBindings,
  mode: AcApMouseBindingMode,
  selectionPans: boolean,
  event: Pick<MouseEvent, 'button' | 'shiftKey' | 'ctrlKey' | 'metaKey'>
): Partial<Record<'LEFT' | 'MIDDLE' | 'RIGHT', MOUSE>> {
  const result = acexHtmlMouseButtons(bindings, mode, selectionPans)
  const active = bindings[mode]
  const swapped = event.ctrlKey || event.metaKey || event.shiftKey
  // Match acapResolveMouseNavigation: modifiers on a shared zoom/pan button
  // mean temporary orbit, so restore PAN for OrbitControls' Shift-swap.
  if (
    swapped &&
    active.zoom != null &&
    active.zoom === active.pan &&
    BUTTONS[event.button] === active.pan
  ) {
    result[CONTROL_BUTTONS[active.pan]] = MOUSE.PAN
  }
  return result
}
