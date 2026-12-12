(function (global) {
  'use strict';

  const theme = global.ArchiveTheme;

  const stages = {
    archive: document.getElementById('archive-stage'),
    gallery: document.getElementById('gallery-stage')
  };

  const btnBackArchive = document.getElementById('btn-back-archive');
  const btnToggleTheme = document.getElementById('btn-toggle-theme');
  const archiveHeader = btnToggleTheme.parentElement;
  const galleryNav = document.querySelector('.gallery-nav');
  const reducedMotion = global.matchMedia('(prefers-reduced-motion: reduce)');
  const posterArena = document.getElementById('poster-stack-arena');
  const galleryViewport = document.getElementById('gallery-viewport');
  const photoDialog = document.getElementById('photo-lightbox');
  const archiveStatus = document.getElementById('archive-load');
  const archiveMessage = document.getElementById('archive-load-message');
  const archiveRetry = document.getElementById('archive-retry');
  const posterMeta = document.getElementById('poster-meta-panel');
  const preview = global.location.pathname.match(/^(\/admin(?:-[a-z0-9]{16,64})?)\/preview\/([^/]+)$/);
  let navigation = 0;
  let archiveLoaded = false;

  let currentView = 'archive';
  let activeExhibition = null;
  let archiveOpener = posterArena;
  let requestedTheme = theme.current();
  let themeRequest = 0;
  let themeTransition = null;
  let spotlightStage = null;
  let spotlightTimer = 0;
  let outgoingWall = null;

  function initWallGrainTile() {
    const size = 160;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = ctx.createImageData(size, size);
    const data = img.data;
    for (let i = 0; i < data.length; i += 4) {
      const n = Math.random() - 0.5;
      const lum = n > 0 ? 255 : 0;
      data[i] = lum;
      data[i + 1] = lum;
      data[i + 2] = lum;
      data[i + 3] = Math.round(Math.abs(n) * 2 * 180);
    }
    ctx.putImageData(img, 0, 0);
    document.documentElement.style.setProperty('--wall-grain-tile', `url("${canvas.toDataURL('image/png')}")`);
  }

  function applyTheme(preset, { skipSave = false, immediateLighting = false, view = null } = {}) {
    theme.updateButton(btnToggleTheme, theme.apply(preset, { persist: !skipSave }));

    global.GalleryController?.syncThemeContrast({ skipLightingRefresh: true });
    global.GalleryLighting?.refresh({ immediate: immediateLighting, view });
  }

  function clearSpotlight() {
    global.clearTimeout(spotlightTimer);
    if (spotlightStage) {
      delete spotlightStage.dataset.spotlightPhase;
      spotlightStage = null;
    }
  }

  function fadeOldWall(stage) {
    const selector = stage === stages.archive ? ':scope > .station-light-canvas'
      : '.exhibit-station.is-active > .station-light-canvas';
    const canvas = stage.querySelector(selector);
    if (!canvas?.classList.contains('is-ready') || typeof canvas.animate !== 'function') {
      return Promise.resolve();
    }

    const snapshot = canvas.cloneNode(false);
    snapshot.className = 'station-light-canvas is-ready theme-wall-snapshot';
    snapshot.getContext('2d').drawImage(canvas, 0, 0);
    canvas.after(snapshot);
    outgoingWall = snapshot;
    return snapshot.animate(
      [{ opacity: 1 }, { opacity: 0 }],
      { duration: 260, easing: 'ease-in-out', fill: 'forwards' }
    ).finished.finally(() => {
      snapshot.remove();
      if (outgoingWall === snapshot) outgoingWall = null;
    });
  }

  function cancelThemeEffects() {
    themeTransition?.skipTransition();
    themeTransition = null;
    delete document.documentElement.dataset.themeSwitching;
    outgoingWall?.remove();
    outgoingWall = null;
    clearSpotlight();
  }

  function toggleTheme() {
    requestedTheme = theme.other(requestedTheme);
    const nextTheme = requestedTheme;
    const request = ++themeRequest;
    const stage = stages[currentView];
    const root = document.documentElement;
    cancelThemeEffects();

    if (!stage || reducedMotion.matches || document.hidden) {
      applyTheme(nextTheme, { immediateLighting: true });
      return;
    }

    const ignite = nextTheme === 'dark-gallery';
    const update = () => {
      if (request !== themeRequest) return;
      if (ignite && stages[currentView] === stage) {
        spotlightStage = stage;
        stage.dataset.spotlightPhase = 'waiting';
      }
      applyTheme(nextTheme, { immediateLighting: true, view: currentView });
    };
    const finish = () => {
      if (request !== themeRequest) return;
      themeTransition = null;
      delete root.dataset.themeSwitching;
      if (spotlightStage === stage) {
        stage.dataset.spotlightPhase = 'igniting';
        spotlightTimer = global.setTimeout(clearSpotlight, 420);
      }
    };

    if (typeof document.startViewTransition === 'function') {
      root.dataset.themeSwitching = '';
      themeTransition = document.startViewTransition(update);
      // A newer click can skip the snapshot stage before it becomes ready.
      themeTransition.ready.catch(() => {});
      themeTransition.finished.then(finish, finish);
    } else {
      const fade = fadeOldWall(stage);
      update();
      fade.then(finish, finish);
    }
  }

  function setView(viewName) {
    if (spotlightStage && spotlightStage !== stages[viewName]) clearSpotlight();
    currentView = viewName;
    document.body.className = `view-${viewName}`;
    const themeControls = viewName === 'gallery' ? galleryNav : archiveHeader;
    if (btnToggleTheme.parentElement !== themeControls) themeControls.append(btnToggleTheme);

    Object.keys(stages).forEach((key) => {
      const el = stages[key];
      const active = key === viewName;
      el.classList.toggle('is-active', active);
      el.inert = !active;
      el.setAttribute('aria-hidden', active ? 'false' : 'true');
    });
  }

  function enterExhibition(exhibition, stationId) {
    if (!exhibition || global.EntranceController.isRunning) return;
    const fromView = currentView;
    if (fromView === 'archive') {
      const focused = document.activeElement;
      archiveOpener = stages.archive.contains(focused) ? focused : posterArena;
    }
    activeExhibition = exhibition;

    global.GalleryController.mount(exhibition, {
      stationId,
      deferBackgroundLighting: true,
      onStationChange: clearSpotlight,
      onReplayEntrance: () => enterExhibition(activeExhibition),
      onBackToArchive: returnToArchive
    });

    currentView = 'entrance';
    document.body.className = 'view-entrance';
    stages.archive.inert = true;
    stages.gallery.inert = true;

    global.EntranceController.start({
      fromView,
      usePoster: fromView === 'archive' && global.PosterStackController.selectExhibition(exhibition.slug),
      onComplete: () => {
        setView('gallery');
        global.GalleryLighting?.resumeRest();
        global.ViewUtils.whenFontsPending(() => {
          if (activeExhibition === exhibition && currentView === 'gallery') global.GalleryLighting?.refresh();
        });
        galleryViewport.focus({ preventScroll: true });
      }
    });
  }

  function returnToArchive() {
    if (currentView !== 'gallery') return;
    if (preview) {
      if (global.parent === global) global.location.assign(preview[1] + '/');
      else global.parent.postMessage('archive:close-preview', global.location.origin);
      return;
    }
    if (!global.ExhibitionStore.isStatic) {
      if (global.history.state?.archiveEntry) {
        global.history.back();
        return;
      }
      global.history.replaceState(null, '', '/');
    }
    showArchive();
  }

  function showArchive() {
    if (!archiveLoaded) loadArchive(activeExhibition?.slug);
    else if (currentView !== 'exit') showStatus('');
    if (currentView !== 'gallery') return;
    global.PlacardZoomController.close({ immediate: true });
    global.PhotoLightbox.close();
    global.GalleryController.finishSlide();
    global.GalleryLighting?.stopGalleryWork();
    cancelThemeEffects();

    currentView = 'exit';
    document.body.className = 'view-exit';
    stages.gallery.inert = true;
    global.GalleryLighting?.ensureArchiveFresh();
    if (btnToggleTheme.parentElement !== archiveHeader) archiveHeader.append(btnToggleTheme);

    global.EntranceController.start({
      fromView: 'gallery',
      toView: 'archive',
      usePoster: global.PosterStackController.selectExhibition(activeExhibition.slug),
      onComplete: () => {
        setView('archive');
        archiveOpener.focus({ preventScroll: true });
        // Restored focus is not a fresh keyboard move; keep the ring hidden until Tab.
        stages.archive.classList.add('is-browsing-posters');
      }
    });
  }

  function cycleDialogFocus(event, dialog) {
    // Controls still waiting to fade in must not take focus while invisible.
    const controls = Array.from(
      dialog.querySelectorAll('button:not([hidden]):not(:disabled), [tabindex="0"]')
    ).filter((control) => {
      const style = getComputedStyle(control);
      return style.visibility === 'visible' && style.opacity !== '0';
    });
    const index = controls.indexOf(document.activeElement);
    const nextIndex = index === -1
      ? (event.shiftKey ? controls.length - 1 : 0)
      : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
    event.preventDefault();
    controls[nextIndex]?.focus({ preventScroll: true });
  }

  function handleLightboxKey(e) {
    if (e.key === 'Tab') {
      cycleDialogFocus(e, photoDialog);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      global.PhotoLightbox.close();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      global.PhotoLightbox.step(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      global.PhotoLightbox.step(-1);
    }
  }

  function handleArchiveKey(e, activateView, focused) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      stages.archive.classList.add('is-browsing-posters');
      if (e.key === 'ArrowRight') global.PosterStackController.next();
      else global.PosterStackController.prev();
    } else if (e.key === 'Tab') {
      stages.archive.classList.remove('is-browsing-posters');
    } else if (activateView || (e.key === ' ' && focused === posterArena)) {
      e.preventDefault();
      if (!e.repeat) global.PosterStackController.enterCurrent();
    }
  }

  function handleGalleryKey(e, activateView) {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      global.GalleryController.step(1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      global.GalleryController.step(-1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      returnToArchive();
    } else if (activateView) {
      e.preventDefault();
      global.GalleryController.openCurrentPlacard();
    }
  }

  function bindGlobalControls() {
    btnBackArchive.addEventListener('click', returnToArchive);
    stages.archive.addEventListener('focusin', () => {
      stages.archive.classList.remove('is-browsing-posters');
    });

    btnToggleTheme.addEventListener('click', toggleTheme);
    theme.onPreferenceChange((preset) => {
      if (requestedTheme === preset) return;
      requestedTheme = preset;
      ++themeRequest;
      cancelThemeEffects();
      applyTheme(preset, { skipSave: true, immediateLighting: true });
    });

    global.addEventListener('keydown', (e) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.repeat && (e.key === 'Enter' || e.key === 'Escape')) {
        e.preventDefault();
        return;
      }

      if (global.PhotoLightbox.isOpen) {
        handleLightboxKey(e);
        return;
      }

      if (global.PlacardZoomController.isOpen) {
        global.PlacardZoomController.handleKeydown(e);
        return;
      }

      const focused = document.activeElement;
      const activateView = e.key === 'Enter' && !focused.matches('button');

      if (currentView === 'archive') {
        handleArchiveKey(e, activateView, focused);
      } else if (currentView === 'entrance' || currentView === 'exit') {
        if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (!e.repeat) global.EntranceController.skip();
        }
      } else if (currentView === 'gallery') {
        handleGalleryKey(e, activateView);
      }
    });
  }

  function showStatus(message, retry) {
    archiveStatus.hidden = !message;
    archiveMessage.textContent = message;
    archiveRetry.hidden = !retry;
    archiveRetry.onclick = retry || null;
  }

  async function loadArchive(selectedSlug) {
    showStatus('전시 목록을 불러오는 중입니다.');
    try {
      const exhibitions = await global.ExhibitionStore.list();
      global.PosterStackController.init(exhibitions, {
        onEnter: (item) => openPublic(item.slug, true)
      });
      global.PosterStackController.selectExhibition(selectedSlug);
      posterMeta.hidden = !exhibitions.length;
      showStatus(exhibitions.length ? '' : '공개된 전시가 없습니다.');
      archiveLoaded = true;
      global.GalleryLighting?.refreshArchive();
      global.ViewUtils.whenFontsPending(() => global.GalleryLighting?.refreshArchive());
    } catch {
      showStatus('전시 목록을 불러오지 못했습니다.', () => loadArchive(selectedSlug));
    }
  }

  async function openPublic(slug, push = false) {
    const request = ++navigation;
    if (global.EntranceController.isRunning) return;
    showStatus('전시를 불러오는 중입니다.');
    try {
      const exhibition = await global.ExhibitionStore.getBySlug(slug);
      if (navigation !== request) return;
      showStatus('');
      if (push && !global.ExhibitionStore.isStatic) {
        global.history.pushState({ archiveEntry: true }, '', '/exhibitions/' + encodeURIComponent(slug));
      }
      enterExhibition(exhibition);
    } catch (error) {
      if (navigation !== request) return;
      showStatus(error.message, () => openPublic(slug, push));
    }
  }

  async function openPreview() {
    showStatus('미리보기를 불러오는 중입니다.');
    try {
      const exhibition = await global.ExhibitionStore.preview(preview[2]);
      showStatus('');
      enterExhibition(exhibition);
    } catch (error) {
      showStatus(error.message, openPreview);
    }
  }

  function openDraftPreview() {
    if (global.parent === global) {
      showStatus('관리자 편집 화면에서 미리보기를 열어 주세요.');
      return;
    }
    showStatus('미리보기를 불러오는 중입니다.');
    function receive(event) {
      if (event.origin !== global.location.origin || event.source !== global.parent ||
          event.data?.type !== 'archive:draft-preview') return;
      global.removeEventListener('message', receive);
      const { exhibition, stationId } = event.data;
      for (const station of exhibition.stations) {
        if (station.layout !== 'custom') {
          station.panels = global.GalleryLayout.templatePreview(station, false).panels;
        }
      }
      showStatus('');
      enterExhibition(exhibition, stationId);
    }
    global.addEventListener('message', receive);
    global.parent.postMessage('archive:request-draft-preview', global.location.origin);
  }

  function bootstrap() {
    initWallGrainTile();
    applyTheme(requestedTheme, { skipSave: true });
    bindGlobalControls();
    setView('archive');
    global.GalleryLighting?.mountArchive(stages.archive, posterArena, {
      onUpdate: (geo) => global.PosterStackController.syncLightingGeometry(geo)
    });

    function visitLocation() {
      const detail = global.location.pathname.match(/^\/exhibitions\/([^/]+)$/);
      if (detail) {
        if (currentView === 'exit') global.EntranceController.skip();
        openPublic(detail[1]);
      } else {
        ++navigation;
        if (currentView === 'entrance') global.EntranceController.skip();
        showArchive();
      }
    }

    if (preview) {
      btnBackArchive.textContent = '← 미리보기 닫기';
      btnBackArchive.setAttribute('aria-label', '미리보기 닫기');
      if (preview[2] === 'draft') openDraftPreview();
      else openPreview();
    } else {
      global.addEventListener('popstate', visitLocation);
      visitLocation();
    }

  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})(window);
