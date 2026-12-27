// Native accessibility APIs use INT_MIN for unavailable coordinates. Test
// before translation or rounding can turn the sentinel into a plausible point.
const axis = n => Number.isFinite(n) && n >= -0x7fffffff && n <= 0x7fffffff;
export const usablePoint = point => axis(point?.x) && axis(point?.y);

export function usableRectangle(position, size) {
  return usablePoint(position) && axis(size?.w) && axis(size?.h) && size.w > 0 && size.h > 0 &&
    axis(position.x + size.w / 2) && axis(position.y + size.h / 2);
}
