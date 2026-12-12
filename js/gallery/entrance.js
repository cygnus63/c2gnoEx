(function (global) {
  'use strict';

  // Travel between the poster wall and the installed exhibition. Keep lights,
  // shadows, lettering and prints locked to the same camera throughout.
  class EntranceController {
    constructor() {
      this.archive = document.getElementById('archive-stage');
      this.gallery = document.getElementById('gallery-stage');
      this.camera = document.getElementById('gallery-camera');
      this.controls = this.gallery.querySelectorAll('.gallery-hud-top, .gallery-hud-bottom, .wall-edge-arrow');
      this.animations = [];
      this.isRunning = false;
    }

    start({ fromView, toView = 'gallery', onComplete }) {
      this.cancel();
      this.isRunning = true;
      this.onComplete = onComplete;
      if (global.matchMedia('(prefers-reduced-motion: reduce)').matches || !this.camera.animate) {
        this.skip();
        return;
      }

      const exit = toView === 'archive';
      const replay = !exit && fromView === 'gallery';
      const duration = exit ? 860 : 1400;
      const play = (el, frames, options = {}) => {
        this.animations.push(el.animate(frames, { duration, fill: 'both', ...options }));
      };

      this.gallery.classList.add('is-active', exit ? 'is-leaving' : 'is-entering');
      play(this.camera, [{ transform: 'scale(0.79)' }, { transform: 'scale(1)' }], {
        direction: exit ? 'reverse' : 'normal',
        easing: exit ? 'cubic-bezier(0.28, 0.72, 0.45, 1)' : 'cubic-bezier(0.31, 0.08, 0.17, 1)'
      });

      if (replay) {
        play(this.gallery, [{ opacity: 0 }, { opacity: 1 }], { duration: 440 });
      } else {
        this.archive.classList.remove('is-active');
        this.archive.classList.add(exit ? 'is-exit-target' : 'is-transitioning');
        this.archive.setAttribute('aria-hidden', 'true');
        play(this.archive, [
          { transform: 'scale(1)', opacity: 1 },
          { transform: 'scale(1.12)', opacity: 0 }
        ], {
          duration: exit ? 620 : 570,
          delay: exit ? 240 : 0,
          direction: exit ? 'reverse' : 'normal',
          easing: 'ease-in-out'
        });
      }

      this.controls.forEach((el) => {
        if (el.disabled) return;
        play(el, [{ opacity: 0 }, { opacity: getComputedStyle(el).opacity }], {
          duration: exit ? 200 : 420,
          delay: exit ? 0 : duration - 420,
          direction: exit ? 'reverse' : 'normal',
          easing: 'ease-out'
        });
      });
      const animations = this.animations;
      Promise.all(animations.map((animation) => animation.finished)).then(() => {
        if (animations === this.animations) this.skip();
      }, () => {}); // Cancellation settles the view synchronously via skip().
    }

    cancel() {
      this.animations.forEach((animation) => animation.cancel());
      this.animations = [];
      this.archive.classList.remove('is-transitioning', 'is-exit-target');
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
