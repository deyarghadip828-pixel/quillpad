/**
 * QuillPad Palm Rejection Engine
 *
 * Multi-layer protection against accidental palm/wrist marks while writing with a stylus:
 * 1. Explicit modes: 'auto' (Smart Auto), 'pen-only' (Strict Pen-Only), 'all' (Allow Touch + Pen)
 * 2. Active-pen lock: while a stylus nib is down, all other pointers are ignored
 * 3. Hover-proximity shield: ignores touch right after the stylus hovers near the glass
 * 4. Post-stroke cooldown: ignores lingering palm lift for a configurable window after pen-up
 * 5. Contact-area heuristic: rejects broad palm/wrist touch events (width/height >= threshold)
 * 6. Retroactive cancellation: if a touch accidentally started a stroke and a pen arrives
 *    within 300ms (classic palm-before-nib race), the stray touch stroke is rolled back cleanly
 * 7. Hardware button/eraser detection: recognizes stylus eraser tail and barrel button
 * 8. Multi-touch gesture routing: safely allows 2-finger pinch zoom/pan & 2/3-finger tap undo/redo
 */

export class PalmRejectionEngine {
  constructor(options = {}) {
    this.mode = options.mode || 'auto'; // 'auto' | 'pen-only' | 'all'
    this.palmThresholdPx = Number(options.palmThresholdPx) || 32;
    this.cooldownMs = Number(options.cooldownMs) || 420;
    this.proximityWindowMs = Number(options.proximityWindowMs) || 850;
    this.allowMouseInPenOnly = options.allowMouseInPenOnly !== false;
    this.allowPinchGestures = options.allowPinchGestures !== false;
    this.allowTapUndoRedo = options.allowTapUndoRedo !== false;
    this.showPalmGhosts = options.showPalmGhosts !== false;

    this.stylusDetected = false;
    this.activePenId = null;
    this.activeDrawPointer = null; // { id, type, startedAt }
    this.lastPenSeenAt = 0;
    this.lastPenHoverAt = 0;
    this.lastPenUpAt = 0;
    this.rejectedCount = 0;
    this.lastRejectionReason = '';

    // Track active touch contacts for gesture & palm classification
    this.activeTouches = new Map(); // pointerId -> { id, startX, startY, x, y, width, height, startedAt, moved, isPalm }
    this.gestureActive = false;
    this.tapCandidateMaxCount = 0;
    this.tapCandidateStart = 0;
    this.tapMovedTooFar = false;

    // Live telemetry snapshot for calibration UI
    this.telemetry = {
      pointerType: '—',
      pressure: 0,
      tiltX: 0,
      tiltY: 0,
      width: 0,
      height: 0,
      buttons: 0,
      eraserTip: false,
    };

    this.onChange = options.onChange || (() => {});
    this.onPalmRejected = options.onPalmRejected || (() => {});
  }

  updateConfig(partial) {
    Object.assign(this, partial);
    this.onChange(this.getStatus());
  }

  resetStylusDetection() {
    this.stylusDetected = false;
    this.lastPenSeenAt = 0;
    this.lastPenHoverAt = 0;
    this.lastPenUpAt = 0;
    this.activePenId = null;
    this.onChange(this.getStatus());
  }

  resetRejectedCount() {
    this.rejectedCount = 0;
    this.lastRejectionReason = '';
    this.onChange(this.getStatus());
  }

  isStylusEraser(e) {
    if (e.pointerType !== 'pen') return false;
    // button === 5 or buttons bit 32 = inverted eraser end; buttons bit 2 = side barrel button
    return e.button === 5 || (e.buttons & 32) !== 0 || (e.buttons & 2) !== 0;
  }

  isBroadContact(e) {
    const w = e.width || 0;
    const h = e.height || 0;
    // Note: some browsers report 1x1 default for touch without radius metadata
    if (w <= 2 && h <= 2) return false;
    return Math.max(w, h) >= this.palmThresholdPx;
  }

  isWithinPenShield(now) {
    if (this.activePenId !== null) return true;
    if (this.lastPenUpAt && now - this.lastPenUpAt < this.cooldownMs) return true;
    if (this.lastPenHoverAt && now - this.lastPenHoverAt < this.proximityWindowMs) return true;
    return false;
  }

  recordTelemetry(e) {
    this.telemetry.pointerType = e.pointerType || 'unknown';
    this.telemetry.pressure = typeof e.pressure === 'number' ? e.pressure : 0;
    this.telemetry.tiltX = Math.round(e.tiltX || 0);
    this.telemetry.tiltY = Math.round(e.tiltY || 0);
    this.telemetry.width = Math.round((e.width || 0) * 10) / 10;
    this.telemetry.height = Math.round((e.height || 0) * 10) / 10;
    this.telemetry.buttons = e.buttons || 0;
    this.telemetry.eraserTip = this.isStylusEraser(e);
  }

