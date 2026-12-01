export function bindTourOrder(list, onMove) {
  const rows = [...list.children];
  let drag;
  let frame;

  function updateTarget() {
    const { top, bottom, left, right } = list.getBoundingClientRect();
    let insertion = -1;
    if (drag.x >= left && drag.x <= right && drag.y >= top - 20 && drag.y <= bottom + 20) {
      insertion = rows.findIndex((row) => {
        const { top, height } = row.getBoundingClientRect();
        return drag.y < top + height / 2;
      });
      if (insertion < 0) insertion = rows.length;
    }
    const target = insertion > drag.from ? insertion - 1 : insertion;
    if (drag.to === target) return;
    drag.marker?.removeAttribute('data-drop-edge');
    drag.marker = null;
    drag.to = target;
    if (target < 0 || target === drag.from) return;
    drag.marker = rows[insertion] || rows.at(-1);
    drag.marker.dataset.dropEdge = insertion === rows.length ? 'after' : 'before';
  }

  function scrollWhileDragging() {
    if (!list.isConnected) {
      drag = null;
      return;
    }
    const viewportHeight = window.innerHeight;
    const edge = Math.min(72, viewportHeight / 5);
    const lowerEdge = viewportHeight - edge;
    const { top, bottom, left, right } = list.getBoundingClientRect();
    if (drag.x >= left && drag.x <= right) {
      const distance = top < 0 && drag.y < edge ? drag.y - edge
        : bottom > viewportHeight ? Math.max(0, drag.y - lowerEdge) : 0;
      if (distance) window.scrollBy(0, Math.sign(distance) * Math.min(18, Math.ceil(Math.abs(distance) / 4)));
    }
    updateTarget();
    frame = window.requestAnimationFrame(scrollWhileDragging);
  }

  rows.forEach((row, index) => {
    const handle = row.querySelector('.tour-grip');
    handle.addEventListener('keydown', (event) => {
      if (drag || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      event.preventDefault();
      const target = index + (event.key === 'ArrowUp' ? -1 : 1);
      if (rows[target]) onMove(index, target);
    });
    handle.addEventListener('pointerdown', (event) => {
      if (drag || !event.isPrimary || event.button !== 0) return;
      handle.setPointerCapture(event.pointerId);
      drag = { pointer: event.pointerId, from: index, to: index, x: event.clientX, y: event.clientY,
        startY: event.clientY, moving: false, marker: null };
    });
  });

  list.addEventListener('pointermove', (event) => {
    if (drag?.pointer !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.moving || Math.abs(drag.y - drag.startY) < 5) return;
    drag.moving = true;
    rows[drag.from].classList.add('is-dragging');
    scrollWhileDragging();
  });

  function finish(event, commit) {
    if (drag?.pointer !== event.pointerId) return;
    if (commit && drag.moving) {
      drag.x = event.clientX;
      drag.y = event.clientY;
      updateTarget();
    }
    window.cancelAnimationFrame(frame);
    rows[drag.from].classList.remove('is-dragging');
    drag.marker?.removeAttribute('data-drop-edge');
    const { from, to, moving } = drag;
    drag = null;
    if (commit && moving && to >= 0 && to !== from) onMove(from, to);
  }

  list.addEventListener('pointerup', (event) => finish(event, true));
  list.addEventListener('pointercancel', (event) => finish(event, false));
  list.addEventListener('lostpointercapture', (event) => finish(event, false));
}
