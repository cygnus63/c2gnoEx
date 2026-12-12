(function (global) {
  'use strict';

  const galleryStage = document.getElementById('gallery-stage');
  const ZOOM_SETTLE_TIMEOUT_MS = 690;
  const reducedMotion = global.matchMedia('(prefers-reduced-motion: reduce)');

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

  // The readable label may be taller than the wall print on a phone.
  function placardTransform(metrics, x, y, width, height) {
    const dx = x - metrics.targetLeft;
    const dy = y - metrics.targetTop;
    return `translate3d(${dx}px, ${dy}px, 0) scale(${width / metrics.targetW}, ${height / metrics.targetH})`;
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
      this.root.classList.add('is-open');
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
      this.root.inert = true;
      this.root.classList.remove('is-open');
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
        duration: closing ? 320 : 460,
        direction: closing ? 'reverse' : 'normal',
        easing: 'cubic-bezier(0.25, 0.72, 0.26, 1)'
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
      const ready = (img) => {
        // A late thumbnail or full-size response must never replace the next work.
        if (!this.isOpen || this.imgEl !== first) return;
        if (img !== first) mount(img);
        img.style.setProperty('--photo-ratio', img.naturalWidth / img.naturalHeight);
        if (opening) {
          this._zoomPrint(false);
          opening = false;
        }
      };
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
              this._resizeZoom();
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

      this.sharpLayer.classList.remove('is-zoom-animating');
      snapTransform(this.sharpLayer, placardTransform(metrics,
        startRect.left - vpRect.left, startRect.top - vpRect.top, startRect.width, startRect.height));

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
      if (reducedMotion.matches) this._onTransformSettled();
      else this.animTimer = global.setTimeout(() => this._onTransformSettled(), ZOOM_SETTLE_TIMEOUT_MS);

      this.sharpLayer.focus({ preventScroll: true });
    }

    close({ immediate = false } = {}) {
      if (!this.isOpen) {
        if (immediate && !this.sharpLayer.hidden) this._onTransformSettled();
        return;
      }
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

      if (immediate || reducedMotion.matches || !metrics) {
        this.camera.classList.remove('is-zoom-animating');
        snapTransform(this.camera, '');
        this.sharpLayer.classList.remove('is-zoom-animating');
        this._resetClosedLayer();
      } else {
        snapTransform(this.sharpLayer, 'translate3d(0px, 0px, 0) scale(1)');

        this.camera.classList.add('is-zoom-animating');
        this.sharpLayer.classList.add('is-zoom-animating');

        const { x, y, w, h } = metrics.box;
        this.camera.style.transform = 'translate3d(0px, 0px, 0) scale(1)';
        this.sharpLayer.style.transform = placardTransform(metrics, x, y, w, h);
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
      const behavior = reducedMotion.matches ? 'instant' : 'smooth';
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
      const maxH = Math.min(540, vpH * 0.82);
      const scale = Math.max(1, Math.min(maxW / box.w, maxH / box.h));
      const tx = (vpW - box.w * scale) / 2 - box.x * scale;
      const ty = (vpH - box.h * scale) / 2 - box.y * scale;
      const targetW = Math.max(box.w * scale, Math.min(maxW, 360));
      const targetLeft = (vpW - targetW) / 2;
      return { box, scale, tx, ty, targetLeft, targetW, maxH, vpH };
    }

    _syncSharpLayer(labelEl, metrics, { resetContent = false } = {}) {
      const cs = global.getComputedStyle(labelEl);
      ['--label-light-tl', '--label-light-mid', '--label-light-br', '--label-shadow-map'].forEach((prop) => {
        const val = cs.getPropertyValue(prop).trim();
        if (val) this.sharpLayer.style.setProperty(prop, val);
        else this.sharpLayer.style.removeProperty(prop);
      });

      if (resetContent) {
        const label = labelEl.querySelector(':scope > .wall-label-surface').cloneNode(true);
        label.removeAttribute('style');
        this.sharpLayer.replaceChildren(label);
      }

      // Reflow the text at screen resolution. Only the wall copy uses a scaled
      // 680px design surface, otherwise phone-size body text would be ~8px.
      this.sharpLayer.hidden = false;
      this.sharpLayer.style.width = `${metrics.targetW}px`;
      const surface = this.sharpLayer.firstElementChild;
      surface.style.height = 'auto';
      const boardHeight = metrics.box.h * metrics.scale;
      metrics.targetH = Math.min(metrics.maxH, Math.max(boardHeight, surface.scrollHeight));
      // Keep the top edge aligned when a portrait label grows below its print.
      metrics.ty -= (metrics.targetH - boardHeight) / 2;
      metrics.targetTop = (metrics.vpH - metrics.targetH) / 2;
      this.sharpLayer.style.left = `${metrics.targetLeft}px`;
      this.sharpLayer.style.top = `${metrics.targetTop}px`;
      this.sharpLayer.style.height = `${metrics.targetH}px`;
      surface.style.height = '100%';
    }

    _resizeZoom() {
      if (!this.sourceEl) return;
      const metrics = this._computeZoomMetrics(this.sourceEl);
      if (!metrics) return;
      this.zoomMetrics = metrics;

      this._syncSharpLayer(this.sourceEl, metrics, { resetContent: false });

      global.clearTimeout(this.animTimer);
      this.animTimer = 0;

      this.camera.classList.remove('is-zoom-animating');
      this.sharpLayer.classList.remove('is-zoom-animating');
      snapTransform(this.camera, cameraZoomTransform(metrics));
      this.sharpLayer.style.transform = 'none';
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
