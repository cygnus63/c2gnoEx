(function (global) {
  'use strict';

  /**
   * PosterStackController — Flat horizontal sliding poster track where the
   * active poster sits sharp in the center with one blurred/dimmed preview
   * on the left and one on the right, using pure image posters.
   */
  class PosterStackController {
    constructor() {
      this.arena = document.getElementById('poster-stack-arena');
      this.counterEl = document.getElementById('archive-counter');
      this.metaPanelEl = document.getElementById('poster-meta-panel');
      this.metaTitleEnEl = document.getElementById('meta-title-en');
      this.metaTitleKrEl = document.getElementById('meta-title-kr');
      this.metaBylineEl = document.getElementById('meta-byline');

      this.btnEnter = document.getElementById('btn-enter-exhibition');
      this.btnPrev = document.getElementById('btn-poster-prev');
      this.btnNext = document.getElementById('btn-poster-next');

      this.exhibitions = [];
      this.activeIndex = 0;
      this.track = null;
      this.cards = [];
      this.cloneCount = 0;
      this.trackIndex = 0;
      this.rebaseTimer = null;
      this.onEnter = null;
      this.lightGeo = null;

      this.dragState = {
        active: false,
        startX: 0,
        startY: 0,
        dx: 0,
        startTime: 0,
        axis: null,
        pointerId: null,
        pressedCard: null
      };

      this.wheelLockUntil = 0;
      this._bindEvents();
    }

    init(exhibitions, options) {
      this.exhibitions = Array.isArray(exhibitions) ? exhibitions : [];
      this.onEnter = options && typeof options.onEnter === 'function' ? options.onEnter : null;
      if (this.rebaseTimer) {
        global.clearTimeout(this.rebaseTimer);
        this.rebaseTimer = null;
      }
      this.activeIndex = 0;
      this._renderCards();
      this._updateTrackLayout(false);
      this._updateMetaPanel();

      if (typeof global.requestAnimationFrame === 'function') {
        global.requestAnimationFrame(() => this._updateTrackLayout(false));
      }
    }

    getActiveExhibition() {
      return this.exhibitions[this.activeIndex] || null;
    }

    syncLightingGeometry(geo) {
      this.lightGeo = geo || null;
      if (!this.track || !this.cards.length) return;
      const { baseX, stepPx } = this._getTrackGeometry();
      const clampedDx = this.dragState.active && this.dragState.axis === 'x'
        ? Math.max(-stepPx, Math.min(stepPx, this.dragState.dx))
        : 0;
      this._syncCardLightOffsets(baseX + clampedDx);
    }

    _syncCardLightOffsets(trackX) {
      const lg = this.lightGeo;
      if (!lg || !this.cards.length) return;
      this.cards.forEach((card) => {
        const cardStageX = lg.arenaX + trackX + card.offsetLeft;
        const ox = lg.stripX - cardStageX;
        card.style.setProperty('--card-light-ox', `${ox.toFixed(2)}px`);
      });
    }

    _renderCards() {
      this.arena.innerHTML = '';
      this.cards = [];
      this.track = null;

      const n = this.exhibitions.length;
      if (!n) {
        this.cloneCount = 0;
        this.trackIndex = 0;
        return;
      }

      const track = document.createElement('div');
      track.className = 'poster-track';
      this.track = track;

      this.cloneCount = n >= 2 ? 2 : 0;
      const total = n + this.cloneCount * 2;

      for (let t = 0; t < total; t += 1) {
        const exhIdx = (((t - this.cloneCount) % n) + n) % n;
        const exh = this.exhibitions[exhIdx];

        const card = document.createElement('article');
        card.className = 'poster-card';
        card.dataset.index = String(exhIdx);
        card.dataset.trackIndex = String(t);
        card.setAttribute('aria-label', `${exh.titleWall.koreanTitle} (${exh.titleWall.lines.join(' ')})`);

        const img = document.createElement('img');
        img.className = 'poster-img';
        img.src = exh.poster.image;
        img.alt = `${exh.titleWall.koreanTitle} 전시 포스터`;
        img.loading = 'eager';
        if (global.ArtFallback) {
          global.ArtFallback.attach(
            img,
            exh.poster.paletteHint || 'sunlit-shore',
            exh.poster.styleHint || 'coastal',
            exh.id
          );
        }

        card.appendChild(img);
        track.appendChild(card);
        this.cards.push(card);
      }

      this.trackIndex = this.cloneCount;
      this.arena.appendChild(track);

      track.addEventListener('transitionend', (e) => {
        if (e.target === track && e.propertyName === 'transform') {
          this._normalizeTrackIndexIfNeeded();
        }
      });
    }

    _getTrackGeometry() {
      const activeCard = this.cards[this.trackIndex];
      if (!activeCard) {
        return { baseX: 0, stepPx: 280 };
      }

      const arenaW = this.arena.clientWidth || 720;
      const cardCenter = activeCard.offsetLeft + activeCard.offsetWidth / 2;
      const baseX = arenaW / 2 - cardCenter;
      const stepPx =
        this.cards.length > 1
          ? Math.max(1, this.cards[1].offsetLeft - this.cards[0].offsetLeft)
          : Math.max(1, activeCard.offsetWidth + 18);

      return { baseX, stepPx };
    }

    _updateTrackLayout(animate, dragDx = null) {
      if (!this.track || !this.cards.length) return;
      const { baseX, stepPx } = this._getTrackGeometry();
      if (typeof dragDx === 'number') {
        this._renderDragLayout(baseX, stepPx, dragDx);
      } else {
        this._renderRestLayout(baseX, animate);
      }
    }

    _renderDragLayout(baseX, stepPx, dragDx) {
      const clampedDx = Math.max(-stepPx, Math.min(stepPx, dragDx));
      const dragRatio = clampedDx / stepPx;
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark-gallery';
      const sideOpacity = isDark ? 0.82 : 0.6;
      const currentTrackX = baseX + clampedDx;

      this.track.classList.remove('is-snapping');
      this.track.classList.add('is-dragging');
      this.track.style.transform = `translate3d(${currentTrackX.toFixed(2)}px, 0, 0)`;
      this._syncCardLightOffsets(currentTrackX);

      this.cards.forEach((card, t) => {
        const effective = (t - this.trackIndex) + dragRatio;
        const dist = Math.abs(effective);
        const blur =
          dist <= 1
            ? dist * 1.6
            : 1.6 + Math.min(dist - 1, 1) * 1.6;
        const opacity =
          dist <= 1
            ? 1 - dist * (1 - sideOpacity)
            : Math.max(0, sideOpacity * (1 - Math.min(dist - 1, 1)));

        card.classList.remove('is-snapping');
        card.classList.add('is-dragging');
        card.style.setProperty('--card-blur', `${blur.toFixed(2)}px`);
        card.style.setProperty('--card-brightness', '1');
        card.style.setProperty('--card-saturate', '1');
        card.style.setProperty('--card-opacity', opacity.toFixed(3));
        card.style.zIndex = dist < 0.5 ? '3' : dist < 1.5 ? '2' : '1';
      });
    }

    _renderRestLayout(baseX, animate) {
      if (!animate) {
        this.track.classList.add('is-snapping');
      }
      this.track.classList.remove('is-dragging');
      this.track.style.transform = `translate3d(${baseX.toFixed(2)}px, 0, 0)`;
      this._syncCardLightOffsets(baseX);

      this.cards.forEach((card, t) => {
        if (!animate) {
          card.classList.add('is-snapping');
        }
        card.classList.remove('is-dragging');
        card.style.removeProperty('--card-blur');
        card.style.removeProperty('--card-brightness');
        card.style.removeProperty('--card-saturate');
        card.style.removeProperty('--card-opacity');
        card.style.zIndex = '';

        const diff = t - this.trackIndex;
        const offsetStr = diff === 0 ? '0' : diff === -1 ? '-1' : diff === 1 ? '1' : 'hidden';

        card.dataset.offset = offsetStr;
        card.style.pointerEvents = Math.abs(diff) <= 1 ? 'auto' : 'none';
        card.setAttribute('aria-hidden', Math.abs(diff) <= 1 ? 'false' : 'true');

        if (diff === 0) {
          card.setAttribute('aria-current', 'true');
        } else {
          card.removeAttribute('aria-current');
        }
      });

      if (!animate) {
        void this.track.offsetWidth;
        this.track.classList.remove('is-snapping');
        this.cards.forEach((card) => card.classList.remove('is-snapping'));
      }
    }

    _normalizeTrackIndexIfNeeded() {
      if (this.rebaseTimer) {
        global.clearTimeout(this.rebaseTimer);
        this.rebaseTimer = null;
      }

      const n = this.exhibitions.length;
      if (this.cloneCount <= 0 || n <= 1) return;

      let rebased = false;
      if (this.trackIndex >= this.cloneCount + n) {
        this.trackIndex -= n;
        rebased = true;
      } else if (this.trackIndex < this.cloneCount) {
        this.trackIndex += n;
        rebased = true;
      }

      if (rebased) {
        this._updateTrackLayout(false);
      }
    }

    _updateMetaPanel() {
      const exh = this.getActiveExhibition();
      if (!exh) return;

      const numStr = String(this.activeIndex + 1).padStart(2, '0');
      const totalStr = String(this.exhibitions.length).padStart(2, '0');

      this.counterEl.textContent = `${numStr} / ${totalStr}`;
      this.metaPanelEl.dataset.titleStyle = exh.titleWall.style || '';
      this.metaTitleEnEl.replaceChildren();
      exh.titleWall.lines.forEach((line, index) => {
        const span = document.createElement('span');
        span.className = 'exhibition-title-line';
        span.textContent = line;
        if (index > 0) this.metaTitleEnEl.append(' ');
        this.metaTitleEnEl.append(span);
      });
      this.metaTitleKrEl.textContent = exh.titleWall.koreanTitle;
      this.metaBylineEl.textContent = exh.poster.period;
    }

    _step(delta) {
      const n = this.exhibitions.length;
      if (n <= 1 || !delta) return;

      this._normalizeTrackIndexIfNeeded();
      this.trackIndex += delta;
      this.activeIndex = (((this.activeIndex + delta) % n) + n) % n;

      this._updateTrackLayout(true);
      this._updateMetaPanel();

      this.rebaseTimer = global.setTimeout(() => {
        this._normalizeTrackIndexIfNeeded();
      }, 689);
    }

    setActiveIndex(nextIdx) {
      const n = this.exhibitions.length;
      if (!n) return;

      const normalized = ((nextIdx % n) + n) % n;
      if (normalized === this.activeIndex) return;

      const forward = (normalized - this.activeIndex + n) % n;
      const backward = (this.activeIndex - normalized + n) % n;

      if (forward === 1) {
        this._step(1);
        return;
      }
      if (backward === 1) {
        this._step(-1);
        return;
      }

      this._normalizeTrackIndexIfNeeded();
      this.activeIndex = normalized;
      this.trackIndex = this.cloneCount + normalized;
      this._updateTrackLayout(true);
      this._updateMetaPanel();
    }

    next() {
      this._step(1);
    }

    prev() {
      this._step(-1);
    }

    enterCurrent() {
      const exh = this.getActiveExhibition();
      if (exh && this.onEnter) {
        this.onEnter(exh);
      }
    }

    _bindEvents() {
      this.btnPrev.addEventListener('click', () => this.prev());
      this.btnNext.addEventListener('click', () => this.next());
      this.btnEnter.addEventListener('click', () => this.enterCurrent());
      this._bindPrefetchEvents();
      this._bindPointerDrag();
      this._bindWheelAndResize();
    }

    _bindPrefetchEvents() {
      const prefetchActive = () => {
        const exh = this.getActiveExhibition();
        if (exh?.slug) global.ExhibitionStore?.prefetch(exh.slug);
      };
      this.btnEnter.addEventListener('pointerenter', prefetchActive);
      this.btnEnter.addEventListener('focus', prefetchActive);
      this.arena.addEventListener('pointerover', (e) => {
        if (e.target.closest('.poster-card[data-offset="0"]')) {
          prefetchActive();
        }
      });
    }

    _bindPointerDrag() {
      this.arena.addEventListener('pointerdown', (e) => {
        if (!e.isPrimary || this.dragState.active || this.cards.length === 0) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;

        const pressedCard = e.target.closest('.poster-card');
        if (!pressedCard && e.pointerType === 'mouse') return;

        this._normalizeTrackIndexIfNeeded();

        this.dragState = {
          active: true,
          startX: e.clientX,
          startY: e.clientY,
          dx: 0,
          startTime: performance.now(),
          axis: null,
          pointerId: e.pointerId,
          pressedCard
        };
        this.arena.setPointerCapture(e.pointerId);
      });

      this.arena.addEventListener('pointermove', (e) => {
        if (!this.dragState.active || this.dragState.pointerId !== e.pointerId) return;
        const dx = e.clientX - this.dragState.startX;
        const dy = e.clientY - this.dragState.startY;
        if (this.dragState.axis === null) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
          this.dragState.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
        }
        if (this.dragState.axis !== 'x' || this.exhibitions.length < 2) return;

        this.dragState.dx = dx;
        this._updateTrackLayout(false, dx);
      });

      const finishDrag = (e) => {
        if (!this.dragState.active || this.dragState.pointerId !== e.pointerId) return;
        const dx = this.dragState.dx;
        const elapsed = Math.max(1, performance.now() - this.dragState.startTime);
        const velocity = Math.abs(dx) / elapsed;
        const axis = this.dragState.axis;
        const pressedCard = this.dragState.pressedCard;

        this.dragState.active = false;
        this.dragState.dx = 0;
        this.dragState.pressedCard = null;

        try {
          if (this.arena.hasPointerCapture(e.pointerId)) {
            this.arena.releasePointerCapture(e.pointerId);
          }
        } catch (_err) {
          // Ignore if capture was already released
        }

        if (e.type !== 'pointerup') {
          if (axis === 'x') this._updateTrackLayout(true);
          return;
        }

        if (axis === null) {
          if (pressedCard) {
            const offset = pressedCard.dataset.offset;
            if (offset === '0') this.enterCurrent();
            else if (offset === '-1') this.prev();
            else if (offset === '1') this.next();
          }
          return;
        }

        if (axis !== 'x' || this.exhibitions.length < 2) return;

        const swipeDistance = e.pointerType === 'touch' ? Math.min(54, this.arena.clientWidth * 0.12) : 54;
        if (dx <= -swipeDistance || (dx < -20 && velocity > 0.38)) {
          this.next();
        } else if (dx >= swipeDistance || (dx > 20 && velocity > 0.38)) {
          this.prev();
        } else {
          this._updateTrackLayout(true);
        }
      };

      this.arena.addEventListener('pointerup', finishDrag);
      this.arena.addEventListener('pointercancel', finishDrag);
      this.arena.addEventListener('lostpointercapture', finishDrag);
    }

    _bindWheelAndResize() {
      this.arena.addEventListener(
        'wheel',
        (e) => {
          const now = performance.now();
          if (now < this.wheelLockUntil) return;
          const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          if (Math.abs(delta) < 18) return;
          e.preventDefault();
          this.wheelLockUntil = now + 320;
          if (delta > 0) this.next();
          else this.prev();
        },
        { passive: false }
      );

      global.addEventListener('resize', () => {
        if (this.cards.length) {
          this._normalizeTrackIndexIfNeeded();
          this._updateTrackLayout(false);
        }
      });
    }
  }

  global.PosterStackController = new PosterStackController();
})(window);
