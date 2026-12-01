(function (global) {
  'use strict';

  let samples = null;
  let previewRequest = null;
  const detailCache = new Map();
  const PREFETCH_TTL_MS = 15000;

  function detailUrl(slug) {
    return '/api/exhibitions/' + encodeURIComponent(slug);
  }

  function isFresh(cached) {
    return Boolean(cached) && Date.now() - cached.ts < PREFETCH_TTL_MS;
  }

  async function json(path) {
    const response = await fetch(path, { headers: { Accept: 'application/json' } });
    const data = await response.json().catch(() => null);
    if (!response.ok || data === null) {
      const detail = data?.detail;
      const message = Array.isArray(detail) ? detail.join(' ') : detail;
      const error = new Error(message || '전시 정보를 불러오지 못했습니다.');
      error.staticPage = response.status === 404 ||
        (response.ok && response.headers.get('content-type')?.includes('text/html'));
      throw error;
    }
    return data;
  }

  function loadStaticExhibitions() {
    if (previewRequest) return previewRequest;
    previewRequest = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'preview-data.js';
      script.addEventListener('load', () => {
        if (!Array.isArray(global.ARCHIVE_PREVIEW)) {
          reject(new Error('미리보기 전시 데이터를 읽지 못했습니다.'));
          return;
        }
        samples = global.ARCHIVE_PREVIEW.map((exhibition) => ({
          ...exhibition,
          tour: [
            { type: 'title', visible: true },
            { type: 'statement', visible: true },
            ...exhibition.stations.map(({ id }) => ({ type: 'artwork', stationId: id, visible: true })),
            { type: 'credits', visible: true }
          ]
        }));
        resolve(samples);
      });
      script.addEventListener('error', () => reject(new Error('미리보기 전시를 불러오지 못했습니다.')));
      document.head.append(script);
    }).catch((error) => {
      previewRequest = null;
      throw error;
    });
    return previewRequest;
  }

  async function list() {
    if (samples || global.location.protocol === 'file:') return loadStaticExhibitions();
    try {
      return await json('/api/exhibitions');
    } catch (error) {
      if (!error.staticPage) throw error;
      return loadStaticExhibitions();
    }
  }

  function prefetch(slug) {
    if (!slug || samples) return;
    if (isFresh(detailCache.get(slug))) return;
    const promise = json(detailUrl(slug)).catch((error) => {
      detailCache.delete(slug);
      throw error;
    });
    detailCache.set(slug, { promise, ts: Date.now() });
    promise.catch(() => {});
  }

  async function getBySlug(slug) {
    if (!samples) {
      const cached = detailCache.get(slug);
      if (isFresh(cached)) {
        return cached.promise;
      }
      return json(detailUrl(slug));
    }
    const exhibition = samples.find((sample) => sample.slug === slug);
    if (!exhibition) throw new Error('전시를 찾을 수 없습니다.');
    return exhibition;
  }

  global.ExhibitionStore = {
    list,
    getBySlug,
    prefetch,
    get isStatic() { return samples !== null; },
    preview: (id) => json('/api/admin/exhibitions/' + encodeURIComponent(id) + '/preview')
  };
})(window);