  reject(e, reason) {
    this.rejectedCount += 1;
    this.lastRejectionReason = reason;
    this.onPalmRejected({
      clientX: e.clientX,
      clientY: e.clientY,
      width: e.width || 36,
      height: e.height || 36,
      reason,
      count: this.rejectedCount,
    });
    this.onChange(this.getStatus());
  }

  /**
   * Call on pointermove even when not drawing to catch stylus hover proximity.
   */
  observeHover(e) {
    this.recordTelemetry(e);
    if (e.pointerType === 'pen') {
      const now = performance.now();
      const wasDetected = this.stylusDetected;
      this.stylusDetected = true;
      this.lastPenSeenAt = now;
      this.lastPenHoverAt = now;
      if (!wasDetected) this.onChange(this.getStatus());
    }
  }

  /**
   * Decide how to handle a pointerdown event.
   * Returns one of:
   * - { action: 'draw', eraserOverride: boolean, cancelActivePointerId?: number }
   * - { action: 'gesture-start' | 'gesture-add' }
   * - { action: 'reject', reason: string }
   */
  classifyDown(e) {
    const now = performance.now();
    this.recordTelemetry(e);

    // 1. Stylus (pen) always wins highest priority
    if (e.pointerType === 'pen') {
      const wasDetected = this.stylusDetected;
      this.stylusDetected = true;
      this.lastPenSeenAt = now;
      this.lastPenHoverAt = now;

      let cancelActivePointerId = null;
      // Retroactively cancel a stray touch stroke that started right before the pen hit
      if (
        this.activeDrawPointer &&
        this.activeDrawPointer.type === 'touch' &&
        now - this.activeDrawPointer.startedAt < 450
      ) {
        cancelActivePointerId = this.activeDrawPointer.id;
        this.activeTouches.delete(cancelActivePointerId);
        this.reject(
          { clientX: e.clientX, clientY: e.clientY, width: 42, height: 42 },
          'palm-before-pen'
        );
      }

      this.activePenId = e.pointerId;
      this.activeDrawPointer = {
        id: e.pointerId,
        type: 'pen',
        startedAt: now,
      };
      this.gestureActive = false;

      if (!wasDetected) this.onChange(this.getStatus());

      return {
        action: 'draw',
        eraserOverride: this.isStylusEraser(e),
        cancelActivePointerId,
      };
    }

    // 2. While a pen tip is down, strictly reject every other contact
    if (this.activePenId !== null) {
      if (e.pointerType === 'touch') {
        this.reject(e, 'active-pen-lock');
      }
      return { action: 'reject', reason: 'active-pen-lock' };
    }

    // 3. Mouse handling
    if (e.pointerType === 'mouse') {
      if (this.mode === 'pen-only' && !this.allowMouseInPenOnly) {
        return { action: 'reject', reason: 'pen-only-mouse' };
      }
      this.activeDrawPointer = { id: e.pointerId, type: 'mouse', startedAt: now };
      return {
        action: 'draw',
        eraserOverride: (e.buttons & 2) !== 0 && e.button === 2,
      };
    }

    // 4. Touch handling
    if (e.pointerType === 'touch') {
      const broad = this.isBroadContact(e);
      const inShield = this.isWithinPenShield(now);

      // Always track touch contacts unless clearly a huge resting palm blob
      const touchRecord = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        x: e.clientX,
        y: e.clientY,
        width: e.width || 0,
        height: e.height || 0,
        startedAt: now,
        moved: false,
        isPalm: broad,
      };

      // Reject broad palm immediately during auto or pen-only modes
      if (broad && this.mode !== 'all') {
        this.reject(e, 'broad-contact');
        return { action: 'reject', reason: 'broad-contact' };
      }

      // Track non-palm touches for multi-finger pinch zoom / tap undo
      this.activeTouches.set(e.pointerId, touchRecord);
      const touchCount = this.activeTouches.size;

      // Update multi-tap detector state
      if (touchCount === 1) {
        this.tapCandidateMaxCount = 1;
        this.tapCandidateStart = now;
        this.tapMovedTooFar = false;
      } else {
        this.tapCandidateMaxCount = Math.max(this.tapCandidateMaxCount, touchCount);
      }

      // Two-or-more finger touch => pinch/pan gesture (if allowed and not in immediate pen shield)
      if (touchCount >= 2 && this.allowPinchGestures && !this.activePenId) {
        if (this.lastPenUpAt && now - this.lastPenUpAt < Math.min(this.cooldownMs, 260)) {
          this.activeTouches.delete(e.pointerId);
          this.reject(e, 'post-stroke-cooldown');
          return { action: 'reject', reason: 'post-stroke-cooldown' };
        }
        const cancelActivePointerId =
          this.activeDrawPointer && this.activeDrawPointer.type === 'touch'
            ? this.activeDrawPointer.id
            : null;
        this.activeDrawPointer = null;
        this.gestureActive = true;
        return { action: 'gesture', touchCount, cancelActivePointerId };
      }

      // Single touch decision depends on mode & shield
      if (this.mode === 'pen-only') {
        this.reject(e, 'pen-only-mode');
        return { action: 'reject', reason: 'pen-only-mode' };
      }

      if (this.mode === 'auto' && (this.stylusDetected || inShield)) {
        this.reject(e, this.stylusDetected ? 'stylus-latched' : 'hover-cooldown');
        return { action: 'reject', reason: this.stylusDetected ? 'stylus-latched' : 'hover-cooldown' };
      }

      if (this.mode === 'all' && inShield) {
        this.reject(e, 'hover-cooldown');
        return { action: 'reject', reason: 'hover-cooldown' };
      }

      this.activeDrawPointer = { id: e.pointerId, type: 'touch', startedAt: now };
      return { action: 'draw', eraserOverride: false };
    }

