// The closest viewport that contains the frame. If the frame is taller than
// the screen, expose as much as fits without scrolling past text already shown.
export function revealDelta(top: number, bottom: number, screenTop: number, screenBottom: number, writingRoom = 0) {
  if (writingRoom > 0) {
    bottom += writingRoom;
    // If both ends cannot fit, keep the end of the reply and the caret.
    if (bottom - top > screenBottom - screenTop) return bottom - screenBottom;
  }
  const a = top - screenTop, b = bottom - screenBottom;
  return a > 0 && b > 0 ? Math.min(a, b) : a < 0 && b < 0 ? Math.max(a, b) : 0;
}
