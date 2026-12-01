(function (global) {
  'use strict';

  /**
   * ViewUtils — small DOM/view helpers shared by the public archive and
   * gallery scripts (poster-stack, gallery, placard-zoom, main).
   * Every helper reproduces the exact inline code it replaced.
   */

  /** Two-digit, zero-padded counter text: 3 → "03". */
  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  /** The wheel delta on the dominant axis (horizontal wins only when strictly larger). */
  function dominantWheelDelta(event) {
    return Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  }

  /**
   * Appends one <span class="{className}"> per exhibition title line to
   * `container`, separated by single spaces. Does not clear the container.
   */
  function appendTitleLines(container, lines, className) {
    lines.forEach((line, index) => {
      const span = document.createElement('span');
      span.className = className;
      span.textContent = line;
      if (index) container.append(' ');
      container.append(span);
    });
  }

  /**
   * Runs `callback` once web fonts finish loading, but only when they are
   * still pending now. Does nothing when fonts are already loaded.
   */
  function whenFontsPending(callback) {
    if (document.fonts && document.fonts.status !== 'loaded') {
      document.fonts.ready.then(callback);
    }
  }

  global.ViewUtils = { pad2, dominantWheelDelta, appendTitleLines, whenFontsPending };
})(window);
