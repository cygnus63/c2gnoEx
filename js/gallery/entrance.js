(function (global) {
  'use strict';

  // Keep both walls full-frame and dissolve between them without moving the camera.
  class EntranceController {
    constructor() {
      this.archive = document.getElementById('archive-stage');
      this.gallery = document.getElementById('gallery-stage');
      this.fade = null;
      this.isRunning = false;
    }

    start({ fromView, toView = 'gallery', onComplete }) {
      this.cancel();
      this.isRunning = true;
      this.onComplete = onComplete;
      if (global.matchMedia('(prefers-reduced-motion: reduce)').matches || !this.gallery.animate) {
        this.skip();
        return;
      }

      const exit = toView === 'archive';
      const replay = !exit && fromView === 'gallery';
      this.gallery.classList.add('is-active', exit ? 'is-leaving' : 'is-entering');
      if (!replay) {
        this.archive.classList.remove('is-active');
        this.archive.classList.add('is-transitioning');
        this.archive.setAttribute('aria-hidden', 'true');
      }

      const layer = replay ? this.gallery : this.archive;
      this.fade = layer.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: exit || replay ? 400 : 560,
        direction: exit || replay ? 'normal' : 'reverse',
        easing: 'ease-in-out',
        fill: 'both'
      });
      this.fade.onfinish = (event) => {
        if (event.target === this.fade) this.skip();
      };
    }

    cancel() {
      this.fade?.cancel();
      this.fade = null;
      this.archive.classList.remove('is-transitioning');
      this.gallery.classList.remove('is-entering', 'is-leaving');
      this.onComplete = null;
      this.isRunning = false;
    }

    skip() {
      if (!this.isRunning) return;
      const complete = this.onComplete;
      // On exit, hand visibility back before dropping the last archive frame.
      if (this.gallery.classList.contains('is-leaving')) this.gallery.classList.remove('is-active');
      this.cancel();
      complete?.();
    }
  }

  global.EntranceController = new EntranceController();
})(window);
