(function (global) {
  'use strict';

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  function smoothstep(v) {
    const t = clamp01(v);
    return t * t * (3 - 2 * t);
  }

  function createCubicBezier(x1, y1, x2, y2) {
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;

    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;

    return function ease(u) {
      if (u <= 0) return 0;
      if (u >= 1) return 1;
      let t = u;
      for (let i = 0; i < 6; i += 1) {
        const x = ((ax * t + bx) * t + cx) * t - u;
        const dx = (3 * ax * t + 2 * bx) * t + cx;
        if (Math.abs(dx) < 1e-6) break;
        t = clamp01(t - x / dx);
      }
      return ((ay * t + by) * t + cy) * t;
    };
  }

  /** Runs the camera transition between the Archive and the live gallery wall. */
  class EntranceController {
    constructor() {
      this.archiveStageEl = document.getElementById('archive-stage');
      this.galleryStageEl = document.getElementById('gallery-stage');

      this.pullEase = createCubicBezier(0.24, 0.08, 0.16, 1.0);
      this.exitEase = createCubicBezier(0.45, 0, 0.2, 1);
      this.settleEase = createCubicBezier(0.22, 0.61, 0.36, 1);
      this._anims = null;
      this.isRunning = false;
      this.onComplete = null;
      this._targets = null;
      this._leavingGallery = false;
    }

    start({ fromView, toView = 'gallery', onComplete }) {
      this.cancel();
      this.isRunning = true;
      this.onComplete = onComplete;

      const leavingGallery = toView === 'archive';
      this._leavingGallery = leavingGallery;
      const showArchive = fromView === 'archive';

      const prefersReduced =
        global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;

      if (prefersReduced) {
        this._finish();
        return;
      }

      const wallEl = this.galleryStageEl.querySelector(
        '.exhibit-station.is-active > :is(.station-title-wall, .station-statement-wall, .station-artwork-stage, .station-credit-wall)'
      ) || this.galleryStageEl.querySelector('.station-title-wall');
      const hudTop = this.galleryStageEl.querySelector('.gallery-hud-top');
      const hudBottom = this.galleryStageEl.querySelector('.gallery-hud-bottom');
      const btnPrev = document.getElementById('btn-wall-prev');
      const btnNext = document.getElementById('btn-wall-next');
      this._targets = { wallEl, hudTop, hudBottom, btnPrev, btnNext };

      if (wallEl) {
        wallEl.style.transformOrigin = '50% 50%';
        wallEl.style.transition = 'none';
        wallEl.style.willChange = 'transform, opacity';
      }

      const chromeTracks = (opacityAt) => [hudTop, hudBottom, btnPrev, btnNext].map((el) => {
        const factor = el && el.disabled ? 0.16 : 1;
        return { el, frame: (u) => ({ opacity: (opacityAt(u) * factor).toFixed(3) }) };
      });

      if (leavingGallery) {
        // Reverse camera move: the wall recedes, then the Archive settles back in over it.
        const EXIT_DURATION_MS = 780;
        const EXIT_WALL_SCALE = 0.86;
        const ARCHIVE_START_SCALE = 1.08;
        const ARCHIVE_FADE_START = 0.32;

        this.archiveStageEl.classList.add('is-exit-target');
        this.archiveStageEl.setAttribute('aria-hidden', 'true');
        this.galleryStageEl.classList.add('is-active', 'is-leaving');

        this._play(EXIT_DURATION_MS, [
          {
            el: wallEl,
            frame: (u) => ({
              transform: `scale(${(1 - (1 - EXIT_WALL_SCALE) * this.exitEase(u)).toFixed(5)})`,
              opacity: (1 - smoothstep((u - 0.12) / 0.6)).toFixed(3)
            })
          },
          ...chromeTracks((u) => 1 - smoothstep(u / 0.3)),
          {
            el: this.archiveStageEl,
            frame: (u) => {
              const t = clamp01((u - ARCHIVE_FADE_START) / (1 - ARCHIVE_FADE_START));
              return {
                transform: `scale(${(ARCHIVE_START_SCALE - (ARCHIVE_START_SCALE - 1) * this.settleEase(t)).toFixed(4)})`,
                opacity: smoothstep(t / 0.75).toFixed(3)
              };
            }
          }
        ]);
        return;
      }

      const START_SCALE = 0.64;
      const D0 = 1 / START_SCALE;
      const DURATION_MS = 1400;
      const ARCHIVE_FADE_MS = 546;
      const REPLAY_FADE_MS = 450;

      this.galleryStageEl.classList.add('is-active', 'is-entering');
      if (showArchive) {
        this.archiveStageEl.classList.remove('is-active');
        this.archiveStageEl.classList.add('is-transitioning');
        this.archiveStageEl.setAttribute('aria-hidden', 'true');
      }

      this._play(DURATION_MS, [
        {
          el: wallEl,
          frame: (u) => ({
            transform: `scale(${(1 / (D0 - (D0 - 1) * this.pullEase(u))).toFixed(5)})`,
            opacity: (showArchive
              ? smoothstep((u - 0.06) / 0.28)
              : 0.2 + 0.8 * smoothstep(u / 0.28)).toFixed(3)
          })
        },
        showArchive ? {
          el: this.archiveStageEl,
          frame: (u) => {
            const fade = clamp01(u * DURATION_MS / ARCHIVE_FADE_MS);
            return {
              transform: `scale(${(1 + 0.2 * Math.pow(fade, 1.7)).toFixed(4)})`,
              opacity: Math.pow(1 - fade, 1.45).toFixed(3)
            };
          }
        } : {
          el: this.galleryStageEl,
          frame: (u) => ({ opacity: smoothstep(u * DURATION_MS / REPLAY_FADE_MS).toFixed(3) })
        },
        ...chromeTracks((u) => smoothstep((u - 0.6) / 0.4))
      ]);
    }

    /**
     * Plays each track as a Web Animation sampled from its frame function.
     * Transform/opacity animations run on the compositor, so main-thread work
     * (style recalcs, image decodes, lighting canvases) cannot stall the motion.
     */
    _play(duration, tracks) {
      const samples = Math.max(2, Math.ceil(duration / 16));
      const anims = [];
      tracks.forEach(({ el, frame }) => {
        if (!el || typeof el.animate !== 'function') return;
        const keyframes = [];
        for (let i = 0; i <= samples; i += 1) {
          const u = i / samples;
          keyframes.push({ offset: u, ...frame(u) });
        }
        anims.push(el.animate(keyframes, { duration, easing: 'linear', fill: 'both' }));
      });
      this._anims = anims;
      if (!anims.length) {
        this._finish();
        return;
      }
      Promise.all(anims.map((anim) => anim.finished)).then(
        () => {
          if (this.isRunning && this._anims === anims) this._finish();
        },
        () => {}
      );
    }

    skip() {
      if (!this.isRunning) return;
      this._finish();
    }

    _cleanupStyles() {
      if (this._anims) {
        this._anims.forEach((anim) => anim.cancel());
        this._anims = null;
      }

      if (this._targets) {
        const { wallEl } = this._targets;
        if (wallEl) {
          wallEl.style.transformOrigin = '';
          wallEl.style.transition = '';
          wallEl.style.willChange = '';
        }
        this._targets = null;
      }

      this.archiveStageEl.classList.remove('is-transitioning', 'is-exit-target');
      this.galleryStageEl.classList.remove('is-entering', 'is-leaving');
    }

    cancel() {
      this.isRunning = false;
      this._leavingGallery = false;
      this.onComplete = null;
      this._cleanupStyles();
    }

    _finish() {
      const cb = this.onComplete;
      const wasLeaving = this._leavingGallery;
      this.isRunning = false;
      this._leavingGallery = false;
      this.onComplete = null;
      if (wasLeaving) {
        if (cb) cb();
        this._cleanupStyles();
      } else {
        this._cleanupStyles();
        if (cb) cb();
      }
    }
  }

  global.EntranceController = new EntranceController();
})(window);
