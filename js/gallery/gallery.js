(function (global) {
  'use strict';

  const reducedMotion = global.matchMedia('(prefers-reduced-motion: reduce)');
  const WALK_MS = 960;
  const SETTLE_MS = 540;

  function hexLuminance(hex) {
    const clean = String(hex || '').replace('#', '');
    if (clean.length !== 6) return null;
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  /** The curator's visible tour determines the order of the wall and its guide. */
  class GalleryController {
    constructor() {
      this.stage = document.getElementById('gallery-stage');
      this.camera = document.getElementById('gallery-camera');
      this.viewport = document.getElementById('gallery-viewport');
      this.track = document.getElementById('gallery-wall-track');
      this.scrubber = document.getElementById('gallery-scrubber');
      this.wallStatus = document.getElementById('gallery-wall-status');
      this.btnPrev = document.getElementById('btn-wall-prev');
      this.btnNext = document.getElementById('btn-wall-next');

      this.exhibition = null;
      this.virtualStations = [];
      this.stationEls = [];
      this.scrubberTicks = [];
      this.activeIndex = 0;

      this.onReplayEntrance = null;
      this.onBackToArchive = null;
      this.onStationChange = null;
      this.drag = null;
      this.walk = null;
      this.quietTimer = 0;
      this.wheelAccum = 0;
      this.wheelLastTime = 0;
      this.wheelLocked = false;
      this.nearTimer = 0;

      this.placardSizeObserver = global.ResizeObserver && new ResizeObserver((entries) => {
        entries.forEach(({ target }) => {
          this._syncPlacardSurface(target);
        });
      });
      this.wallSizeObserver = global.ResizeObserver && new ResizeObserver((entries) => {
        entries.forEach(({ target }) => {
          const wall = target.querySelector(':scope > .layout-positioned');
          if (wall) this._fitPositionedWall(wall);
        });
      });
      this.layoutViewport = global.matchMedia(global.GalleryLayout.mobileQuery);
      this.compactViewport = global.matchMedia(global.GalleryLayout.compactQuery);
      this.layoutViewport.addEventListener('change', () => {
        this.virtualStations.forEach(({ station }, index) => {
          const wall = this.stationEls[index].querySelector(':scope > .layout-positioned');
          if (wall) this._positionArtwork(wall, station);
        });
        this._syncAllPlacards();
        if (global.GalleryLighting) global.GalleryLighting.refresh();
      });
      this._bindEvents();
    }

    mount(exhibition, callbacks) {
      this.exhibition = exhibition;
      this.onReplayEntrance = callbacks && callbacks.onReplayEntrance;
      this.onBackToArchive = callbacks && callbacks.onBackToArchive;
      this.onStationChange = callbacks && callbacks.onStationChange;
      this.walk?.cancel();
      this.drag = null;
      this.viewport.classList.remove('is-dragging');
      this.wheelAccum = 0;
      this.wheelLastTime = 0;
      this.wheelLocked = false;
      global.clearTimeout(this.nearTimer);

      this.virtualStations = this._buildVirtualStations(exhibition);
      this.placardSizeObserver?.disconnect();
      this.wallSizeObserver?.disconnect();
      this._renderTrack();
      this._syncAllPlacards();
      global.ViewUtils.whenFontsPending(() => {
        if (this.exhibition === exhibition) this._syncAllPlacards();
      });
      this._renderScrubber();
      this.syncThemeContrast({ skipLightingRefresh: true });

      this.activeIndex = 0;
      const initialIndex = this.virtualStations.findIndex(({ station }) => station && station.id === callbacks?.stationId);
      this.goTo(Math.max(0, initialIndex), { immediate: true });

      if (global.GalleryLighting) {
        global.GalleryLighting.mount(
          this.viewport,
          this.stationEls,
          this.virtualStations,
          () => this.activeIndex,
          { deferRest: Boolean(callbacks && callbacks.deferBackgroundLighting) }
        );
      }
    }

    syncThemeContrast(options) {
      if (!this.exhibition) return;
      const currentTheme = document.documentElement.getAttribute('data-theme');
      let safeAccent = this.exhibition.theme.accentColor;
      if (currentTheme === 'warm-gallery' && this.exhibition.theme.wallPreset === 'dark-gallery') {
        safeAccent = '#2b2824';
      } else if (currentTheme === 'dark-gallery' && this.exhibition.theme.wallPreset === 'warm-gallery') {
        const lum = hexLuminance(safeAccent);
        if (lum !== null && lum < 0.35) {
          safeAccent = '#d6dad7';
        }
      }

      this.stationEls.forEach((el) => {
        el.style.setProperty('--station-accent', safeAccent);
      });

      // Theme changes swap wall/floor materials and light presets → re-light.
      if (!(options && options.skipLightingRefresh) && global.GalleryLighting) {
        global.GalleryLighting.refresh();
      }
    }

    _buildVirtualStations(exh) {
      const stations = new Map(exh.stations.map((station) => [station.id, station]));
      const labels = { title: '전시 입구', statement: '작가의 말', credits: '크레디트' };
      return exh.tour.filter((step) => step.visible).map(({ type, stationId }) => {
        const station = stations.get(stationId);
        const label = station
          ? station.placard.title || station.roomLabel || '작품'
          : labels[type];
        return { type, label, station, exh };
      });
    }

    _renderTrack() {
      this.track.innerHTML = '';
      this.stationEls = [];

      this.virtualStations.forEach((item, idx) => {
        const section = document.createElement('section');
        section.className = 'exhibit-station';
        section.dataset.index = String(idx);
        section.dataset.type = item.type;
        section.inert = true;

        const spotlight = document.createElement('div');
        spotlight.className = 'station-spotlight';
        spotlight.setAttribute('aria-hidden', 'true');
        section.appendChild(spotlight);

        if (item.type === 'title') {
          section.appendChild(this._createTitleWall(item.exh));
        } else if (item.type === 'statement') {
          section.appendChild(this._createStatementWall(item.exh));
        } else if (item.type === 'artwork') {
          section.appendChild(this._createArtworkWall(item.station, item.exh, idx));
        } else {
          section.appendChild(this._createCreditsWall(item.exh));
        }

        this.track.appendChild(section);
        this.stationEls.push(section);
        if (section.querySelector(':scope > .layout-positioned')) this.wallSizeObserver?.observe(section);
      });
    }

    _createTitleWall(exh) {
      const wrap = document.createElement('div');
      wrap.className = 'station-title-wall';
      wrap.dataset.titleStyle = exh.titleWall.style || '';

      wrap.innerHTML = `
        <div class="title-wall-row">
          <h1 class="title-wall-display" lang="en"></h1>
          <div class="title-wall-sidemeta"></div>
        </div>
        <div class="title-wall-sub">
          <span class="title-wall-korean"></span>
          <span></span>
        </div>
      `;
      const heading = wrap.querySelector('h1');
      global.ViewUtils.appendTitleLines(heading, exh.titleWall.lines, 'title-wall-line exhibition-title-line');
      const meta = wrap.querySelector('.title-wall-sidemeta');
      (exh.titleWall.sideMetaLines || []).forEach((line) => {
        const span = document.createElement('span');
        span.textContent = line;
        meta.append(span);
      });
      wrap.querySelector('.title-wall-korean').textContent = exh.titleWall.koreanTitle;
      wrap.querySelector('.title-wall-sub span:last-child').textContent = exh.titleWall.period;

      return wrap;
    }

    _createStatementWall(exh) {
      const st = exh.artistStatement;
      const wrap = document.createElement('article');
      wrap.className = 'station-statement-wall';
      wrap.tabIndex = 0;
      wrap.setAttribute('aria-label', st.heading || '작가의 말');

      wrap.innerHTML = `
        <p class="statement-kicker">ARTIST'S STATEMENT</p>
        <h2 class="statement-heading"></h2>
        <div class="statement-paragraphs"></div>
        <p class="statement-signature"></p>
      `;
      wrap.querySelector('h2').textContent = st.heading || '작가의 말';
      const paragraphs = wrap.querySelector('.statement-paragraphs');
      (st.paragraphs || []).slice(0, 2).forEach((text) => {
        const paragraph = document.createElement('p');
        paragraph.textContent = text;
        paragraphs.append(paragraph);
      });
      const signature = wrap.querySelector('.statement-signature');
      signature.textContent = st.artistName ? '— ' + st.artistName : '';
      if (st.quote) {
        const quote = document.createElement('blockquote');
        quote.className = 'statement-quote';
        quote.textContent = '"' + st.quote + '"';
        signature.before(quote);
      }

      return wrap;
    }

    _createArtworkWall(station, exh, stationIdx = 0) {
      const stage = document.createElement('div');
      const layout = global.GalleryLayout;
      const layoutName = station.layout || 'single-hero';
      stage.className = `station-artwork-stage layout-${layoutName}`;
      const positioned = layout.isPositioned(layoutName);
      stage.classList.toggle('layout-positioned', positioned);
      const ratio = layout.presets[layoutName]?.ratio;
      if (!positioned && ratio) stage.style.setProperty('--panel-ratio', String(ratio));

      const collection = document.createElement('div');
      collection.className = 'artwork-collection';

      const panels = station.panels || [];
      const photos = panels.filter((panel) => panel.src || panel.thumbSrc);
      panels.forEach((panel, pIdx) => {
        collection.appendChild(this._createArtworkPanel(panel, pIdx, station, exh, stationIdx, photos));
      });
      stage.appendChild(collection);

      if (station.placardVisible !== false) {
        const placardBtn = this._createPlacardButton(station, exh);
        stage.appendChild(placardBtn);
        this.placardSizeObserver?.observe(placardBtn);
      }
      if (positioned) this._positionArtwork(stage, station);
      return stage;
    }

    _createArtworkPanel(panel, pIdx, station, exh, stationIdx, photos) {
      if (!panel.src && !panel.thumbSrc) {
        const placeholder = document.createElement('div');
        placeholder.className = 'artwork-panel artwork-placeholder';
        placeholder.dataset.layoutKey = panel.id;
        placeholder.textContent = '사진 없음';
        return placeholder;
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'artwork-panel canvas-print';
      btn.dataset.layoutKey = panel.id;
      btn.setAttribute('aria-label', `${panel.title} 확대`);
      btn.setAttribute('aria-haspopup', 'dialog');

      const img = document.createElement('img');
      img.draggable = false;
      img.src = panel.thumbSrc || panel.src;
      img.alt = panel.title || station.placard.title;
      img.loading = 'eager';
      img.decoding = 'async';
      img.fetchPriority = stationIdx <= 3 ? 'high' : 'low';
      if (global.ArtFallback) {
        global.ArtFallback.attach(
          img,
          exh.poster.paletteHint || 'sunlit-shore',
          exh.poster.styleHint || 'coastal',
          panel.id || `${station.id}-${pIdx}`
        );
      }

      btn.appendChild(img);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._finishWallSlide();
        global.PhotoLightbox.open(photos, photos.indexOf(panel), {
          paletteHint: exh.poster.paletteHint,
          styleHint: exh.poster.styleHint,
          sourceEl: btn
        });
      });
      return btn;
    }

    _createPlacardButton(station, exh) {
      const p = station.placard || {};
      const placardBtn = document.createElement('button');
      placardBtn.type = 'button';
      placardBtn.className = 'wall-label';
      placardBtn.dataset.layoutKey = global.GalleryLayout.PLACARD;
      placardBtn.setAttribute('aria-label', `${p.title || '작품'} 설명 확대`);
      placardBtn.setAttribute('aria-expanded', 'false');

      placardBtn.appendChild(global.GalleryPlacard.createSurface(p));
      placardBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (global.PlacardZoomController.isOpen) return;
        this._finishWallSlide();
        global.PlacardZoomController.open(station, placardBtn, exh);
      });
      return placardBtn;
    }

    _syncPlacardSurface(labelEl) {
      const surface = labelEl?.querySelector(':scope > .wall-label-surface');
      if (!surface) return;

      const BASE_W = 680;
      const BASE_MIN_H = 300;
      const BASE_MAX_H = 480;
      const CUSTOM_MAX_W = 920;

      if (labelEl.closest('.layout-positioned:not(.is-compact-placard)')) {
        labelEl.style.height = '';
        const labelW = labelEl.clientWidth;
        const labelH = labelEl.clientHeight;
        if (!labelW || !labelH) return;
        const scale = Math.max(
          labelW / CUSTOM_MAX_W,
          Math.min(labelW / BASE_W, labelH / BASE_MIN_H)
        );
        surface.style.width = `${(labelW / scale).toFixed(2)}px`;
        surface.style.height = `${(labelH / scale).toFixed(2)}px`;
        surface.style.minHeight = '0px';
        surface.style.maxHeight = 'none';
        labelEl.style.setProperty('--placard-scale', scale.toFixed(6));
        return;
      }

      const labelW = labelEl.clientWidth;
      if (!labelW) return;
      surface.style.width = `${BASE_W}px`;
      surface.style.height = '';
      surface.style.minHeight = `${BASE_MIN_H}px`;
      surface.style.maxHeight = `${BASE_MAX_H}px`;

      const scale = labelW / BASE_W;
      const surfaceH = Math.max(BASE_MIN_H, Math.min(BASE_MAX_H, surface.offsetHeight || BASE_MIN_H));
      const nextHeight = `${(surfaceH * scale).toFixed(2)}px`;
      if (labelEl.style.height !== nextHeight) {
        labelEl.style.height = nextHeight;
      }
      labelEl.style.setProperty('--placard-scale', scale.toFixed(6));
      labelEl.parentElement?.style.setProperty('--wall-label-height', `${labelEl.offsetHeight}px`);
    }

    _syncAllPlacards() {
      this.track.querySelectorAll('.wall-label').forEach((labelEl) => {
        this._syncPlacardSurface(labelEl);
      });
    }

    _positionArtwork(root, station) {
      const layout = global.GalleryLayout;
      const mobile = this.layoutViewport.matches;
      const boxes = station.layout === 'custom'
        ? (mobile ? station.mobile || layout.mobileBoxes(station) : station.desktop)
        : (mobile ? layout.mobileBoxes(station) : layout.desktopBoxes(station));
      root._layoutBoxes = boxes;
      root.querySelectorAll('[data-layout-key]').forEach((node) => {
        const box = boxes[node.dataset.layoutKey];
        node.hidden = !box;
        if (box) layout.position(node, box);
      });
      root.classList.remove('is-compact-placard');
      this._fitPositionedWall(root);
    }

    // Move a placard that would render too small out of its coordinates and beside the works.
    _fitPositionedWall(stage) {
      const layout = global.GalleryLayout;
      const boxes = stage._layoutBoxes;
      const stationEl = stage.parentElement;
      if (!boxes || !stationEl) return;
      const style = global.getComputedStyle(stationEl);
      const contentW = stationEl.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const contentH = stationEl.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      if (contentW <= 0 || contentH <= 0) return;

      const ratio = layout.WALL_RATIO[this.layoutViewport.matches ? 'mobile' : 'desktop'];
      const placard = boxes[layout.PLACARD];
      const bounds = layout.artBounds(boxes);
      const compact = Boolean(this.compactViewport.matches && placard && bounds &&
        layout.placardTooSmall(placard, Math.min(contentW * .94, contentH * .93 * ratio), ratio));
      const wasCompact = stage.classList.contains('is-compact-placard');
      if (compact === wasCompact) return;

      stage.classList.toggle('is-compact-placard', compact);
      const placed = compact ? layout.normalizeBoxes(boxes, bounds) : boxes;
      stage.querySelectorAll('.artwork-panel[data-layout-key]').forEach((node) => {
        const box = placed[node.dataset.layoutKey];
        if (box) layout.position(node, box);
      });
      if (compact) stage.style.setProperty('--art-ratio', String(bounds.w * ratio / bounds.h));
      else stage.style.removeProperty('--art-ratio');

      const labelEl = stage.querySelector(':scope > .wall-label');
      // The lighting layer's ResizeObserver on the stage and its parts re-renders the station.
      if (labelEl) this._syncPlacardSurface(labelEl);
    }

    _createCreditsWall(exh) {
      const c = exh.credits;
      const wrap = document.createElement('div');
      wrap.className = 'station-credit-wall';

      wrap.innerHTML = `
        <blockquote class="credit-quote"></blockquote>
        <p class="credit-line"></p>
        <div class="credit-actions">
          <button type="button" class="btn-credit-link btn-restart-walk">처음부터 다시</button>
          <button type="button" class="btn-credit-link btn-return-posters">포스터 목록</button>
        </div>
      `;

      wrap.querySelector('.credit-quote').textContent = c.closingQuote ? '"' + c.closingQuote + '"' : '';
      wrap.querySelector('.credit-line').textContent = [c.artist, c.curator, c.period, c.totalWorks].filter(Boolean).join(' · ');
      wrap.querySelector('.btn-restart-walk').addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.onReplayEntrance) this.onReplayEntrance();
      });

      wrap.querySelector('.btn-return-posters').addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.onBackToArchive) this.onBackToArchive();
      });

      return wrap;
    }

    _renderScrubber() {
      delete this.wallStatus.dataset.index;
      this.wallStatus.replaceChildren();
      this.scrubber.innerHTML = '';
      this.scrubberTicks = [];

      this.virtualStations.forEach((item, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'scrubber-tick';
        btn.setAttribute('aria-label', `${idx + 1}. ${item.label} 이동`);
        btn.addEventListener('pointerenter', (e) => {
          if (e.pointerType === 'mouse') this._showLocation(idx);
        });
        btn.addEventListener('pointerleave', () => this._showLocation(this.activeIndex));
        btn.addEventListener('focus', () => this._showLocation(idx));
        btn.addEventListener('blur', () => this._showLocation(this.activeIndex));
        btn.addEventListener('click', () => this.goTo(idx));
        this.scrubber.appendChild(btn);
        this.scrubberTicks.push(btn);
      });
    }

    _computeCenterOffset(index) {
      const stationEl = this.stationEls[index];
      if (!stationEl) return 0;
      return this.viewport.clientWidth / 2 - (stationEl.offsetLeft + stationEl.offsetWidth / 2);
    }

    _showLocation(index) {
      const item = this.virtualStations[index];
      if (!item || this.wallStatus.dataset.index === String(index)) return;
      this.wallStatus.dataset.index = String(index);
      const number = document.createElement('span');
      number.className = 'wall-number';
      const { pad2 } = global.ViewUtils;
      number.textContent = `${pad2(index + 1)} / ${pad2(this.virtualStations.length)}`;
      this.wallStatus.replaceChildren(number, item.label);
    }

    _updateGuide() {
      this._showLocation(this.activeIndex);
      const current = this.scrubberTicks[this.activeIndex];
      // Scroll just the guide, never the viewport or an embedding preview editor.
      this.scrubber.scrollLeft = current.offsetLeft + (current.offsetWidth - this.scrubber.clientWidth) / 2;
    }

    _showControls() {
      global.clearTimeout(this.quietTimer);
      this.stage.classList.remove('is-viewing');
      if (this.virtualStations[this.activeIndex]?.type !== 'artwork') return;
      this.quietTimer = global.setTimeout(() => {
        if (this.stage.inert || this.drag || global.PlacardZoomController.isOpen) return;
        if (this.stage.querySelector('button:focus-visible')) return;
        if (global.matchMedia('(hover: hover)').matches &&
            this.stage.querySelector('.gallery-nav button:hover, .gallery-scrubber:hover, .wall-edge-arrow:hover')) return;
        this.stage.classList.add('is-viewing');
      }, 3600);
    }

    _pruneNearStations() {
      global.clearTimeout(this.nearTimer);
      this.nearTimer = 0;
      this.stationEls.forEach((el, idx) => {
        el.classList.toggle('is-near', Math.abs(idx - this.activeIndex) <= 1);
      });
      global.GalleryLighting?.resumeBackground(this.activeIndex);
    }

    // The wall, lighting and floor are one surface. Turn slightly toward the
    // destination during a step, returning to a square-on view for reading.
    _walkTo(index, previous, immediate) {
      this.walk?.cancel();
      const distance = index - previous;
      const duration = this.drag || !distance ? SETTLE_MS : WALK_MS;
      // A guide jump skips the intervening rooms instead of racing through them.
      const animate = !immediate && !reducedMotion.matches && Math.abs(distance) <= 1;
      global.GalleryLighting?.ensureRendered(index);
      if (animate) {
        global.GalleryLighting?.pauseBackground();
        this.stationEls[index].classList.add('is-near');
        this.track.style.setProperty('--walk-duration', `${duration}ms`);
        if (distance && !this.drag && this.camera.animate) {
          const turn = (angle, scale) => ({
            transform: `perspective(160vw) rotateY(${angle * distance}deg) scale(${scale})`,
            transformOrigin: '50% 45%',
            easing: 'ease-in-out'
          });
          this.walk = this.camera.animate([
            turn(0, 1), turn(2.8, 1.025), turn(-1.5, 1.018), turn(0, 1)
          ], { duration });
        }
        global.clearTimeout(this.nearTimer);
        this.nearTimer = global.setTimeout(() => this._pruneNearStations(), duration + 80);
      } else {
        this._pruneNearStations();
      }

      this.track.classList.toggle('is-animating', animate);
      this.track.style.transform = `translate3d(${this._computeCenterOffset(index)}px, 0, 0)`;
    }

    goTo(index, options) {
      const n = this.virtualStations.length;
      if (!n) return;
      const clamped = Math.max(0, Math.min(index, n - 1));
      if (global.PlacardZoomController?.isOpen && clamped !== this.activeIndex) {
        global.PlacardZoomController.close({ immediate: true });
      }
      const prevIndex = this.activeIndex;
      if (prevIndex !== clamped && this.onStationChange) {
        this.onStationChange();
      }
      const focused = document.activeElement;
      if (
        (this.activeIndex !== clamped && this.stationEls[this.activeIndex]?.contains(focused)) ||
        (clamped === 0 && focused === this.btnPrev) ||
        (clamped === n - 1 && focused === this.btnNext)
      ) {
        this.viewport.focus({ preventScroll: true });
      }
      this.activeIndex = clamped;

      this._walkTo(clamped, prevIndex, options?.immediate);
      this.stationEls.forEach((el, idx) => {
        el.classList.toggle('is-active', idx === clamped);
        el.inert = idx !== clamped;
      });
      this.scrubberTicks.forEach((btn, idx) => {
        btn.classList.toggle('is-active', idx === clamped);
        if (idx === clamped) {
          btn.setAttribute('aria-current', 'location');
        } else {
          btn.removeAttribute('aria-current');
        }
      });
      this._updateGuide();
      this._showControls();

      this.btnPrev.disabled = clamped === 0;
      this.btnNext.disabled = clamped === n - 1;
    }

    step(delta) {
      if (!this.drag && !this.virtualStations[this.activeIndex + delta]) return;
      this.goTo(this.activeIndex + delta);
    }

    finishSlide() {
      this._finishWallSlide();
    }

    _finishWallSlide() {
      this.walk?.cancel();
      this.track.getAnimations().forEach((animation) => animation.finish());
      this.track.classList.remove('is-animating');
      this._pruneNearStations();
    }

    openCurrentPlacard() {
      if (global.PlacardZoomController.isOpen) return;
      const current = this.virtualStations[this.activeIndex];
      const stationEl = this.stationEls[this.activeIndex];
      if (!current || current.type !== 'artwork' || !stationEl) return;
      const labelEl = stationEl.querySelector(':scope > .station-artwork-stage > .wall-label');
      if (labelEl) {
        this._finishWallSlide();
        global.PlacardZoomController.open(current.station, labelEl, current.exh);
      }
    }

    _bindEvents() {
      this.btnPrev.addEventListener('click', () => this.step(-1));
      this.btnNext.addEventListener('click', () => this.step(1));

      // Finish a wall slide before a newly focused control must be visible.
      this.track.addEventListener('focusin', () => this._finishWallSlide());
      this.track.addEventListener('transitionend', (e) => {
        if (e.target === this.track && e.propertyName === 'transform') {
          this._pruneNearStations();
        }
      });

      for (const event of ['pointermove', 'pointerdown', 'focusin', 'keydown', 'wheel']) {
        this.stage.addEventListener(event, () => this._showControls(), { passive: true });
      }
      this._bindPointerDrag();
      this._bindWheelNavigation();

      global.addEventListener('resize', () => {
        if (this.virtualStations.length) {
          this.goTo(this.activeIndex, { immediate: true });
        }
      });
    }

    _bindPointerDrag() {
      this.viewport.addEventListener('pointerdown', (e) => {
        if (!e.isPrimary || e.button !== 0 || this.drag || global.PlacardZoomController.isOpen) return;
        if (e.target.closest('.placard-sharp-layer')) return;
        if (e.target.closest('button:not(.artwork-panel)')) return;
        this.drag = {
          pointerId: e.pointerId, x: e.clientX, y: e.clientY, dx: 0,
          startTime: performance.now(), horizontal: false
        };
      });

      this.viewport.addEventListener('pointermove', (e) => {
        const drag = this.drag;
        if (drag?.pointerId !== e.pointerId) return;
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (!drag.horizontal) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
          if (Math.abs(dy) > Math.abs(dx)) {
            this.drag = null;
            return;
          }
          // Delay capture until the direction is known. A tap still reaches the print.
          drag.horizontal = true;
          this.viewport.setPointerCapture(e.pointerId);
          this._finishWallSlide();
          this.viewport.classList.add('is-dragging');
          global.GalleryLighting?.pauseBackground();
          drag.origin = this._computeCenterOffset(this.activeIndex);
        }

        const neighbor = this.activeIndex - Math.sign(dx);
        if (this.stationEls[neighbor]) global.GalleryLighting?.ensureRendered(neighbor);
        drag.dx = dx;
        const offset = this.stationEls[neighbor] ? dx : 20 * Math.tanh(dx / 100);
        this.track.style.transform = `translate3d(${drag.origin + offset}px, 0, 0)`;
      });

      const finish = (e) => {
        const drag = this.drag;
        if (drag?.pointerId !== e.pointerId) return;
        if (drag.horizontal) {
          this.viewport.classList.remove('is-dragging');
          const travel = Math.abs(drag.dx);
          const velocity = travel / Math.max(1, performance.now() - drag.startTime);
          const threshold = Math.min(140, this.viewport.clientWidth * 0.14);
          const advance = e.type === 'pointerup' && (travel > threshold || (travel > 32 && velocity > 0.45));
          this.step(advance ? -Math.sign(drag.dx) : 0);
        }
        this.drag = null;
      };
      global.addEventListener('pointerup', finish);
      global.addEventListener('pointercancel', finish);
      this.viewport.addEventListener('lostpointercapture', (e) => {
        if (e.target === this.viewport) finish(e);
      });
    }

    _bindWheelNavigation() {
      this.viewport.addEventListener(
        'wheel',
        (e) => {
          if (e.ctrlKey || this.drag || global.PlacardZoomController.isOpen || global.PhotoLightbox.isOpen) return;

          const text = e.target.closest('.station-statement-wall, .station-title-wall, .station-credit-wall');
          if (text && Math.abs(e.deltaY) > Math.abs(e.deltaX) &&
              text.scrollHeight > text.clientHeight && getComputedStyle(text).overflowY === 'auto') {
            return;
          }

          e.preventDefault();

          const now = performance.now();
          const idle = now - this.wheelLastTime;
          this.wheelLastTime = now;
          // A trackpad flick sends a long tail of decreasing deltas.
          if (idle >= 160) {
            this.wheelLocked = false;
            this.wheelAccum = 0;
          }
          if (this.wheelLocked) return;
          const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.viewport.clientHeight : 1;
          const delta = global.ViewUtils.dominantWheelDelta(e) * unit;
          if (delta * this.wheelAccum < 0) this.wheelAccum = 0;
          this.wheelAccum += delta;

          if (Math.abs(this.wheelAccum) >= 55) {
            const dir = this.wheelAccum > 0 ? 1 : -1;
            this.wheelAccum = 0;
            this.wheelLocked = true;
            this.step(dir);
          }
        },
        { passive: false }
      );
    }
  }

  global.GalleryController = new GalleryController();
})(window);
