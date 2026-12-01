(function (global) {
  'use strict';

  const galleryStage = document.getElementById('gallery-stage');
  const ZOOM_SETTLE_TIMEOUT_MS = 690;

  /** Camera transform for a placard zoom: 2-decimal translate, 5-decimal scale. */
  function cameraZoomTransform(metrics) {
    return `translate3d(${metrics.tx.toFixed(2)}px, ${metrics.ty.toFixed(2)}px, 0) scale(${metrics.scale.toFixed(5)})`;
  }

  function snapTransform(el, transform) {
    el.style.transition = 'none';
    el.style.transform = transform;
    void el.offsetWidth;
    el.style.transition = '';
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
      this.backdrop = document.getElementById('lightbox-backdrop');
      this.btnClose = document.getElementById('btn-lightbox-close');
      this.btnPrev = document.getElementById('btn-lightbox-prev');
      this.btnNext = document.getElementById('btn-lightbox-next');
      this.imgEl = document.getElementById('lightbox-img');
      this.indexEl = document.getElementById('lightbox-index');
      this.titleEl = document.getElementById('lightbox-title');
      this.noteEl = document.getElementById('lightbox-note');

      this.panels = [];
      this.activeIdx = 0;
      this.paletteHint = 'sunlit-shore';
      this.styleHint = 'coastal';
      this.isOpen = false;
      this.sourceEl = null;

      this.backdrop.addEventListener('click', () => this.close());
      this.btnClose.addEventListener('click', () => this.close());
      this.btnPrev.addEventListener('click', () => this.step(-1));
      this.btnNext.addEventListener('click', () => this.step(1));
    }

    open(panels, startIdx, themeHints) {
      this.panels = Array.isArray(panels) ? panels : [];
      if (!this.panels.length) return;
      this.activeIdx = Math.max(0, Math.min(startIdx || 0, this.panels.length - 1));
      this.paletteHint = (themeHints && themeHints.paletteHint) || 'sunlit-shore';
      this.styleHint = (themeHints && themeHints.styleHint) || 'coastal';
      this.sourceEl = themeHints?.sourceEl || document.activeElement;

      this._renderCurrent();
      this.isOpen = true;
      this.root.classList.add('is-open');
      this.root.setAttribute('aria-hidden', 'false');
      this.root.inert = false;
      this.btnClose.focus({ preventScroll: true });
      galleryStage.inert = true;
    }

    close() {
      if (!this.isOpen) return;
      this.isOpen = false;
      galleryStage.inert = false;
      this.sourceEl?.focus({ preventScroll: true });
      this.sourceEl = null;
      this.root.inert = true;
      this.root.classList.remove('is-open');
      this.root.setAttribute('aria-hidden', 'true');
    }

    step(delta) {
      if (this.panels.length < 2) return;
      const n = this.panels.length;
      this.activeIdx = (this.activeIdx + delta + n) % n;
      this._renderCurrent();
    }

    _renderCurrent() {
      const panel = this.panels[this.activeIdx];
      if (!panel) return;

      const freshImg = this.imgEl.cloneNode(true);
      this.imgEl.parentNode.replaceChild(freshImg, this.imgEl);
      this.imgEl = freshImg;

      this.imgEl.src = panel.src || panel.thumbSrc;
      this.imgEl.alt = panel.title || '';
      if (global.ArtFallback) {
        global.ArtFallback.attach(this.imgEl, this.paletteHint, this.styleHint, panel.id);
      }

      const hasMulti = this.panels.length > 1;
      if (hasMulti) {
        const n = this.panels.length;
        for (const offset of [-1, 1]) {
          const adjacent = this.panels[(this.activeIdx + offset + n) % n];
          const adjSrc = adjacent?.src || adjacent?.thumbSrc;
          if (adjSrc) {
            const preload = new Image();
            preload.src = adjSrc;
          }
        }
      }
      this.btnPrev.hidden = !hasMulti;
      this.btnNext.hidden = !hasMulti;

      this.indexEl.textContent = `${panel.indexLabel || global.ViewUtils.pad2(this.activeIdx + 1)} / ${global.ViewUtils.pad2(this.panels.length)}`;
      this.titleEl.textContent = panel.title || '';
      this.noteEl.textContent = panel.note || panel.dimensions || '';
    }
  }

  /**
   * PlacardZoomController — Smoothly zooms the gallery camera directly onto the
   * wall-mounted placard while rendering a pixel-locked native-DPI surface over it.
   */
  class PlacardZoomController {
    constructor() {
      this.galleryStage = document.getElementById('gallery-stage');
      this.galleryViewport = document.getElementById('gallery-viewport');
      this.camera = document.getElementById('gallery-camera');
      this.sharpLayer = document.getElementById('placard-sharp-layer');
      this.btnClose = document.getElementById('btn-close-placard');
      this.galleryHud = document.getElementById('gallery-hud');
      this.galleryHudBottom = document.querySelector('.gallery-hud-bottom');
      this.btnWallPrev = document.getElementById('btn-wall-prev');
      this.btnWallNext = document.getElementById('btn-wall-next');

      this.isOpen = false;
      this.sourceEl = null;
      this.zoomMetrics = null;
      this.inertTargets = [];
      this.animTimer = 0;

      this.btnClose.addEventListener('click', (e) => {
        e.stopPropagation();
        this.close();
      });

      this.galleryViewport.addEventListener('click', (e) => {
        if (!this.isOpen) return;
        if (this.sharpLayer && this.sharpLayer.contains(e.target)) return;
        if (this.sourceEl && this.sourceEl.contains(e.target)) return;
        this.close();
      });

      this.camera.addEventListener('transitionend', (e) => {
        if (e.target !== this.camera || e.propertyName !== 'transform') return;
        this._onTransformSettled();
      });

      global.addEventListener('resize', () => {
        if (this.isOpen && this.sourceEl) {
          global.requestAnimationFrame(() => {
            if (this.isOpen && this.sourceEl) {
              this._applyZoomTransform({ immediate: true });
            }
          });
        }
      });
    }

    open(_station, sourceLabelEl, _exhibition) {
      if (!sourceLabelEl || this.isOpen) return;

      const vpRect = this.galleryViewport.getBoundingClientRect();
      const startRect = sourceLabelEl.getBoundingClientRect();
      const metrics = this._computeZoomMetrics(sourceLabelEl);
      if (!metrics) return;

      this.sourceEl = sourceLabelEl;
      this.zoomMetrics = metrics;
      this.isOpen = true;

      const surface = sourceLabelEl.querySelector(':scope > .wall-label-surface');
      if (surface) surface.scrollTop = 0;

      this._syncSharpLayer(sourceLabelEl, metrics, { resetContent: true });

      const startDx = startRect.left - vpRect.left - metrics.targetLeft;
      const startDy = startRect.top - vpRect.top - metrics.targetTop;
      const startScale = startRect.width / Math.max(1, metrics.targetW);
      this.sharpLayer.classList.remove('is-zoom-animating');
      this.sharpLayer.hidden = false;
      snapTransform(
        this.sharpLayer,
        `translate3d(${startDx.toFixed(2)}px, ${startDy.toFixed(2)}px, 0) scale(${startScale.toFixed(6)})`
      );

      this.galleryStage.classList.add('is-placard-zoomed');
      this.galleryViewport.classList.add('is-placard-zoomed');
      sourceLabelEl.classList.add('is-zoom-target');
      sourceLabelEl.setAttribute('aria-expanded', 'true');
      this.btnClose.hidden = false;

      const collection = sourceLabelEl
        .closest('.station-artwork-stage')
        ?.querySelector(':scope > .artwork-collection');
      this.inertTargets = [
        this.galleryHud,
        this.galleryHudBottom,
        this.btnWallPrev,
        this.btnWallNext,
        collection
      ].filter(Boolean);
      this.inertTargets.forEach((el) => {
        el.inert = true;
      });

      global.clearTimeout(this.animTimer);
      this.camera.classList.add('is-zoom-animating');
      this.sharpLayer.classList.add('is-zoom-animating');
      this.camera.style.transform = cameraZoomTransform(metrics);
      this.sharpLayer.style.transform = 'translate3d(0px, 0px, 0) scale(1)';
      this.animTimer = global.setTimeout(() => this._onTransformSettled(), ZOOM_SETTLE_TIMEOUT_MS);

      this.sharpLayer.focus({ preventScroll: true });
    }

    close({ immediate = false } = {}) {
      if (!this.isOpen) return;
      this.isOpen = false;

      const source = this.sourceEl;
      const metrics = this.zoomMetrics || (source ? this._computeZoomMetrics(source) : null);
      this.sourceEl = null;

      this.galleryStage.classList.remove('is-placard-zoomed');
      this.galleryViewport.classList.remove('is-placard-zoomed');
      this.btnClose.hidden = true;

      this.inertTargets.forEach((el) => {
        el.inert = false;
      });
      this.inertTargets = [];

      if (source) {
        source.classList.remove('is-zoom-target');
        source.setAttribute('aria-expanded', 'false');
        const surface = source.querySelector(':scope > .wall-label-surface');
        if (surface) surface.scrollTop = 0;
      }

      global.clearTimeout(this.animTimer);
      this.animTimer = 0;

      if (immediate || !metrics) {
        this.camera.classList.remove('is-zoom-animating');
        snapTransform(this.camera, '');
        this.sharpLayer.classList.remove('is-zoom-animating');
        this._resetClosedLayer();
      } else {
        snapTransform(this.sharpLayer, 'translate3d(0px, 0px, 0) scale(1)');

        this.camera.classList.add('is-zoom-animating');
        this.sharpLayer.classList.add('is-zoom-animating');

        const endDx = metrics.box.x - metrics.targetLeft;
        const endDy = metrics.box.y - metrics.targetTop;
        const endScale = metrics.box.w / Math.max(1, metrics.targetW);
        this.camera.style.transform = 'translate3d(0px, 0px, 0) scale(1)';
        this.sharpLayer.style.transform =
          `translate3d(${endDx.toFixed(2)}px, ${endDy.toFixed(2)}px, 0) scale(${endScale.toFixed(6)})`;
        this.animTimer = global.setTimeout(() => this._onTransformSettled(), ZOOM_SETTLE_TIMEOUT_MS);
      }

      source?.focus({ preventScroll: true });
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
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        surface.scrollBy({ top: 48, behavior: 'smooth' });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        surface.scrollBy({ top: -48, behavior: 'smooth' });
      } else if (e.key === 'PageDown') {
        e.preventDefault();
        surface.scrollBy({ top: surface.clientHeight * 0.85, behavior: 'smooth' });
      } else if (e.key === 'PageUp') {
        e.preventDefault();
        surface.scrollBy({ top: -surface.clientHeight * 0.85, behavior: 'smooth' });
      } else if (e.key === 'Home') {
        e.preventDefault();
        surface.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (e.key === 'End') {
        e.preventDefault();
        surface.scrollTo({ top: surface.scrollHeight, behavior: 'smooth' });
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
      const maxH = Math.min(540, vpH * 0.82);
      const scale = Math.max(1, Math.min(maxW / box.w, maxH / box.h));
      const targetW = box.w * scale;
      const targetH = box.h * scale;
      const targetLeft = (vpW - targetW) / 2;
      const targetTop = (vpH - targetH) / 2;
      const tx = targetLeft - box.x * scale;
      const ty = targetTop - box.y * scale;
      return { box, scale, tx, ty, targetLeft, targetTop, targetW, targetH };
    }

    _syncSharpLayer(labelEl, metrics, { resetContent = false } = {}) {
      const cs = global.getComputedStyle(labelEl);
      ['--label-light-tl', '--label-light-mid', '--label-light-br', '--label-shadow-map'].forEach((prop) => {
        const val = cs.getPropertyValue(prop).trim();
        if (val) this.sharpLayer.style.setProperty(prop, val);
        else this.sharpLayer.style.removeProperty(prop);
      });

      this.sharpLayer.style.left = `${metrics.targetLeft.toFixed(2)}px`;
      this.sharpLayer.style.top = `${metrics.targetTop.toFixed(2)}px`;
      this.sharpLayer.style.width = `${metrics.targetW.toFixed(2)}px`;
      this.sharpLayer.style.height = `${metrics.targetH.toFixed(2)}px`;

      if (resetContent) {
        const srcSurface = labelEl.querySelector(':scope > .wall-label-surface');
        if (srcSurface) {
          const clone = srcSurface.cloneNode(true);
          clone.scrollTop = 0;
          this.sharpLayer.replaceChildren(clone);
        } else {
          this.sharpLayer.replaceChildren();
        }
      }

      const clone = this.sharpLayer.querySelector(':scope > .wall-label-surface');
      if (!clone) return;

      const designW = parseFloat(clone.style.width) || 680;
      const surfaceScale = metrics.targetW / designW;
      if (Math.abs(surfaceScale - 1) < 0.005) {
        clone.style.transform = 'none';
        clone.style.width = `${metrics.targetW.toFixed(2)}px`;
        clone.style.height = `${metrics.targetH.toFixed(2)}px`;
      } else {
        clone.style.transform = `scale(${surfaceScale.toFixed(6)})`;
        clone.style.width = `${designW.toFixed(2)}px`;
        clone.style.height = `${(metrics.targetH / surfaceScale).toFixed(2)}px`;
      }
      clone.style.minHeight = '0px';
      clone.style.maxHeight = 'none';
    }

    _applyZoomTransform({ immediate = false } = {}) {
      if (!this.sourceEl) return;
      const metrics = this._computeZoomMetrics(this.sourceEl);
      if (!metrics) return;
      this.zoomMetrics = metrics;

      this._syncSharpLayer(this.sourceEl, metrics, { resetContent: false });

      global.clearTimeout(this.animTimer);
      this.animTimer = 0;

      const cameraTransform = cameraZoomTransform(metrics);

      if (immediate) {
        this.camera.classList.remove('is-zoom-animating');
        this.sharpLayer.classList.remove('is-zoom-animating');
        snapTransform(this.camera, cameraTransform);
        this.sharpLayer.style.transform = 'none';
      } else {
        this.camera.classList.add('is-zoom-animating');
        this.sharpLayer.classList.add('is-zoom-animating');
        this.camera.style.transform = cameraTransform;
        this.sharpLayer.style.transform = 'translate3d(0px, 0px, 0) scale(1)';
        this.animTimer = global.setTimeout(() => this._onTransformSettled(), ZOOM_SETTLE_TIMEOUT_MS);
      }
    }

    _resetClosedLayer() {
      this.sharpLayer.hidden = true;
      this.sharpLayer.style.transform = '';
      this.sharpLayer.style.removeProperty('--label-shadow-map');
      this.sharpLayer.replaceChildren();
      this.zoomMetrics = null;
    }

    _onTransformSettled() {
      global.clearTimeout(this.animTimer);
      this.animTimer = 0;
      this.camera.classList.remove('is-zoom-animating');
      this.sharpLayer.classList.remove('is-zoom-animating');
      if (this.isOpen) {
        this.sharpLayer.style.transform = 'none';
      } else {
        this.camera.style.transform = '';
        this._resetClosedLayer();
      }
    }
  }

  global.PhotoLightbox = new PhotoLightboxController();
  global.PlacardZoomController = new PlacardZoomController();
})(window);
