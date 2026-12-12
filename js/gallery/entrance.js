(function (global) {
  'use strict';

  const PUSH_MS = 760;
  const CROSSFADE_MS = 280;
  const ENTRANCE_MS = 1400;
  // Leaving runs the entrance backwards, a little quicker: the wall recedes,
  // dissolves into the poster, and the poster settles back into the archive.
  const EXIT_SPEED = 0.82;
  // Exit curves are given in exit time. Played in reverse, a curve needs its control points mirrored.
  const reversedCurve = (curve) => {
    const [x1, y1, x2, y2] = curve.match(/[\d.]+/g).map((n) => +(1 - n).toFixed(3));
    return `cubic-bezier(${x2}, ${y2}, ${x1}, ${y1})`;
  };

  class EntranceController {
    constructor() {
      this.archive = document.getElementById('archive-stage');
      this.gallery = document.getElementById('gallery-stage');
      this.animations = [];
      this.isRunning = false;
      this.reducedMotion = global.matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion.addEventListener('change', () => {
        if (this.reducedMotion.matches) this.skip();
      });
    }

    start({ fromView, toView = 'gallery', usePoster, onComplete }) {
      this.cancel();
      this.isRunning = true;
      this.onComplete = onComplete;
      if (this.reducedMotion.matches || !this.gallery.animate) {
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

      // Entrance tracks are written once. Exit mirrors each one around the end of
      // the entrance, so the poster and wall hand over at the same moments.
      const play = (element, frames, duration, { delay = 0, easing = 'ease-in-out', exitEasing } = {}) => {
        this.animations.push(element.animate(frames, exit ? {
          duration: Math.round(duration * EXIT_SPEED),
          delay: Math.round((ENTRANCE_MS - delay - duration) * EXIT_SPEED),
          easing: exitEasing ? reversedCurve(exitEasing) : easing,
          fill: 'both', direction: 'reverse'
        } : { duration, delay, easing, fill: 'both' }));
      };
      this._enter(replay, usePoster, play);

      const running = this.animations;
      Promise.allSettled(running.map((animation) => animation.finished)).then(() => {
        if (this.animations === running) this.skip();
      });
    }

    _enter(replay, usePoster, play) {
      const poster = usePoster && this.archive.querySelector('.poster-card[data-offset="0"] .poster-img');
      const hasPoster = Boolean(poster?.naturalWidth && poster.offsetWidth && poster.offsetHeight);
      if (hasPoster) {
        this._pullIntoPoster(poster, play);
      } else {
        // Direct links and previews may have no poster yet. Replays fade in the gallery itself.
        // Exits without a poster dissolve the archive back in over the receding wall.
        if (replay) play(this.gallery, [{ opacity: 0 }, { opacity: 1 }], 450);
        else play(this.archive, [{ opacity: 1 }, { opacity: 0 }], 450);
      }
      this._approachWall(hasPoster, play);
    }

    _pullIntoPoster(poster, play) {
      // The arena centre is the poster's destination even if its slide is still settling.
      const arena = poster.closest('.poster-stack-arena').getBoundingClientRect();
      const wall = this.archive.getBoundingClientRect();
      const cover = Math.max(wall.width / poster.offsetWidth, wall.height / poster.offsetHeight);
      const scale = Math.min(4.8, Math.max(2.2, cover));
      // Solve for the pivot that lands the poster at screen centre, keeping the edges covered.
      const pivot = (centre, size) => {
        const fraction = (scale * centre / size - 0.5) / (scale - 1);
        return Math.min(1, Math.max(0, fraction)) * 100;
      };
      const x = pivot(arena.left + arena.width / 2 - wall.left, wall.width);
      const y = pivot(arena.top + arena.height / 2 - wall.top, wall.height);
      const transformOrigin = `${x}% ${y}%`;

      // Move past the poster as it dissolves so the push never stalls at the cut.
      const fade = { delay: PUSH_MS - CROSSFADE_MS };
      play(this.archive, [
        { transformOrigin, transform: 'scale(1)' },
        { transformOrigin, transform: `scale(${scale * 1.48})` }
      ], PUSH_MS, { easing: 'cubic-bezier(0.63, 0, 0.73, 0.55)' });
      play(this.archive, [{ opacity: 1 }, { opacity: 0 }], CROSSFADE_MS, fade);
      play(poster, [
        { filter: 'blur(0px)' }, { filter: 'blur(1.8px)' }
      ], CROSSFADE_MS, fade);
    }

    _approachWall(fromPoster, play) {
      // From a poster, the wall grows in once the push hands over to the gallery.
      const delay = fromPoster ? PUSH_MS - CROSSFADE_MS + 60 : 0;
      const duration = ENTRANCE_MS - delay;
      const wall = this.gallery.querySelector('.exhibit-station.is-active');
      if (!wall) return;
      // Keep the room full bleed. Scale only the installation and its lighting
      // layers, all around the same point in wall coordinates.
      const layers = wall.querySelectorAll(
        '.station-title-wall, .station-statement-wall, .station-credit-wall, .station-artwork-stage, ' +
        '.station-shadow-canvas, .station-art-light, .station-art-desat'
      );
      layers.forEach((layer) => {
        const transformOrigin = `${wall.clientWidth / 2 - layer.offsetLeft}px ${wall.clientHeight / 2 - layer.offsetTop}px`;
        play(layer, [
          { transformOrigin, transform: fromPoster ? 'scale(0.48)' : 'scale(0.75)' },
          { transformOrigin, transform: 'scale(1)' }
        ], duration, {
          delay,
          easing: 'cubic-bezier(0.17, 0.74, 0.22, 1)',
          // The entrance settles slowly; backwards that would hold the wall still after
          // the click. Leaving, it starts receding at once and speeds into the poster.
          exitEasing: 'cubic-bezier(0.4, 0.15, 0.75, 0.55)'
        });
      });

      this.gallery.querySelectorAll('.gallery-hud-top, .gallery-hud-bottom, .wall-edge-arrow').forEach((el) => {
        if (el.disabled) return;
        play(el, [{ opacity: 0 }, { opacity: getComputedStyle(el).opacity }], 340, {
          delay: ENTRANCE_MS - 340
        });
      });
    }

    cancel() {
      this.animations.forEach((animation) => animation.cancel());
      this.animations = [];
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
