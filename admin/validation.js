import { SLUG_MAX_LENGTH, SLUG_PATTERN } from './constants.js';

// Captured at module evaluation, after the deferred /js/shared/layout.js has run.
const layout = window.GalleryLayout;

// Returns Map<object, Set<key>> of fields that block saving with the given status.
export function fieldIssues(exhibition, status) {
  const missing = new Map();
  const mark = (object, key) => {
    if (!missing.has(object)) missing.set(object, new Set());
    missing.get(object).add(key);
  };
  const slug = exhibition.slug.trim();
  if (!SLUG_PATTERN.test(slug) || slug.length > SLUG_MAX_LENGTH) mark(exhibition, 'slug');
  if (status !== 'published') return missing;

  const { poster, titleWall, stations, tour } = exhibition;
  if (!titleWall.koreanTitle?.trim()) mark(titleWall, 'koreanTitle');
  if (!titleWall.lines.length || titleWall.lines.some((line) => !line.trim())) mark(titleWall, 'lines');
  for (const key of ['artist', 'period', 'mediaId']) {
    if (!poster[key]?.trim()) mark(poster, key);
  }

  const roomSteps = tour.filter((step) => step.type === 'artwork');
  const visible = new Set(roomSteps.filter((step) => step.visible).map((step) => step.stationId));
  if (!visible.size) {
    if (!stations.length) mark(exhibition, 'addRoom');
    else roomSteps.forEach((step) => mark(step, 'visible'));
  }
  for (const station of stations) {
    if (!visible.has(station.id)) continue;
    const count = layout.presets[station.layout]?.count;
    if (!station.panels.length || (count && station.panels.length < count)) mark(station, 'addPanel');
    if (count && station.panels.length > count) mark(station, 'layout');
    for (const panel of station.panels) {
      if (!panel.mediaId) mark(panel, 'mediaId');
      if (!panel.title?.trim()) mark(panel, 'title');
    }
    if (station.placardVisible && !station.placard.title?.trim()) mark(station.placard, 'title');
    if (missing.has(station) || missing.has(station.placard) || station.panels.some((panel) => missing.has(panel))) {
      mark(station, 'open');
    }
  }
  return missing;
}
