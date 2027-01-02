/**
 * Where a chart tooltip goes so it is always fully visible.
 *
 * The tooltip is attached to <body> (so no card or chart container can clip
 * it); this picks its top-left corner, in chart coordinates, from the pointed
 * data point:
 *  - like ECharts' default: to the right of and below the point, `gap` away;
 *  - flipped to the left / above when that side would leave the viewport;
 *  - if neither side fits (a narrow phone), centred on the point and clamped
 *    inside the viewport with `margin` to spare.
 */
export interface TooltipPlacementInput {
  /** Pointer / data point, relative to the chart's top-left corner. */
  point: readonly [number, number];
  /** Tooltip box size. */
  size: readonly [number, number];
  /** Chart's top-left corner in the viewport (getBoundingClientRect). */
  chartOffset: readonly [number, number];
  /** Viewport size (innerWidth, innerHeight). */
  viewport: readonly [number, number];
  gap?: number;
  margin?: number;
}

export function tooltipPosition(input: TooltipPlacementInput): [number, number] {
  const gap = input.gap ?? 20;
  const margin = input.margin ?? 8;

  return [
    placeAxis(input.point[0], input.size[0], input.chartOffset[0], input.viewport[0], gap, margin),
    placeAxis(input.point[1], input.size[1], input.chartOffset[1], input.viewport[1], gap, margin),
  ];
}

/** One axis: after (right/below), else before (left/above), else centred and clamped. */
function placeAxis(point: number, size: number, offset: number, viewport: number, gap: number, margin: number): number {
  // Allowed range for the tooltip's start, in chart coordinates.
  const min = margin - offset;
  const max = viewport - margin - offset - size;

  const after = point + gap;
  if (after <= max) return Math.max(after, min);

  const before = point - gap - size;
  if (before >= min) return before;

  // Wider/taller than the space on either side: keep it on screen.
  if (max < min) return min;
  return Math.min(Math.max(point - size / 2, min), max);
}
