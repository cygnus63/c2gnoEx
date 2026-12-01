(function (global) {
  'use strict';

  function span(className) {
    const node = document.createElement('span');
    node.className = className;
    return node;
  }

  function decoration(className) {
    const node = span(className);
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  function createSurface(placard, editField) {
    function field(key, label, className) {
      if (editField) return editField(key, label, className);
      if (!placard[key] && key !== 'title') return null;
      const node = span(className);
      node.textContent = placard[key] || '';
      return node;
    }

    const surface = span('wall-label-surface');
    const header = span('caption-header-row');
    header.append(field('title', '명판 제목', 'caption-title'));
    const artist = field('artist', '작가', 'caption-artist');
    if (artist) header.append(artist);
    surface.append(header);

    const meta = span('caption-meta-row');
    for (const [key, label] of [['year', '연도'], ['dimensions', '작품 크기'], ['medium', '매체']]) {
      const item = field(key, label, 'caption-meta-item');
      if (!item) continue;
      if (meta.childElementCount) meta.append(decoration('caption-meta-sep'));
      meta.append(item);
    }
    if (meta.childElementCount) surface.append(meta);

    const description = field('curatorialNote', '작품 설명', 'caption-description');
    if (description) surface.append(decoration('caption-divider'), description);
    return surface;
  }

  global.GalleryPlacard = { createSurface };
})(window);
