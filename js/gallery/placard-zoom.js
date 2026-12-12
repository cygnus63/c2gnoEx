(function (global) {
  'use strict';

  const galleryStage = document.getElementById('gallery-stage');
  const reducedMotion = global.matchMedia('(prefers-reduced-motion: reduce)');
  const IDENTITY_TRANSFORM = zoomTransform(0, 0, 1);
  const LIGHT_PROPERTIES = ['--label-light-tl', '--label-light-mid', '--label-light-br', '--label-shadow-map'];

  function zoomTransform(x, y, scale) {
    return `translate(${x}px, ${y}px) scale(${scale})`;
  }

  function cycleFocus(event, controls) {
    if (!controls.length) return;
    const idx = controls.indexOf(document.activeElement);
    const nextIdx = idx === -1
      ? (event.shiftKey ? controls.length - 1 : 0)
      : (idx + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
    event.preventDefault();
    controls[nextIdx].focus({ preventScroll: true });
  }

  /**
   * PhotoLightbox — Frameless canvas-print close-up modal for inspecting individual works.
   */
  class PhotoLightboxController {
    constructor() {
      this.root = document.getElementById('photo-lightbox');
      this.print = this.root.querySelector('.lightbox-canvas-print');
      this.btnClose = document.getElementById('btn-lightbox-close');
      this.btnPrev = document.getElementById('btn-lightbox-prev');
      this.btnNext = document.getElementById('btn-lightbox-next');
      this.imgEl = document.getElementById('lightbox-img');
      this.caption = this.root.querySelector('.lightbox-caption');
      this.indexEl = document.getElementById('lightbox-index');
      this.titleEl = document.getElementById('lightbox-title');
      this.noteEl = document.getElementById('lightbox-note');

      this.panels = [];
      this.activeIdx = 0;
      this.paletteHint = 'sunlit-shore';
      this.styleHint = 'coastal';
      this.isOpen = false;
      this.sourceEl = null;
      this.zoom = null;

      this.root.addEventListener('click', (e) => {
        if (!e.target.closest('button, .lightbox-canvas-print, .lightbox-caption')) this.close();
      });
      this.btnClose.addEventListener('click', () => this.close());
      this.btnPrev.addEventListener('click', () => this.step(-1));
      this.btnNext.addEventListener('click', () => this.step(1));
      if (global.ResizeObserver) {
        new ResizeObserver(() => {
          this.caption.tabIndex = this.caption.scrollHeight > this.caption.clientHeight ? 0 : -1;
        }).observe(this.caption);
      }
      this._bindSwipe();
    }

    open(panels, startIdx, themeHints) {
      this.panels = Array.isArray(panels) ? panels : [];
      if (!this.panels.length) return;
      this.activeIdx = Math.max(0, Math.min(startIdx || 0, this.panels.length - 1));
      this.paletteHint = (themeHints && themeHints.paletteHint) || 'sunlit-shore';
      this.styleHint = (themeHints && themeHints.styleHint) || 'coastal';
      this.sourceEl = themeHints?.sourceEl || document.activeElement;

      this.isOpen = true;
      // Keep the print hidden until it can lift off the wall, so it never flashes at full size first.
      this.root.classList.add('is-open', 'is-arriving');
      this.root.setAttribute('aria-hidden', 'false');
      this.root.inert = false;
      this._renderCurrent(true);
      this.btnClose.focus({ preventScroll: true });
      galleryStage.inert = true;
    }

    close() {
      if (!this.isOpen) return;
      this.isOpen = false;
      this._zoomPrint(true);
      galleryStage.inert = false;
      this.wallPanel?.focus({ preventScroll: true });
      this.sourceEl = null;
      this.wallPanel = null;
      clearTimeout(this.arrivalTimer);
      this.root.inert = true;
      this.root.classList.remove('is-open', 'is-arriving');
      this.root.setAttribute('aria-hidden', 'true');
    }

    step(delta) {
      if (!this.isOpen || this.panels.length < 2) return;
      const n = this.panels.length;
      this.activeIdx = (this.activeIdx + delta + n) % n;
      this._renderCurrent();
    }

    _bindSwipe() {
      let start = null;
      this.print.addEventListener('pointerdown', (e) => {
        start = e.isPrimary && e.pointerType === 'touch' ? e : null;
      });
      this.print.addEventListener('pointercancel', () => { start = null; });
      this.print.addEventListener('pointerup', (e) => {
        if (start?.pointerId !== e.pointerId) return;
        const dx = e.clientX - start.clientX;
        const dy = e.clientY - start.clientY;
        start = null;
        if (Math.abs(dx) > Math.max(36, Math.abs(dy) * 1.5)) this.step(dx < 0 ? 1 : -1);
      });
    }

    _zoomPrint(closing) {
      if (!this.wallPanel || !this.imgEl.naturalWidth || !this.print.animate || reducedMotion.matches) return;
      if (closing && this.zoom?.playState === 'running') {
        this.zoom.effect.updateTiming({ fill: 'backwards' });
        this.zoom.reverse();
        return;
      }

      const wall = this.wallPanel.getBoundingClientRect();
      const print = this.print.getBoundingClientRect();
      if (!wall.width || !wall.height || !print.width || !print.height) return;
      const dx = wall.left - print.left + (wall.width - print.width) / 2;
      const dy = wall.top - print.top + (wall.height - print.height) / 2;
      // Reproduce the wall's object-fit: cover crop without stretching the photograph.
      const scale = Math.max(wall.width / print.width, wall.height / print.height);
      const cropX = (print.width - wall.width / scale) / 2;
      const cropY = (print.height - wall.height / scale) / 2;
      this.zoom = this.print.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, clipPath: `inset(${cropY}px ${cropX}px)` },
        { transform: 'none', clipPath: 'inset(-80px)' }
      ], {
        duration: closing ? 360 : 620,
        direction: closing ? 'reverse' : 'normal',
        easing: 'cubic-bezier(0.25, 0, 0.32, 1)'
      });
    }

    _loadPhoto(panel, opening) {
      const preview = this.wallPanel?.querySelector('img');
      const thumb = panel.thumbSrc && panel.src && preview?.naturalWidth && preview.currentSrc;
      const first = new Image();
      const mount = (img) => {
        img.id = this.imgEl.id;
        img.alt = panel.title || '';
        img.draggable = false;
        this.imgEl.replaceWith(img);
        this.imgEl = img;
      };
      const arrive = () => {
        clearTimeout(this.arrivalTimer);
        opening = false;
        this.root.classList.remove('is-arriving');
      };
      const ready = (img) => {
        // A late thumbnail or full-size response must never replace the next work.
        if (!this.isOpen || this.imgEl !== first) return;
        if (img !== first) mount(img);
        img.style.setProperty('--photo-ratio', img.naturalWidth / img.naturalHeight);
        if (opening) {
          this._zoomPrint(false);
          arrive();
        }
      };
      clearTimeout(this.arrivalTimer);
      // A slow photo appears in place rather than jumping back to the wall later.
      if (opening) this.arrivalTimer = setTimeout(arrive, 700);
      else this.root.classList.remove('is-arriving');
      mount(first);
      first.addEventListener('load', () => ready(first), { once: true });
      global.ArtFallback?.attach(first, this.paletteHint, this.styleHint, panel.id);
      first.src = thumb || panel.src || panel.thumbSrc;
      if (thumb) {
        const full = new Image();
        full.addEventListener('load', () => ready(full), { once: true });
        full.src = panel.src;
      }
    }

    _renderCurrent(opening = false) {
      const panel = this.panels[this.activeIdx];
      if (!panel) return;

      this.zoom?.cancel();
      this.zoom = null;
      const prints = this.sourceEl?.closest('.artwork-collection')?.querySelectorAll('button.artwork-panel');
      this.wallPanel = prints?.[this.activeIdx] || this.sourceEl;
      this._loadPhoto(panel, opening);

      const n = this.panels.length;
      const neighbors = n > 2 ? [-1, 1] : n === 2 ? [1] : [];
      for (const offset of neighbors) {
        const adjacent = this.panels[(this.activeIdx + offset + n) % n];
        const preload = new Image();
        preload.src = adjacent.src || adjacent.thumbSrc;
      }
      this.btnPrev.hidden = n < 2;
      this.btnNext.hidden = n < 2;

      this.indexEl.textContent = `${panel.indexLabel || global.ViewUtils.pad2(this.activeIdx + 1)} / ${global.ViewUtils.pad2(n)}`;
      this.titleEl.textContent = panel.title || '';
      this.noteEl.textContent = panel.note || panel.dimensions || '';
      this.caption.scrollTop = 0;
    }
  }

  /**
   * The wall-mounted placard stays in the lit scene during the camera move.
   * A screen-sized reading surface registers with it and appears at the end.
   */
  class PlacardZoomController {
    constructor() {
      this.galleryStage = document.getElementById('gallery-stage');
      this.galleryViewport = document.getElementById('gallery-viewport');
      this.camera = document.getElementById('gallery-camera');
      this.sharpLayer = document.getElementById('placard-sharp-layer');
      this.btnClose = document.getElementById('btn-close-placard');
      this.inertTargets = [
        document.getElementById('gallery-wall-track'),
        document.getElementById('gallery-hud'),
        document.querySelector('.gallery-hud-bottom'),
        document.getElementById('btn-wall-prev'),
        document.getElementById('btn-wall-next')
      ];

      this.isOpen = false;
      this.sourceEl = null;
      this.zoomMetrics = null;
      this.motion = null;
      this.reducedMotion = global.matchMedia('(prefers-reduced-motion: reduce)');
      this.layoutObserver = global.ResizeObserver && new ResizeObserver(() => this.syncLayout());
      this.lightObserver = new MutationObserver(() => this._syncLighting());

      this.btnClose.addEventListener('click', (e) => {
        e.stopPropagation();
        this.close();
      });

      this.galleryViewport.addEventListener('click', (e) => {
        if (!this.isOpen) return;
        if (this.sharpLayer.contains(e.target)) return;
        this.close();
      });
      this.reducedMotion.addEventListener('change', () => {
        if (this.sourceEl && this.reducedMotion.matches) this._finishMotion();
      });
    }

    open(labelEl) {
      if (!labelEl || this.isOpen) return;
      if (this.sourceEl && this.sourceEl !== labelEl) this._finishMotion();

      // Reopening the same placard during its return reverses both live transitions.
      if (!this.sourceEl) {
        const surface = labelEl.querySelector(':scope > .wall-label-surface');
        const metrics = surface && this._computeZoomMetrics(labelEl);
        if (!metrics) return;

        this.sourceEl = labelEl;
        this.zoomMetrics = metrics;
        const clone = surface.cloneNode(true);
        clone.removeAttribute('style');
        this.sharpLayer.replaceChildren(clone);
        this._syncSharpLayer(metrics);
        this._syncLighting();
        this.lightObserver.observe(labelEl, { attributes: true, attributeFilter: ['style'] });

        // Both transitions need explicit matching endpoints for a synchronized reversal.
        this.camera.style.transform = IDENTITY_TRANSFORM;
        this.sharpLayer.style.transform = metrics.returnTransform;
        this.sharpLayer.hidden = false;
        // Commit the wall-sized starting pose before setting the open pose.
        void this.sharpLayer.offsetWidth;
        this.layoutObserver?.observe(this.galleryViewport);
        this.layoutObserver?.observe(labelEl);
      }

      this._setOpen(true);
      this._move();
      this.sharpLayer.focus({ preventScroll: true });
    }

    close({ immediate = false } = {}) {
      if (!this.sourceEl) return;
      if (!this.isOpen) {
        if (immediate) this._finishMotion();
        return;
      }

      this._setOpen(false);
      this.sourceEl.focus({ preventScroll: true });
      if (immediate) this._finishMotion();
      else this._move();
    }

    _setOpen(isOpen) {
      this.isOpen = isOpen;
      this.galleryStage.classList.toggle('is-placard-zoomed', isOpen);
      this.galleryViewport.classList.toggle('is-placard-zoomed', isOpen);
      this.sourceEl.setAttribute('aria-expanded', String(isOpen));
      this.btnClose.hidden = !isOpen;
      this.sharpLayer.inert = !isOpen;
      this.inertTargets.forEach((el) => { el.inert = isOpen; });
      if (!isOpen) this.sharpLayer.classList.remove('is-reading');
    }

    handleKeydown(e) {
      if (!this.isOpen) return false;

      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
        return true;
      }

      if (e.key === 'Tab') {
        cycleFocus(e, [this.sharpLayer, this.btnClose].filter(Boolean));
        return true;
      }

      const surface = this.sharpLayer?.querySelector(':scope > .wall-label-surface');
      if (surface && surface.scrollHeight > surface.clientHeight) {
        this._handleScrollKey(e, surface);
      }

      return true;
    }

    _handleScrollKey(e, surface) {
      const behavior = this.reducedMotion.matches ? 'instant' : 'smooth';
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        surface.scrollBy({ top: 48, behavior });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        surface.scrollBy({ top: -48, behavior });
      } else if (e.key === 'PageDown') {
        e.preventDefault();
        surface.scrollBy({ top: surface.clientHeight * 0.85, behavior });
      } else if (e.key === 'PageUp') {
        e.preventDefault();
        surface.scrollBy({ top: -surface.clientHeight * 0.85, behavior });
      } else if (e.key === 'Home') {
        e.preventDefault();
        surface.scrollTo({ top: 0, behavior });
      } else if (e.key === 'End') {
        e.preventDefault();
        surface.scrollTo({ top: surface.scrollHeight, behavior });
      }
    }

    _measureLabelInCamera(labelEl) {
      const camRect = this.camera.getBoundingClientRect();
      const labelRect = labelEl.getBoundingClientRect();
      const currentScale = camRect.width / Math.max(1, this.camera.offsetWidth);
      return {
        x: (labelRect.left - camRect.left) / currentScale,
        y: (labelRect.top - camRect.top) / currentScale,
        w: labelRect.width / currentScale,
        h: labelRect.height / currentScale
      };
    }

    _computeZoomMetrics(labelEl) {
      const vpW = this.galleryViewport.clientWidth;
      const vpH = this.galleryViewport.clientHeight;
      const box = this._measureLabelInCamera(labelEl);
      if (!vpW || !vpH || !box.w || !box.h) return null;

      const maxW = Math.min(680, vpW * 0.88);
      // Leave room above the reading surface for the close control in landscape.
      const maxH = Math.min(540, vpH * 0.82, Math.max(vpH / 2, vpH - 112));
      const scale = Math.min(maxW / box.w, maxH / box.h);
      const targetW = box.w * scale;
      const targetH = box.h * scale;
      const targetLeft = (vpW - targetW) / 2;
      const targetTop = (vpH - targetH) / 2;
      const tx = targetLeft - box.x * scale;
      const ty = targetTop - box.y * scale;
      return {
        box, targetLeft, targetTop, targetW, targetH,
        openTransform: zoomTransform(tx, ty, scale),
        returnTransform: zoomTransform(box.x - targetLeft, box.y - targetTop, 1 / scale)
      };
    }

    _syncSharpLayer(metrics) {
      const { style } = this.sharpLayer;
      style.left = `${metrics.targetLeft}px`;
      style.top = `${metrics.targetTop}px`;
      style.width = `${metrics.targetW}px`;
      style.height = `${metrics.targetH}px`;
    }

    _syncLighting() {
      // The lighting renderer updates these values after the responsive layout.
      for (const property of LIGHT_PROPERTIES) {
        this.sharpLayer.style.setProperty(property, this.sourceEl.style.getPropertyValue(property));
      }
    }

    syncLayout() {
      if (!this.sourceEl) return;
      const metrics = this._computeZoomMetrics(this.sourceEl);
      if (!metrics) return;
      const previous = this.zoomMetrics;
      const changed = ['x', 'y', 'w', 'h'].some((key) => Math.abs(metrics.box[key] - previous.box[key]) > 0.05)
        || ['targetLeft', 'targetTop', 'targetW', 'targetH'].some((key) => Math.abs(metrics[key] - previous[key]) > 0.05);
      if (!changed) return;

      this.zoomMetrics = metrics;
      this._syncSharpLayer(metrics);
      this._finishMotion();
    }

    _move() {
      this.camera.classList.add('is-zoom-animating');
      this.sharpLayer.classList.add('is-zoom-animating');
      this.camera.style.transform = this.isOpen ? this.zoomMetrics.openTransform : IDENTITY_TRANSFORM;
      this.sharpLayer.style.transform = this.isOpen ? IDENTITY_TRANSFORM : this.zoomMetrics.returnTransform;

      const motion = this.camera.getAnimations().find((animation) => animation.transitionProperty === 'transform');
      this.motion = motion;
      if (!motion) {
        this._finishMotion();
        return;
      }

      motion.finished.then(() => {
        if (this.motion === motion) this._finishMotion();
      }, () => {});
    }

    _finishMotion() {
      this.motion = null;
      this.camera.classList.remove('is-zoom-animating');
      this.sharpLayer.classList.remove('is-zoom-animating');
      if (this.isOpen) {
        this.camera.style.transform = this.zoomMetrics.openTransform;
        this.sharpLayer.style.transform = IDENTITY_TRANSFORM;
        this.sharpLayer.classList.add('is-reading');
      } else {
        this.lightObserver.disconnect();
        this.layoutObserver?.disconnect();
        this.camera.style.transform = '';
        this.sharpLayer.hidden = true;
        this.sharpLayer.removeAttribute('style');
        this.sharpLayer.replaceChildren();
        this.sourceEl = null;
        this.zoomMetrics = null;
      }
    }
  }

  global.PhotoLightbox = new PhotoLightboxController();
  global.PlacardZoomController = new PlacardZoomController();
})(window);
