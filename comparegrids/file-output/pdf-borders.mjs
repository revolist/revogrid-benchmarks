function interval(map, coordinate, start, end) {
  let spans = map.get(coordinate);
  if (!spans) {
    spans = [];
    map.set(coordinate, spans);
  }
  const last = spans.at(-1);
  if (last && start <= last[1] && end >= last[0]) {
    last[0] = Math.min(last[0], start);
    last[1] = Math.max(last[1], end);
  } else {
    spans.push([start, end]);
  }
}

/** Union shared cell edges per page, preserving gaps created by merged cells. */
export function createBorderBatch(document, enabled = true) {
  const horizontal = new Map(),
    vertical = new Map();
  const stats = { rectangles: 0, emittedSegments: 0, pages: 0 };
  function rect(x, y, width, height) {
    stats.rectangles++;
    if (!enabled) {
      document.lineWidth(0.25).rect(x, y, width, height).stroke('#cbd5e1');
      return;
    }
    interval(horizontal, y, x, x + width);
    interval(horizontal, y + height, x, x + width);
    interval(vertical, x, y, y + height);
    interval(vertical, x + width, y, y + height);
  }
  function draw(map, horizontalDirection) {
    const segment = (fixed, first, last) => {
      if (horizontalDirection) {
        document.moveTo(first, fixed).lineTo(last, fixed);
      } else {
        document.moveTo(fixed, first).lineTo(fixed, last);
      }
      stats.emittedSegments++;
    };
    for (const [coordinate, spans] of map) {
      spans.sort((a, b) => a[0] - b[0]);
      let [first, last] = spans[0];
      for (let index = 1; index < spans.length; index++) {
        const [start, end] = spans[index];
        if (start <= last) {
          last = Math.max(last, end);
        } else {
          segment(coordinate, first, last);
          first = start;
          last = end;
        }
      }
      segment(coordinate, first, last);
    }
    map.clear();
  }
  function flush() {
    if (!enabled || (!horizontal.size && !vertical.size)) {
      return;
    }
    document.lineWidth(0.25).strokeColor('#cbd5e1');
    draw(horizontal, true);
    draw(vertical, false);
    document.stroke();
    stats.pages++;
  }
  return { rect, flush, stats };
}
