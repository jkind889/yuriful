// Resolved by the browser test bundle only. Keeps the real wheel-gesture
// behaviour while letting wheel-latch specs shorten the latch window via
// `window.__wheelLatchMs`.
import { WHEEL_LATCH_MS as BASE_WHEEL_LATCH_MS, WheelLatch as BaseWheelLatch } from '../src/editor/wheelGesture.ts'
import type { WheelOwner } from '../src/editor/wheelGesture.ts'

export * from '../src/editor/wheelGesture.ts'

interface WheelLatchWindow {
  __wheelLatchMs?: number
}

function configuredWheelLatchMs(): number | undefined {
  if (typeof window === 'undefined') return undefined
  const ms = (window as unknown as WheelLatchWindow).__wheelLatchMs
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : undefined
}

export const WHEEL_LATCH_MS = configuredWheelLatchMs() ?? BASE_WHEEL_LATCH_MS

export class WheelLatch extends BaseWheelLatch {
  private readonly explicitLatchMs: number | undefined
  private delegate: BaseWheelLatch | null = null
  private delegateMs: number

  constructor(latchMs?: number) {
    const initialMs = latchMs ?? configuredWheelLatchMs() ?? BASE_WHEEL_LATCH_MS
    super(initialMs)
    this.explicitLatchMs = latchMs
    this.delegateMs = initialMs
  }

  private currentMs(): number {
    return this.explicitLatchMs ?? configuredWheelLatchMs() ?? BASE_WHEEL_LATCH_MS
  }

  override route(time: number, zoom: boolean, pick: () => WheelOwner): WheelOwner | 'zoom' {
    const ms = this.currentMs()
    if (ms !== this.delegateMs) {
      this.delegate = new BaseWheelLatch(ms)
      this.delegateMs = ms
    }
    return this.delegate ? this.delegate.route(time, zoom, pick) : super.route(time, zoom, pick)
  }

  override reset(): void {
    this.delegate?.reset()
    super.reset()
  }
}