    return { action: 'reject', reason: 'unknown-pointer' };
  }

  trackMove(e) {
    this.recordTelemetry(e);
    if (e.pointerType === 'pen') {
      const now = performance.now();
      this.lastPenSeenAt = now;
      if (e.buttons === 0) this.lastPenHoverAt = now;
      return;
    }

    if (e.pointerType === 'touch') {
      const rec = this.activeTouches.get(e.pointerId);
      if (rec) {
        rec.x = e.clientX;
        rec.y = e.clientY;
        const dist = Math.hypot(rec.x - rec.startX, rec.y - rec.startY);
        if (dist > 14) {
          rec.moved = true;
          this.tapMovedTooFar = true;
        }
        // Dynamic palm promotion: if a touch grows into a broad palm contact mid-stroke
        if (this.mode !== 'all' && this.isBroadContact(e) && !rec.isPalm) {
          rec.isPalm = true;
          if (this.activeDrawPointer?.id === e.pointerId) {
            this.reject(e, 'palm-expanded');
            return { promoteToPalm: true, cancelPointerId: e.pointerId };
          }
        }
      }
    }
    return null;
  }

  /**
   * Release pointer state. May return { tapGesture: 'undo' | 'redo' } if a clean
   * 2-finger or 3-finger tap just completed.
   */
  handleUp(e) {
    const now = performance.now();
    let tapGesture = null;

    if (e.pointerType === 'pen') {
      if (this.activePenId === e.pointerId) {
        this.activePenId = null;
      }
      this.lastPenUpAt = now;
      this.lastPenSeenAt = now;
    }

    if (this.activeDrawPointer?.id === e.pointerId) {
      this.activeDrawPointer = null;
    }

    if (e.pointerType === 'touch') {
      this.activeTouches.delete(e.pointerId);
      if (this.activeTouches.size === 0) {
        const duration = now - this.tapCandidateStart;
        if (
          this.allowTapUndoRedo &&
          !this.tapMovedTooFar &&
          duration < 320 &&
          this.mode !== 'pen-only'
        ) {
          if (this.tapCandidateMaxCount === 2) tapGesture = 'undo';
          else if (this.tapCandidateMaxCount === 3) tapGesture = 'redo';
        }
        this.gestureActive = false;
        this.tapCandidateMaxCount = 0;
        this.tapMovedTooFar = false;
      }
    }

    return { tapGesture };
  }

  getActiveTouches() {
    return Array.from(this.activeTouches.values());
  }

  getStatus() {
    const now = performance.now();
    const shieldActive =
      this.mode === 'pen-only' ||
      (this.mode === 'auto' && this.stylusDetected) ||
      this.isWithinPenShield(now);

    let label = 'Auto Ready';
    if (this.mode === 'pen-only') label = 'Pen Only';
    else if (this.mode === 'all') label = 'Touch + Pen';
    else if (this.stylusDetected) label = 'Palm Locked';

    return {
      mode: this.mode,
      label,
      shieldActive,
      stylusDetected: this.stylusDetected,
      rejectedCount: this.rejectedCount,
      lastRejectionReason: this.lastRejectionReason,
      palmThresholdPx: this.palmThresholdPx,
      cooldownMs: this.cooldownMs,
      allowPinchGestures: this.allowPinchGestures,
      allowTapUndoRedo: this.allowTapUndoRedo,
      allowMouseInPenOnly: this.allowMouseInPenOnly,
      showPalmGhosts: this.showPalmGhosts,
      telemetry: { ...this.telemetry },
    };
  }
}
