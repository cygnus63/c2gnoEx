import { button, element, iconButton, label, section, setButtonIcon, visualChoices } from './dom.js';
import { layoutEditor } from './layout-editor.js';
import { bindTourOrder } from './tour-order.js';

const $ = (selector) => document.querySelector(selector);
const appShell = $('#app-shell');
const loginPanel = $('#login-panel');
const loginForm = $('#login');
const loginStatus = $('#login-status');
const topbar = $('#admin-topbar');
const brandHome = $('#brand-home');
const workspace = $('#workspace');
const dashboardPanel = $('#dashboard-panel');
const editor = $('#editor');
const logout = $('#logout');
const archiveOpen = $('#archive-open');
const refreshButton = $('#refresh-button');
const archiveForm = $('#archive-restore');
const archiveStatus = $('#archive-status');
const restoreDropzone = $('#restore-dropzone');
const restoreFileName = $('#restore-file-name');
const globalStatus = $('#global-status');
const directory = $('#exhibition-list');
const exhibitionCount = $('#exhibition-count');
const filterSearch = $('#filter-search');
const filterStatus = $('#filter-status');
const previewDialog = $('#preview-dialog');
const previewFrame = $('#preview-frame');
const previewLink = $('#preview-link');
const layout = window.GalleryLayout;
const theme = window.ArchiveTheme;
const themeToggles = [$('#admin-theme-toggle'), $('#login-theme-toggle')].filter(Boolean);

let toastTimer = null;
function showToast(text, type = 'success') {
  let toast = $('#admin-toast');
  if (!toast) {
    toast = element('div', { id: 'admin-toast' });
    toast.setAttribute('role', 'status');
    document.body.append(toast);
  }
  toast.textContent = text;
  toast.classList.toggle('is-error', type === 'error');
  requestAnimationFrame(() => toast.classList.add('is-visible'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2800);
}

function initThemeToggle() {
  const syncButtons = (preset) => {
    for (const toggleBtn of themeToggles) theme.updateButton(toggleBtn, preset);
  };
  syncButtons(theme.current());
  for (const toggleBtn of themeToggles) {
    toggleBtn.addEventListener('click', () => syncButtons(theme.apply(theme.other())));
  }
  theme.onPreferenceChange((preset) => syncButtons(theme.apply(preset, { persist: false })));
}

const stepNames = { title: '제목 벽과 전시 스타일', statement: '작가의 말', artwork: '전시실', credits: '크레딧' };
const titleStyles = { '': '기본', coastal: '해안', water: '물결', 'light-section': '건축', nocturne: '야간' };
const wallThemes = { 'warm-gallery': '밝은 벽면', 'dark-gallery': '어두운 벽면' };
const defaultTour = () => ['title', 'statement', 'credits'].map((type) => ({ type, stationId: null, visible: true }));
const photoTypes = 'image/jpeg,image/png,.jpg,.jpeg,.png';
const photoStates = new WeakMap();

let current = null;
let view = 'dashboard';
let activeDashboardTab = 'exhibitions';
let activeEditorTab = 'info';
let activeRoom = null;
let roomStates = new Map();
const expandedTourSlides = new Set();
let dirty = false;
let saving = false;
let quickUpdating = false;
let uploads = 0;
let entries = [];
let lastStatus = { text: '', error: false };
let selectionVersion = 0;
let csrfToken = '';
let previewDocument = null;
let preparingPreview = false;
let validationStatus = null;
const validationControls = new Map();
let restoring = false;

function message(node, text, error = false) {
  if (!node) return;
  node.textContent = text;
  node.classList.toggle('is-error', error);
  node.classList.toggle('error', error);
}

function editorMessage(text, error = false) {
  lastStatus = { text, error };
  message($('#editor-status'), text, error);
}

function setView(nextView) {
  view = nextView;
  const inEditor = nextView === 'editor' && Boolean(current);
  dashboardPanel.hidden = inEditor;
  editor.hidden = !inEditor;
}

function setDashboardTab(tabName) {
  activeDashboardTab = tabName;
  document.querySelectorAll('[data-dashboard-tab]').forEach((tab) => {
    const active = tab.dataset.dashboardTab === tabName;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('#dashboard-panel .admin-tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === 'tab-' + tabName);
  });
  if (tabName === 'exhibitions') {
    requestAnimationFrame(() => refreshAllIndicators());
  }
}

function setSession(active) {
  if (!active) csrfToken = '';
  appShell.classList.toggle('admin-shell-centered', !active);
  loginPanel.hidden = active;
  topbar.hidden = !active;
  workspace.hidden = !active;
  if (active) {
    setView(current ? 'editor' : 'dashboard');
    setDashboardTab('exhibitions');
  } else {
    current = null;
    dirty = false;
    setView('dashboard');
  }
}

function parseApiError(result, status, path) {
  const detail = result?.detail;
  const readable = Array.isArray(detail) ? detail.map((item) => {
    if (typeof item === 'string') return item;
    return (item.loc || []).slice(1).join(' / ') + ' · ' + item.msg;
  }).join('\n') : detail;
  if (readable) return readable;
  if (status === 413 && path === '/restore') return '백업 파일은 1 GiB까지 업로드할 수 있습니다.';
  if (status === 413 && path === '/media') return '사진은 20 MiB까지 업로드할 수 있습니다.';
  return '요청을 처리하지 못했습니다.';
}

async function api(path, { data, file, method = 'GET' } = {}) {
  const headers = { Accept: 'application/json' };
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  let body;
  if (data !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(data);
  } else if (file) {
    headers['Content-Type'] = 'application/octet-stream';
    if (file.name) headers['X-Upload-Filename'] = encodeURIComponent(file.name);
    body = file;
  }
  const response = await fetch('/api/admin' + path, { method, headers, body });
  if (response.status === 204) return null;
  const result = await response.json().catch(() => null);
  if (response.ok && result) {
    if (path === '/session' || path === '/csrf') csrfToken = result.csrfToken;
    return result;
  }
  if (response.status === 401 && path !== '/session') {
    setSession(false);
    message(globalStatus, '세션이 만료됐습니다. 로그인하면 편집을 이어갈 수 있습니다.', true);
  }
  const error = new Error(parseApiError(result, response.status, path));
  error.status = response.status;
  throw error;
}

function touch() {
  dirty = true;
  const indicator = $('#dirty');
  if (indicator && indicator.dataset.state !== 'dirty') {
    indicator.dataset.state = 'dirty';
    indicator.textContent = '저장되지 않은 변경';
  }
}

function mayLeave() {
  if (saving || uploads) {
    if (view === 'editor') editorMessage('현재 작업이 끝난 뒤 이동할 수 있습니다.', true);
    showToast('현재 작업이 끝난 뒤 이동할 수 있습니다.', 'error');
    return false;
  }
  return !dirty || window.confirm('저장하지 않은 변경을 취소할까요?');
}

function activate(record, { tab = 'info', validation = null } = {}) {
  current = record;
  dirty = false;
  validationStatus = validation;
  activeEditorTab = tab;
  activeRoom = record.exhibition.stations[0]?.id || null;
  roomStates = new Map();
  expandedTourSlides.clear();
  lastStatus = { text: '', error: false };
  setView('editor');
  renderEditor();
}

function blank() {
  return {
    status: 'draft', version: null, slugLocked: false,
    exhibition: {
      slug: '', order: 0, poster: {}, theme: {},
      titleWall: { style: 'coastal', lines: [], sideMetaLines: [] },
      artistStatement: {}, stations: [], tour: defaultTour(), credits: {}
    }
  };
}

async function openExhibition(id, options = {}) {
  if (id === current?.exhibition.id && view === 'editor') return;
  if (view === 'editor' && !mayLeave()) return;
  const request = ++selectionVersion;
  try {
    const next = await api('/exhibitions/' + id);
    if (request === selectionVersion) {
      activate(next, options);
      editor.querySelector('h1')?.focus();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  } catch (error) {
    if (request === selectionVersion) {
      message(globalStatus, error.message, true);
      showToast(error.message, 'error');
    }
  }
}

function positionIndicator(group) {
  const indicator = group.querySelector('.toggle-indicator');
  const selected = group.querySelector('.chip.selected');
  if (!indicator || !selected) {
    if (indicator) indicator.style.opacity = '0';
    return;
  }
  const groupRect = group.getBoundingClientRect();
  const chipRect = selected.getBoundingClientRect();
  indicator.style.width = chipRect.width + 'px';
  indicator.style.height = chipRect.height + 'px';
  indicator.style.left = (chipRect.left - groupRect.left) + 'px';
  indicator.style.top = (chipRect.top - groupRect.top) + 'px';
  indicator.style.opacity = '1';
}

function refreshAllIndicators(instant = false) {
  directory.querySelectorAll('.toggle-group').forEach((group) => {
    const indicator = group.querySelector('.toggle-indicator');
    if (instant && indicator) indicator.style.transition = 'none';
    positionIndicator(group);
    if (instant && indicator) {
      requestAnimationFrame(() => { indicator.style.transition = ''; });
    }
  });
}

async function quickChangeStatus(item, nextStatus, group) {
  if (quickUpdating || saving || uploads) return;
  if (nextStatus === item.status) return;
  if (nextStatus === 'draft' && !window.confirm(`'${item.title || '제목 없는 전시'}' 전시를 비공개로 전환할까요?`)) {
    return;
  }
  quickUpdating = true;
  const chips = [...group.querySelectorAll('.chip')];
  const prevSelected = group.querySelector('.chip.selected');
  const targetChip = chips.find((chip) => chip.dataset.status === nextStatus);
  chips.forEach((chip) => chip.classList.toggle('selected', chip === targetChip));
  positionIndicator(group);

  try {
    const record = await api('/exhibitions/' + item.id);
    const { id, ...exhibition } = record.exhibition;
    await api('/exhibitions/' + id, {
      method: 'PUT',
      data: { exhibition, status: nextStatus, version: record.version }
    });
    showToast(nextStatus === 'published' ? '전시를 공개했습니다.' : '전시를 비공개로 전환했습니다.');
    await loadExhibitions();
  } catch (error) {
    chips.forEach((chip) => chip.classList.toggle('selected', chip === prevSelected));
    positionIndicator(group);
    showToast(error.message, 'error');
    if (error.status === 422 && nextStatus === 'published') {
      await openExhibition(item.id, { validation: 'published' });
      updateValidation({ reveal: true, focus: true });
      editorMessage('공개를 위해 필요한 항목을 먼저 채워 주세요.', true);
    }
  } finally {
    quickUpdating = false;
  }
}

function makeIconSvg(d, size = 14) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({
    width: String(size), height: String(size), viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
  })) svg.setAttribute(k, v);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

function renderExhibitionCard(item) {
  const isPublished = item.status === 'published';

  const mediaButton = element('button', { type: 'button', className: 'poster-card-media-trigger' });
  if (item.posterThumb) {
    mediaButton.append(element('img', {
      src: item.posterThumb,
      alt: (item.title || '전시') + ' 포스터',
      loading: 'lazy'
    }));
  } else {
    mediaButton.append(
      element('div', { className: 'poster-card-placeholder' },
        makeIconSvg('M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2ZM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM21 15l-5-5L5 21', 28),
        element('span', { textContent: '포스터 없음' }))
    );
  }
  mediaButton.addEventListener('click', () => openExhibition(item.id));

  const badge = element('span', {
    className: 'poster-status-badge ' + (isPublished ? 'is-published' : 'is-draft')
  },
  element('span', { className: 'poster-status-dot', ariaHidden: 'true' }),
  element('span', { textContent: isPublished ? '공개 중' : '비공개' }));

  const mediaWrap = element('div', { className: 'poster-card-media' }, mediaButton, badge);
  if (isPublished) {
    const extLink = element('a', {
      href: '/exhibitions/' + item.slug,
      target: '_blank',
      rel: 'noopener noreferrer',
      className: 'poster-ext-btn',
      title: '공개 전시 열기',
      ariaLabel: '공개 전시 열기'
    });
    extLink.append(makeIconSvg('M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3', 14));
    mediaWrap.append(extLink);
  }

  const subText = [item.artist, item.period].filter(Boolean).join(' · ');
  const metaText = [
    item.stationCount !== undefined ? `전시실 ${item.stationCount}` : null,
    item.artworkCount !== undefined ? `작품 ${item.artworkCount}` : null,
    '/' + item.slug
  ].filter(Boolean).join(' · ');

  const info = element('button', { type: 'button', className: 'poster-card-info' },
    element('h4', { textContent: item.title || '제목 없는 전시' }),
    subText ? element('p', { className: 'poster-card-sub', textContent: subText }) : null,
    element('p', { className: 'poster-card-meta', textContent: metaText }));
  info.addEventListener('click', () => openExhibition(item.id));

  const publishedChip = element('button', {
    type: 'button',
    className: 'chip published-status' + (isPublished ? ' selected' : ''),
    textContent: '공개 중'
  });
  publishedChip.dataset.status = 'published';

  const draftChip = element('button', {
    type: 'button',
    className: 'chip draft-status' + (!isPublished ? ' selected' : ''),
    textContent: '비공개'
  });
  draftChip.dataset.status = 'draft';

  const indicator = element('span', { className: 'toggle-indicator', ariaHidden: 'true' });
  const toggleGroup = element('div', { className: 'toggle-group' }, indicator, publishedChip, draftChip);
  toggleGroup.setAttribute('role', 'group');
  toggleGroup.setAttribute('aria-label', '전시 공개 상태');

  publishedChip.addEventListener('click', () => quickChangeStatus(item, 'published', toggleGroup));
  draftChip.addEventListener('click', () => quickChangeStatus(item, 'draft', toggleGroup));

  const editBtn = iconButton('edit', '편집', () => openExhibition(item.id), {
    showLabel: true,
    className: 'btn btn-ghost btn-sm'
  });

  const footer = element('div', { className: 'poster-card-footer' }, toggleGroup, editBtn);

  return element('article', {
    className: 'exhibition-poster-card' + (isPublished ? '' : ' is-draft')
  }, mediaWrap, info, footer);
}

function renderGroupSection(title, statusKey, items) {
  const isPublished = statusKey === 'published';
  const header = element('div', { className: 'exhibition-group-header' },
    element('span', {
      className: 'group-status-dot ' + (isPublished ? 'is-published' : 'is-draft'),
      ariaHidden: 'true'
    }),
    element('h3', { textContent: title }),
    element('span', {
      className: 'group-count-pill ' + (isPublished ? 'is-published' : 'is-draft'),
      textContent: String(items.length)
    }));

  let body;
  if (items.length) {
    body = element('div', { className: 'exhibition-poster-grid' }, ...items.map(renderExhibitionCard));
  } else {
    body = element('div', { className: 'exhibition-group-empty' },
      element('span', {
        textContent: isPublished
          ? '현재 공개 중인 전시가 없습니다. 비공개 전시에서 공개로 전환할 수 있습니다.'
          : '비공개 초안 전시가 없습니다.'
      }),
      !isPublished ? button('새 전시 만들기', startNewExhibition, { className: 'btn btn-ghost btn-sm' }) : null);
  }

  const groupSection = element('section', { className: 'exhibition-group-section' }, header, body);
  groupSection.dataset.group = statusKey;
  return groupSection;
}

function renderDirectory() {
  if (exhibitionCount) exhibitionCount.textContent = String(entries.length);

  const query = (filterSearch?.value || '').trim().toLowerCase();
  const statusFilter = filterStatus?.value || 'ALL';

  let filtered = entries;
  if (query) {
    filtered = filtered.filter((item) =>
      (item.title || '').toLowerCase().includes(query) ||
      (item.artist || '').toLowerCase().includes(query) ||
      (item.slug || '').toLowerCase().includes(query)
    );
  }
  if (statusFilter !== 'ALL') {
    filtered = filtered.filter((item) => item.status === statusFilter);
  }

  if (!filtered.length) {
    const emptyText = entries.length ? '조건에 맞는 전시가 없습니다.' : '생성된 전시가 없습니다.';
    const state = element('div', { className: 'admin-list-state', role: 'status' },
      element('span', { textContent: emptyText }));
    if (!entries.length) {
      state.append(button('새 전시 만들기', () => startNewExhibition(), { className: 'btn btn-primary btn-sm' }));
    }
    directory.replaceChildren(state);
    return;
  }

  const publishedItems = filtered.filter((item) => item.status === 'published');
  const draftItems = filtered.filter((item) => item.status !== 'published');

  const sections = [];
  if (statusFilter === 'ALL' && !query) {
    sections.push(renderGroupSection('공개 전시', 'published', publishedItems));
    sections.push(renderGroupSection('비공개 전시', 'draft', draftItems));
  } else {
    if ((statusFilter === 'ALL' || statusFilter === 'published') && publishedItems.length) {
      sections.push(renderGroupSection('공개 전시', 'published', publishedItems));
    }
    if ((statusFilter === 'ALL' || statusFilter === 'draft') && draftItems.length) {
      sections.push(renderGroupSection('비공개 전시', 'draft', draftItems));
    }
  }

  directory.replaceChildren(...sections);
  requestAnimationFrame(() => refreshAllIndicators(true));
}

async function loadExhibitions() {
  try {
    entries = await api('/exhibitions');
    renderDirectory();
  } catch (error) {
    const retryBtn = button('다시 시도', () => loadExhibitions(), { className: 'btn btn-ghost btn-sm' });
    directory.replaceChildren(
      element('div', { className: 'admin-list-state error', role: 'status' },
        element('span', { textContent: error.message }),
        retryBtn)
    );
    throw error;
  }
}

function validationControl(control, object, key) {
  validationControls.set(control, { object, key });
  return control;
}

function fieldIssues(exhibition, status) {
  const missing = new Map();
  const mark = (object, key) => {
    if (!missing.has(object)) missing.set(object, new Set());
    missing.get(object).add(key);
  };
  const slug = exhibition.slug.trim();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 80) mark(exhibition, 'slug');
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

function collectSlideControls() {
  const inSlide = new Map();
  for (const [control, { object, key }] of validationControls) {
    if (!control.isConnected || !control.closest('.canvas')) continue;
    if (!inSlide.has(object)) inSlide.set(object, new Set());
    inSlide.get(object).add(key);
  }
  return inSlide;
}

function setActiveEditorTab(tabName) {
  activeEditorTab = tabName;
  editor.querySelectorAll('[data-editor-tab]').forEach((tab) => {
    const active = tab.dataset.editorTab === tabName;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  editor.querySelectorAll('.editor-tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.dataset.editorPanel === tabName);
  });
}

function updateValidation({ reveal = false, focus = false } = {}) {
  const missing = validationStatus ? fieldIssues(current.exhibition, validationStatus) : new Map();
  const inSlide = collectSlideControls();
  let firstField;
  let firstRoom;
  for (const [control, { object, key }] of validationControls) {
    if (!control.isConnected) {
      validationControls.delete(control);
      continue;
    }
    if (!missing.get(object)?.has(key) || (key === 'open' && object.id === activeRoom)) {
      control.removeAttribute('aria-invalid');
      continue;
    }
    control.setAttribute('aria-invalid', 'true');
    if (key === 'open') {
      firstRoom ??= object;
      continue;
    }
    if (control.closest('dialog:not([open])')) continue;
    const details = control.closest('details');
    if (details && inSlide.get(object)?.has(key)) continue;
    firstField ??= control;
    if (reveal && details) details.open = true;
  }

  editor.querySelectorAll('[data-editor-tab]').forEach((tab) => {
    const panel = editor.querySelector(`.editor-tab-panel[data-editor-panel="${tab.dataset.editorTab}"]`);
    tab.classList.toggle('has-error', Boolean(panel?.querySelector('[aria-invalid="true"]')));
  });

  if (focus && firstField) {
    const tabPanel = firstField.closest('.editor-tab-panel');
    if (tabPanel && !tabPanel.classList.contains('active')) {
      setActiveEditorTab(tabPanel.dataset.editorPanel);
    }
    const slidePanel = firstField.closest('.tour-slide');
    if (slidePanel?.hidden) setTourSlideExpanded(slidePanel, true);
    const details = firstField.closest('details');
    if (details) details.open = true;
    firstField.focus();
  } else if (focus && firstRoom) {
    activeRoom = firstRoom.id;
    activeEditorTab = 'rooms';
    renderEditor();
    updateValidation({ reveal: true, focus: true });
  }
  return missing.size > 0;
}

function fieldControl(title, object, key, options = {}) {
  const { multiline, lines, numeric, fallback, full, change, required, ...props } = options;
  const input = element(multiline || lines ? 'textarea' : 'input', props);
  if (numeric) Object.assign(input, { type: 'number', min: 0, max: 99999, step: 1 });
  if (required) input.required = true;
  if (!numeric && input.type !== 'color') input.maxLength = lines ? 12000 : 4000;
  const value = object[key] ?? fallback ?? '';
  input.value = lines && Array.isArray(value) ? value.join('\n') : value;
  input.addEventListener('input', () => {
    if (numeric) object[key] = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : 0;
    else if (lines) object[key] = input.value.split('\n').map((line) => line.trim()).filter(Boolean);
    else object[key] = input.value;
    touch();
    for (const [peer, binding] of validationControls) {
      if (peer !== input && peer.isConnected && binding.object === object && binding.key === key) {
        peer.value = input.value;
      }
    }
    change?.();
  });
  input.setAttribute('aria-label', title);
  return validationControl(input, object, key);
}

function field(title, object, key, options = {}) {
  return label(title, fieldControl(title, object, key, options), options.full ? 'full' : '');
}

function toggle(title, value, changed, visibleText = title) {
  const input = element('input', { type: 'checkbox', checked: value });
  input.setAttribute('aria-label', title);
  input.addEventListener('change', () => { changed(input.checked); touch(); });
  return element('label', { className: 'toggle' }, input, visibleText);
}

function fields(...children) {
  return element('div', { className: 'fields' }, ...children);
}

function disclosure(title, ...children) {
  return element('details', {}, element('summary', { textContent: title }), element('div', { className: 'stack' }, ...children));
}

function refreshPhoto(object) {
  for (const viewNode of editor.querySelectorAll('.upload, .layout-tool')) {
    viewNode.dispatchEvent(new CustomEvent('archive:media', { detail: object }));
  }
}

async function waitForMediaReady(id) {
  for (let attempt = 0; attempt < 90; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const status = await api('/media/' + encodeURIComponent(id) + '/status');
    if (status.status === 'ready') return status;
    if (status.status === 'failed') {
      throw new Error(status.error || '사진 처리에 실패했습니다.');
    }
  }
  throw new Error('사진 처리 시간이 초과됐습니다. 다시 시도하세요.');
}

async function uploadPhoto(file, object) {
  if (!file || photoStates.get(object)?.pending) return;
  if (file.size > 20 * 1024 * 1024) {
    const state = { pending: false, text: '사진은 20 MiB까지 업로드할 수 있습니다.', error: true };
    photoStates.set(object, state);
    refreshPhoto(object);
    showToast(state.text, 'error');
    return;
  }
  const state = { pending: true, text: '업로드 및 변환 중…', error: false };
  photoStates.set(object, state);
  ++selectionVersion;
  uploads++;
  refreshPhoto(object);
  try {
    const uploaded = await api('/media', { method: 'POST', file });
    if (uploaded.status !== 'ready') {
      await waitForMediaReady(uploaded.id);
    }
    object.mediaId = uploaded.id;
    touch();
    state.text = '사진을 업로드했습니다.';
    showToast('사진을 업로드했습니다.');
  } catch (error) {
    state.text = error.message;
    state.error = true;
    showToast(error.message, 'error');
  } finally {
    state.pending = false;
    uploads--;
    refreshPhoto(object);
    updateValidation();
  }
}

function bindFileDrop(target, isDisabled, onFile) {
  target.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    if (!isDisabled()) target.classList.add('drag-over');
  });
  target.addEventListener('dragleave', (event) => {
    if (!target.contains(event.relatedTarget)) target.classList.remove('drag-over');
  });
  target.addEventListener('drop', (event) => {
    const [file] = event.dataTransfer?.files || [];
    if (!file) return;
    event.preventDefault();
    target.classList.remove('drag-over');
    if (!isDisabled()) onFile(file);
  });
}

function mediaField(title, object, { emptyMessage, loading = 'eager', variant = 'display' }) {
  const input = element('input', { type: 'file', accept: photoTypes, hidden: true });
  const choose = validationControl(button('', () => input.click(), {
    className: 'btn btn-ghost btn-sm media-file-button'
  }), object, 'mediaId');
  const image = element('img', { alt: title + ' 미리보기', loading, hidden: true });

  const dropzone = element('div', { className: 'dropzone media-dropzone-card', role: 'button', tabIndex: 0 },
    element('div', { className: 'dropzone-icon' },
      makeIconSvg('M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2ZM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM21 15l-5-5L5 21', 20)),
    element('div', { className: 'dropzone-text' },
      element('strong', { textContent: emptyMessage }),
      element('span', { textContent: '클릭하거나 드래그하여 업로드 (JPG, PNG)' })));

  dropzone.addEventListener('click', () => { if (!photoStates.get(object)?.pending) input.click(); });
  dropzone.addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' || event.key === ' ') && !photoStates.get(object)?.pending) {
      event.preventDefault();
      input.click();
    }
  });

  const preview = element('div', { className: 'media-preview-box is-empty' }, image, dropzone);
  const messageNode = element('p', { className: 'status-msg', role: 'status' });

  const container = element('div', { className: 'upload' },
    element('div', { className: 'upload-header' },
      element('span', { className: 'upload-title', textContent: title }),
      choose),
    preview,
    input,
    messageNode);

  bindFileDrop(preview, () => Boolean(photoStates.get(object)?.pending), (file) => uploadPhoto(file, object));

  image.addEventListener('error', () => {
    image.hidden = true;
    dropzone.hidden = false;
    preview.classList.add('is-empty');
    dropzone.querySelector('strong').textContent = '이미지 미리보기를 불러오지 못했습니다.';
  });

  const update = () => {
    const state = photoStates.get(object);
    const src = object.mediaId ? `/media/${object.mediaId}/${variant}` : null;
    if (src !== image.getAttribute('src')) {
      if (src) image.src = src;
      else image.removeAttribute('src');
      image.hidden = !src;
      dropzone.hidden = Boolean(src);
      preview.classList.toggle('is-empty', !src);
      dropzone.querySelector('strong').textContent = emptyMessage;
    }
    choose.disabled = Boolean(state?.pending);
    const buttonText = state?.pending ? '업로드 중…' : src ? '교체' : '업로드';
    const accessibleLabel = title + (state?.pending ? ' 업로드 중' : src ? ' 교체' : ' 업로드');
    setButtonIcon(choose, state?.pending ? 'pending' : src ? 'upload' : 'photo', buttonText, true, accessibleLabel);
    choose.className = 'btn btn-ghost btn-sm btn-with-icon media-file-button';
    message(messageNode, state?.text || '', state?.error);
  };

  input.addEventListener('change', () => {
    const file = input.files[0];
    input.value = '';
    uploadPhoto(file, object);
  });
  container.addEventListener('archive:media', (event) => {
    if (event.detail === object) update();
  });
  update();
  return container;
}

function metadata(exh) {
  const { poster, titleWall, artistStatement, credits, theme } = exh;
  const slides = [];
  const posterFallbacks = [];

  function slide(type, ...children) {
    const wall = element('div', { className: `metadata-slide metadata-slide--${type}` }, ...children);
    slides.push(wall);
    const panel = element('div', { className: 'tour-slide', id: 'tour-slide-' + type, hidden: !expandedTourSlides.has(type) }, wall);
    panel.dataset.stepType = type;
    return panel;
  }

  function inline(title, object, key, { fallbackKey, ...options } = {}) {
    const input = fieldControl(title, object, key, {
      ...options, className: 'metadata-input', placeholder: poster[fallbackKey] || title
    });
    if (fallbackKey) posterFallbacks.push({ input, title, key: fallbackKey });
    return input;
  }

  function lines(title, object, key, style, { limit, required } = {}) {
    const input = inline(title, object, key, { lines: true, required, rows: 2 });
    const display = element('div', { className: 'metadata-line-display', ariaHidden: 'true' });
    function update() {
      const values = object[key]?.slice(0, limit) ?? [];
      display.replaceChildren(...(values.length ? values : [title]).map((text) =>
        element('span', { className: style, textContent: text })));
      display.classList.toggle('is-placeholder', values.length === 0);
    }
    input.addEventListener('input', update);
    update();
    return element('div', { className: 'metadata-lines' }, display, input);
  }

  function syncStyle() {
    const wallTheme = theme.wallPreset || 'warm-gallery';
    for (const wall of slides) {
      wall.dataset.theme = wallTheme;
      wall.style.setProperty('--metadata-accent', theme.accentColor || '#796358');
    }
    slides[0].dataset.titleStyle = titleWall.style || '';
    for (const sample of titleSlide.querySelectorAll('.title-style-sample')) sample.dataset.theme = wallTheme;
  }

  function syncPosterFallbacks() {
    for (const { input, title, key } of posterFallbacks) input.placeholder = poster[key] || title;
  }

  function buildTitleSlide() {
    const titleSlide = slide('title',
      element('div', { className: 'metadata-title-grid' },
        element('div', { className: 'title-wall-display', lang: 'en' },
          lines('영문 제목 (한 줄씩)', titleWall, 'lines', 'exhibition-title-line', { required: true })),
        element('div', { className: 'metadata-sidemeta' },
          lines('보조 문구 (한 줄씩)', titleWall, 'sideMetaLines', 'metadata-line'))),
      element('div', { className: 'metadata-title-sub' },
        inline('한글 제목', titleWall, 'koreanTitle', { required: true }),
        inline('제목 벽 기간', titleWall, 'period', { fallbackKey: 'period' })));
    function appearanceChoices(title, object, key, options, fallback, makePreview) {
      const choices = Object.entries(options).map(([value, text]) => ({ value, text, preview: makePreview(value) }));
      return visualChoices(title, key, choices, object[key] ?? fallback, (value) => {
        object[key] = value;
        touch();
        syncStyle();
      });
    }
    titleSlide.append(
      appearanceChoices('제목 스타일', titleWall, 'style', titleStyles, '', (value) => {
        const preview = element('span', { className: 'choice-sample title-style-sample', ariaHidden: 'true' },
          element('span', { className: 'title-wall-display', lang: 'en' },
            element('span', { className: 'exhibition-title-line', textContent: 'Study' }),
            element('span', { className: 'exhibition-title-line', textContent: 'of Light' })));
        preview.dataset.titleStyle = value;
        return preview;
      }),
      appearanceChoices('벽면 테마', theme, 'wallPreset', wallThemes, 'warm-gallery', (value) => {
        const preview = element('span', { className: 'choice-sample wall-theme-sample', ariaHidden: 'true' });
        preview.dataset.theme = value;
        return preview;
      }),
      fields(
        field('강조색', theme, 'accentColor', { type: 'color', fallback: '#796358', change: syncStyle }),
        field('전시장 표기', titleWall, 'venue')));
    return titleSlide;
  }

  function buildStatementSlide() {
    const statementSlide = slide('statement',
      element('div', { className: 'metadata-statement' },
        element('p', { className: 'metadata-kicker', textContent: "ARTIST’S STATEMENT" }),
        element('div', { className: 'metadata-statement-heading' }, inline('작가의 말', artistStatement, 'heading')),
        lines('본문 (문단마다 줄바꿈)', artistStatement, 'paragraphs', 'metadata-paragraph', { limit: 2 }),
        element('div', { className: 'metadata-statement-quote' },
          inline('인용문', artistStatement, 'quote', { multiline: true, rows: 2 })),
        element('div', { className: 'metadata-signature' }, '— ',
          inline('작가 표기', artistStatement, 'artistName', { fallbackKey: 'artist' }))));
    statementSlide.append(element('p', { className: 'compact', textContent: '관람 화면에는 본문 앞 두 문단이 표시됩니다.' }));
    return statementSlide;
  }

  function buildCreditsSlide() {
    return slide('credits',
      inline('마무리 문구', credits, 'closingQuote', { multiline: true, rows: 2 }),
      element('div', { className: 'metadata-credit-line' },
        inline('작가 표기', credits, 'artist', { fallbackKey: 'artist' }),
        inline('기획', credits, 'curator'),
        inline('기간 표기', credits, 'period', { fallbackKey: 'period' }),
        inline('작품 수 표기', credits, 'totalWorks')),
      element('div', { className: 'metadata-credit-actions', ariaHidden: 'true' },
        element('span', { textContent: '처음부터 다시' }), element('span', { textContent: '포스터 목록' })));
  }

  const titleSlide = buildTitleSlide();
  const statementSlide = buildStatementSlide();
  const creditsSlide = buildCreditsSlide();
  syncStyle();

  const information = section('전시 기본 정보',
    element('p', { className: 'compact', textContent: '공개 목록 포스터 카드와 전시 고정 주소를 설정합니다.' }),
    element('div', { className: 'exhibition-information' },
      mediaField('포스터 이미지', poster, { emptyMessage: '등록된 포스터가 없습니다.', variant: 'poster' }),
      fields(
        field('작가', poster, 'artist', { required: true, change: syncPosterFallbacks }),
        field('전시 기간', poster, 'period', { required: true, change: syncPosterFallbacks }),
        field('고정 주소 (영문 소문자·숫자·하이픈)', exh, 'slug', { required: true, disabled: current.slugLocked, placeholder: 'my-photo-exhibition' }),
        field('c2gnoEx 정렬 순서', exh, 'order', { numeric: true }),
        field('포스터 요약', poster, 'summary', { multiline: true, full: true })
      )
    )
  );
  return { information, tourSlides: { title: titleSlide, statement: statementSlide, credits: creditsSlide } };
}

function move(list, index, offset) {
  const [item] = list.splice(index, 1);
  list.splice(index + offset, 0, item);
  touch();
}

function arrows(name, index, list, rerender) {
  return [-1, 1].map((direction) => {
    const description = name + (direction < 0 ? ' 위로 이동' : ' 아래로 이동');
    const control = iconButton(direction < 0 ? 'up' : 'down', description, () => {
      move(list, index, direction);
      rerender();
      [...document.querySelectorAll('[data-move]')].find((node) => node.dataset.move === description && !node.disabled)?.focus();
    }, { disabled: !list[index + direction] });
    control.dataset.move = description;
    return control;
  });
}

function newStation(exh) {
  const id = crypto.randomUUID();
  const station = {
    id, roomLabel: '전시실 ' + (exh.stations.length + 1), layout: 'single-hero',
    panels: [], placard: {}, placardVisible: true, desktop: {}, mobile: null
  };
  appendPanel(station);
  exh.stations.push(station);
  const credits = exh.tour.findIndex((step) => step.type === 'credits');
  exh.tour.splice(credits, 0, { type: 'artwork', stationId: id, visible: true });
  activeRoom = id;
  activeEditorTab = 'rooms';
  touch();
  renderEditor();
  editor.querySelector('[data-layout-focus="upload-0"]')?.focus();
}

function placeCustomItem(station, id) {
  const ids = station.panels.map((panel) => panel.id);
  if (station.placardVisible) ids.push(layout.PLACARD);
  for (const [boxes, defaultBoxes] of [[station.desktop, layout.desktopBoxes], [station.mobile, layout.mobileBoxes]]) {
    if (!boxes || boxes[id]) continue;
    const box = layout.availableBox(boxes, id, ids, defaultBoxes(station)[id]);
    if (box) boxes[id] = box;
  }
}

function appendPanel(station) {
  const panel = { id: crypto.randomUUID(), title: '' };
  station.panels.push(panel);
  if (station.layout === 'custom') placeCustomItem(station, panel.id);
  return panel;
}

function setTourSlideExpanded(panel, expanded) {
  const type = panel.dataset.stepType;
  if (expanded) expandedTourSlides.add(type);
  else expandedTourSlides.delete(type);
  panel.hidden = !expanded;
  panel.previousElementSibling.querySelector('.tour-slide-toggle').setAttribute('aria-expanded', String(expanded));
}

function tourSection(exh, tourSlides) {
  const rooms = new Map(exh.stations.map((station) => [station.id, station]));
  const steps = exh.tour.map((step, index) => {
    const station = rooms.get(step.stationId);
    const caption = station ? (station.roomLabel || station.placard.title || '전시실') : stepNames[step.type];
    const panel = tourSlides[step.type];
    const open = station ? button(caption, () => {
      activeRoom = station.id;
      activeEditorTab = 'rooms';
      renderEditor();
      $('#room-name')?.focus();
    }) : button(caption, () => setTourSlideExpanded(panel, panel.hidden), { className: 'tour-slide-toggle' });

    if (station) {
      validationControl(open, station, 'open');
      if (station.id === activeRoom) open.setAttribute('aria-current', 'true');
    } else {
      open.setAttribute('aria-controls', panel.id);
      open.setAttribute('aria-expanded', String(!panel.hidden));
    }

    const grip = element('button', {
      className: 'tour-grip', type: 'button', textContent: '⠿',
      ariaLabel: caption + ' 순서 변경', title: '드래그하거나 위·아래 방향키로 이동'
    });
    grip.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');

    const visibility = toggle(caption + ' 표시', step.visible, (checked) => {
      step.visible = checked;
      updateValidation();
    }, '표시');
    if (station) validationControl(visibility.firstElementChild, step, 'visible');

    return element('li', {},
      element('div', { className: 'row between' },
        element('div', { className: 'row tour-step' },
          element('span', { className: 'tour-number', textContent: String(index + 1), ariaHidden: 'true' }),
          grip, open),
        element('div', { className: 'row' },
          visibility,
          element('div', { className: 'order-controls' }, ...arrows(caption, index, exh.tour, renderEditor)))),
      panel);
  });

  const list = element('ol', { className: 'tour', role: 'list' }, ...steps);
  bindTourOrder(list, (from, to) => {
    move(exh.tour, from, to - from);
    renderEditor();
    editor.querySelectorAll('.tour-grip')[to]?.focus({ preventScroll: true });
  });

  return section('관람 동선',
    element('p', { className: 'compact', textContent: '항목 이름을 눌러 제목 벽·작가의 말·전시실을 편집하고, 손잡이를 끌어 관람 순서를 바꾸세요.' }),
    list,
    element('div', { className: 'row' },
      validationControl(iconButton('add', '전시실 추가', () => newStation(exh), {
        showLabel: true,
        className: 'btn btn-primary btn-sm',
        disabled: exh.stations.length >= 30
      }), exh, 'addRoom'))
  );
}

function createLayoutSelector(station) {
  function selectLayout(value) {
    if (value === station.layout) return;
    if (value === 'custom') {
      station.desktop = layout.templatePreview(station, false).boxes;
      for (const id of Object.keys(station.desktop)) {
        if (id.startsWith('@slot-')) delete station.desktop[id];
      }
      station.mobile = null;
    }
    station.layout = value;
    if (station.layout === 'custom') {
      station.panels.forEach(({ id }) => placeCustomItem(station, id));
    }
    touch();
    renderEditor();
    editor.querySelector('input[name="room-layout"]:checked')?.focus({ preventScroll: true });
  }

  function option(value, text, caption, boxes) {
    const preview = element('span', {
      className: 'layout-option-preview' + (value === 'custom' ? ' layout-option-custom' : ''), ariaHidden: 'true'
    });
    for (const box of boxes) {
      const artwork = element('span');
      layout.position(artwork, box);
      preview.append(artwork);
    }
    return { value, text, caption, preview };
  }

  const choices = Object.entries(layout.presets).map(([value, { title, count }]) => {
    const { boxes } = layout.templatePreview({ layout: value, panels: [], placardVisible: false }, false);
    return option(value, title, `${count}점`, Object.values(boxes));
  });
  choices.push(option('custom', '자유 배치', station.layout === 'custom' ? '직접 편집' : '현재 배치에서 편집', [
    { x: .14, y: .12, w: .35, h: .66 },
    { x: .56, y: .24, w: .30, h: .32 },
    { x: .60, y: .66, w: .20, h: .20 }
  ]));
  const selector = visualChoices('레이아웃', 'room-layout', choices, station.layout, selectLayout);
  const selected = selector.querySelector(':checked');
  if (selected) validationControl(selected, station, 'layout');
  return selector;
}

function createPlacardDialog(placard) {
  const dialog = element('dialog', { className: 'placard-editor', ariaLabel: '명판 편집' });
  const surface = window.GalleryPlacard.createSurface(placard, (key, title, className) =>
    fieldControl(title, placard, key, {
      className, placeholder: title,
      autofocus: key === 'title',
      ...(key === 'curatorialNote' ? { multiline: true, rows: 3 } : {})
    }));
  dialog.append(
    element('header', { className: 'row between' },
      element('h3', { textContent: '명판 편집' }),
      iconButton('done', '완료', () => dialog.close(), { showLabel: true, className: 'btn btn-primary btn-sm' })),
    element('div', { className: 'placard-editor-content' },
      element('div', { className: 'placard-editor-board' }, surface),
      field('영문 제목 (관리용)', placard, 'titleEn'))
  );
  return dialog;
}

function createPanelListItem(station, panel, index) {
  const caption = '작품 ' + (index + 1);
  return element('li', {},
    element('div', { className: 'row between' },
      element('h3', { textContent: caption }),
      element('div', { className: 'row artwork-actions' },
        element('div', { className: 'order-controls' }, ...arrows(caption, index, station.panels, renderEditor)),
        iconButton('delete', caption + ' 제거', () => {
          if (!window.confirm(caption + '을 전시실에서 제거할까요?')) return;
          station.panels.splice(index, 1);
          delete station.desktop[panel.id];
          if (station.mobile) delete station.mobile[panel.id];
          touch();
          renderEditor();
        }, { className: 'btn btn-danger btn-icon' })
      )),
    element('div', { className: 'artwork-detail' },
      mediaField(caption + ' 사진', panel, { emptyMessage: '등록된 작품 사진이 없습니다.', loading: 'lazy' }),
      fields(
        field('작품 제목', panel, 'title', { required: true }),
        field('크기 표기', panel, 'dimensions'),
        field('작품 설명', panel, 'note', { multiline: true, full: true })
      )
    )
  );
}

function addArtworkPanel(station, layoutState) {
  const panel = appendPanel(station);
  layoutState.selected = panel.id;
  touch();
  renderEditor();
  const index = station.panels.indexOf(panel);
  const slot = editor.querySelector(`[data-layout-focus="upload-${index}"]`);
  if (slot) {
    slot.focus();
    return;
  }
  const artwork = editor.querySelectorAll('.artwork-list > li')[index];
  artwork.closest('details').open = true;
  artwork.querySelector('.media-file-button').focus();
}

function removeStation(exh, key, station) {
  if (!window.confirm((station.roomLabel || '전시실') + '을 제거할까요?')) return;
  exh.stations = exh.stations.filter((item) => item.id !== key);
  exh.tour = exh.tour.filter((step) => step.stationId !== key);
  activeRoom = exh.stations[0]?.id || null;
  touch();
  renderEditor();
}

function roomSection(exh, station) {
  const key = station.id;
  const layoutState = roomStates.get(key) || { mobile: false, selected: null };
  roomStates.set(key, layoutState);
  const roomName = fieldControl('전시실 이름', station, 'roomLabel', {
    id: 'room-name',
    className: 'slide-room-name',
    placeholder: '전시실 이름',
    change: () => {
      const labelText = station.roomLabel || '전시실';
      const roomPill = editor.querySelector(`.room-pill[data-room-id="${CSS.escape(key)}"]`);
      if (roomPill) roomPill.textContent = labelText;
      const roomButton = editor.querySelector('.tour button[aria-current="true"]');
      if (roomButton) {
        roomButton.textContent = labelText;
        roomButton.parentElement.querySelector('.tour-grip').setAttribute('aria-label', labelText + ' 순서 변경');
      }
    }
  });
  const layoutChoice = createLayoutSelector(station);
  const placardDialog = createPlacardDialog(station.placard);
  const canvasField = layoutEditor(station, layoutState, {
    changed: touch,
    fieldControl,
    validationControl,
    updateValidation,
    editPlacard: () => placardDialog.showModal(),
    photoTypes,
    photoState: (panel) => photoStates.get(panel),
    preview: () => {
      previewSize(layoutState.mobile);
      showPreview(key);
    },
    upload: (index, file) => {
      if (!file) return;
      if (!station.panels[index]) {
        while (station.panels.length <= index) appendPanel(station);
        touch();
        renderEditor();
        editor.querySelector(`[data-layout-focus="upload-${index}"]`)?.focus({ preventScroll: true });
      }
      uploadPhoto(file, station.panels[index]);
    }
  });
  const panels = station.panels.map((panel, index) => createPanelListItem(station, panel, index));

  return section('전시실 편집',
    layoutChoice,
    toggle('명판 표시', station.placardVisible, (checked) => {
      station.placardVisible = checked;
      if (checked && station.layout === 'custom') placeCustomItem(station, layout.PLACARD);
      renderEditor();
    }),
    element('div', { className: 'slide-editor' }, roomName, canvasField),
    element('div', { className: 'row room-artwork-actions' },
      validationControl(iconButton('add', '작품 추가', () => addArtworkPanel(station, layoutState), {
        showLabel: true,
        className: 'btn btn-ghost btn-sm',
        disabled: station.panels.length >= 12
      }), station, 'addPanel')),
    placardDialog,
    panels.length ? disclosure(`작품 세부 설정 (${panels.length})`, element('ul', { className: 'artwork-list' }, ...panels)) : null,
    element('div', { className: 'room-danger-footer' },
      iconButton('delete', '전시실 제거', () => removeStation(exh, key, station), {
        showLabel: true,
        className: 'btn btn-danger btn-sm'
      }))
  );
}

function setButtonStatus() {
  editor.querySelectorAll('.save-control').forEach((control) => { control.disabled = saving; });
}

async function save(status) {
  if (saving) return;
  if (uploads) {
    editorMessage('사진 변환이 끝나면 저장하세요.', true);
    showToast('사진 변환이 끝나면 저장하세요.', 'error');
    return;
  }
  validationStatus = status;
  editorMessage('');
  if (updateValidation({ reveal: true, focus: true })) {
    showToast('필수 입력 항목을 확인해 주세요.', 'error');
    return;
  }
  validationStatus = null;
  const { id, ...exhibition } = current.exhibition;
  saving = true;
  editor.inert = true;
  setButtonStatus();
  editorMessage('저장 중…');
  try {
    current = await api('/exhibitions' + (id ? '/' + id : ''), {
      method: id ? 'PUT' : 'POST', data: { exhibition, status, version: current.version }
    });
    dirty = false;
    const savedText = status === 'published' ? '공개 전시에 반영했습니다.' : '초안을 저장했습니다.';
    editorMessage(savedText);
    showToast(savedText);
    renderEditor();
    try {
      await loadExhibitions();
    } catch (error) {
      message(globalStatus, error.message, true);
    }
  } catch (error) {
    editorMessage(error.message, true);
    showToast(error.message, 'error');
  } finally {
    saving = false;
    editor.inert = false;
    setButtonStatus();
  }
}

function exitToDashboard() {
  if (!mayLeave()) return;
  ++selectionVersion;
  current = null;
  dirty = false;
  setView('dashboard');
  renderDirectory();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function startNewExhibition() {
  if (view === 'editor' && !mayLeave()) return;
  ++selectionVersion;
  activate(blank());
  editor.querySelector('h1')?.focus();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderEditor() {
  validationControls.clear();
  if (!current) {
    setView('dashboard');
    return;
  }
  const exh = current.exhibition;
  const published = current.status === 'published';

  const backBtn = iconButton('back', '전시 목록', exitToDashboard, {
    showLabel: true,
    className: 'btn btn-ghost btn-sm'
  });

  const indicator = element('span', {
    className: 'state-pill', id: 'dirty',
    textContent: dirty ? '저장되지 않은 변경' : published ? '공개 중' : '초안'
  });
  indicator.dataset.state = dirty ? 'dirty' : current.status;

  const publication = element('div', { className: 'editor-publication' },
    indicator,
    published ? element('a', {
      href: '/exhibitions/' + exh.slug, target: '_blank', rel: 'noopener noreferrer',
      className: 'btn btn-ghost btn-sm', textContent: '공개 전시 ↗'
    }) : null,
    published ? button('비공개로 전환', () => {
      if (window.confirm('이 전시를 비공개로 전환할까요?')) save('draft');
    }, { className: 'btn btn-danger btn-sm save-control' }) : null
  );

  const heading = element('h1', { tabIndex: -1, textContent: exh.titleWall.koreanTitle || '새 전시' });
  const tools = element('div', { className: 'editor-actions' },
    iconButton('preview', '미리보기', () => showPreview(), { showLabel: true, className: 'btn btn-ghost' }),
    !published && exh.id
      ? button('초안 저장', () => save('draft'), { className: 'btn btn-ghost save-control' })
      : null,
    !published && exh.id
      ? button('공개', () => save('published'), { className: 'btn btn-primary save-control' })
      : button(published ? '변경 저장' : '초안 저장', () => save(current.status), { className: 'btn btn-primary save-control' })
  );

  const status = element('p', { id: 'editor-status', className: 'status-msg', role: 'status', ariaLive: 'polite' });
  message(status, lastStatus.text, lastStatus.error);

  const tabs = element('div', { className: 'admin-tabs', role: 'tablist', ariaLabel: '전시 편집 섹션' },
    ...[
      ['info', '기본 정보', null],
      ['tour', '관람 동선', exh.tour.length],
      ['rooms', '전시실 편집', exh.stations.length]
    ].map(([key, text, count]) => {
      const tabBtn = element('button', {
        type: 'button',
        className: 'admin-tab' + (activeEditorTab === key ? ' active' : '')
      },
      element('span', { textContent: text }),
      count !== null ? element('span', { className: 'tab-count', textContent: String(count) }) : null);
      tabBtn.dataset.editorTab = key;
      tabBtn.setAttribute('role', 'tab');
      tabBtn.setAttribute('aria-selected', String(activeEditorTab === key));
      tabBtn.addEventListener('click', () => setActiveEditorTab(key));
      return tabBtn;
    })
  );

  const headerPanel = element('section', { className: 'panel editor-header-panel' },
    element('div', { className: 'editor-header-top' }, backBtn, publication),
    element('div', { className: 'editor-titlebar' }, heading, tools),
    status,
    tabs
  );

  const { information, tourSlides } = metadata(exh);
  const tour = tourSection(exh, tourSlides);

  const roomPills = exh.stations.map((station, index) => {
    const pill = button(station.roomLabel || `전시실 ${index + 1}`, () => {
      activeRoom = station.id;
      activeEditorTab = 'rooms';
      renderEditor();
    }, { className: 'room-pill' });
    pill.dataset.roomId = station.id;
    if (station.id === activeRoom) pill.setAttribute('aria-current', 'true');
    validationControl(pill, station, 'open');
    return pill;
  });

  const addRoomPill = iconButton('add', '전시실 추가', () => newStation(exh), {
    showLabel: true,
    className: 'btn btn-ghost btn-sm',
    disabled: exh.stations.length >= 30
  });

  const station = exh.stations.find((item) => item.id === activeRoom);
  const roomContent = station
    ? roomSection(exh, station)
    : element('div', { className: 'room-empty-state' },
      element('p', { textContent: '아직 추가된 전시실이 없습니다.' }),
      iconButton('add', '첫 전시실 추가', () => newStation(exh), {
        showLabel: true,
        className: 'btn btn-primary'
      }));

  const infoPanel = element('div', {
    className: 'editor-tab-panel' + (activeEditorTab === 'info' ? ' active' : '')
  }, element('section', { className: 'panel' }, information));
  infoPanel.dataset.editorPanel = 'info';

  const tourPanel = element('div', {
    className: 'editor-tab-panel' + (activeEditorTab === 'tour' ? ' active' : '')
  }, element('section', { className: 'panel' }, tour));
  tourPanel.dataset.editorPanel = 'tour';

  const roomsPanel = element('div', {
    className: 'editor-tab-panel' + (activeEditorTab === 'rooms' ? ' active' : '')
  }, element('section', { className: 'panel stack' },
    element('div', { className: 'room-switcher' }, ...roomPills, addRoomPill),
    roomContent));
  roomsPanel.dataset.editorPanel = 'rooms';

  const openSections = new Set([...editor.querySelectorAll('details[open] > summary')].map((node) => node.textContent));
  editor.replaceChildren(headerPanel, infoPanel, tourPanel, roomsPanel);
  editor.querySelectorAll('details > summary').forEach((node) => {
    node.parentElement.open = openSections.has(node.textContent);
  });
  updateValidation({ reveal: true });
}

async function showPreview(stationId) {
  if (preparingPreview || previewDialog.open) return;
  if (uploads) {
    editorMessage('사진 변환이 끝나면 미리보기를 열어 주세요.', true);
    showToast('사진 변환이 끝나면 미리보기를 열어 주세요.', 'error');
    return;
  }
  const record = current;
  const { id, ...exhibition } = record.exhibition;
  const tour = stationId
    ? exhibition.tour.map((step) => step.stationId === stationId ? { ...step, visible: true } : step)
    : exhibition.tour;
  preparingPreview = true;
  previewDocument = null;
  previewLink.hidden = true;
  previewDialog.showModal();
  previewFrame.src = 'preview/draft';
  try {
    const data = await api('/exhibitions/preview', { method: 'POST', data: { ...exhibition, tour, slug: 'preview' } });
    if (!previewDialog.open || record !== current) return;
    previewDocument = { type: 'archive:draft-preview', exhibition: data, stationId };
    previewFrame.contentWindow.postMessage(previewDocument, window.location.origin);
    if (id && !dirty) {
      previewLink.href = 'preview/' + encodeURIComponent(id) + '?v=' + record.version;
      previewLink.hidden = false;
    }
  } catch (error) {
    if (previewDialog.open) {
      previewDialog.close();
      editorMessage(error.message, true);
      showToast(error.message, 'error');
    }
  } finally {
    preparingPreview = false;
  }
}

function previewSize(mobile) {
  previewFrame.classList.toggle('mobile', mobile);
  $('#preview-desktop').setAttribute('aria-pressed', String(!mobile));
  $('#preview-mobile').setAttribute('aria-pressed', String(mobile));
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return (bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1) + ' ' + units[index];
}

function bindArchiveActions() {
  const fileInput = archiveForm.elements.snapshot;
  const submit = archiveForm.querySelector('button[type="submit"]');
  const download = $('#backup-download');

  const updateSelectedFile = () => {
    const file = fileInput.files[0];
    restoreFileName.textContent = file
      ? `${file.name} (${formatBytes(file.size)})`
      : '백업 파일 선택 또는 끌어다 놓기';
  };

  archiveOpen.addEventListener('click', () => {
    if (view === 'editor' && !mayLeave()) return;
    current = null;
    dirty = false;
    setView('dashboard');
    setDashboardTab('backup');
  });

  fileInput.addEventListener('change', () => {
    message(archiveStatus, '');
    updateSelectedFile();
  });

  if (restoreDropzone) {
    restoreDropzone.addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && !restoring) {
        event.preventDefault();
        fileInput.click();
      }
    });
    bindFileDrop(restoreDropzone, () => restoring, (file) => {
      const transfer = new DataTransfer();
      transfer.items.add(file);
      fileInput.files = transfer.files;
      message(archiveStatus, '');
      updateSelectedFile();
    });
  }

  download.addEventListener('click', (event) => {
    if (restoring) {
      event.preventDefault();
      return;
    }
    message(archiveStatus, '백업을 준비합니다. 브라우저의 다운로드에서 진행 상태를 확인하세요.');
    showToast('백업 파일 다운로드를 시작합니다.');
  });

  archiveForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const file = fileInput.files[0];
    if (!file || restoring) return;
    if (file.size > 1024 ** 3) {
      message(archiveStatus, '백업 파일은 1 GiB까지 업로드할 수 있습니다.', true);
      return;
    }
    if (saving || uploads) {
      message(archiveStatus, '전시 저장과 사진 업로드가 끝난 뒤 복원해 주세요.', true);
      return;
    }
    const unsaved = dirty ? '\n이 탭에서 저장하지 않은 변경도 사라집니다.' : '';
    if (!window.confirm('현재 전시와 사진을 백업 파일의 내용으로 교체할까요?' + unsaved)) return;
    restoring = true;
    fileInput.disabled = submit.disabled = true;
    download.setAttribute('aria-disabled', 'true');
    archiveForm.setAttribute('aria-busy', 'true');
    message(archiveStatus, '백업 파일을 업로드하고 검사하는 중입니다. 이 창을 열어 두세요.');
    try {
      await api('/restore', { method: 'POST', file });
      ++selectionVersion;
      current = null;
      dirty = false;
      entries = [];
      renderDirectory();
      archiveForm.reset();
      updateSelectedFile();
      message(archiveStatus, '');
      setSession(false);
      message(globalStatus, '전시와 사진을 복원했습니다. 다시 로그인해 주세요.');
      showToast('백업에서 복원했습니다.');
      loginForm.elements.username.focus();
    } catch (error) {
      message(archiveStatus, error.message, true);
      showToast(error.message, 'error');
    } finally {
      restoring = false;
      fileInput.disabled = submit.disabled = false;
      download.removeAttribute('aria-disabled');
      archiveForm.removeAttribute('aria-busy');
    }
  });
}

function bindGlobalEvents() {
  bindArchiveActions();

  brandHome?.addEventListener('click', () => {
    if (view === 'editor') {
      exitToDashboard();
    } else {
      setDashboardTab('exhibitions');
    }
  });

  document.querySelectorAll('[data-dashboard-tab]').forEach((tab) => {
    tab.addEventListener('click', () => setDashboardTab(tab.dataset.dashboardTab));
  });

  filterSearch?.addEventListener('input', () => renderDirectory());
  filterStatus?.addEventListener('change', () => renderDirectory());

  refreshButton?.addEventListener('click', async () => {
    try {
      if (view === 'editor' && current?.exhibition.id) {
        if (!mayLeave()) return;
        const fresh = await api('/exhibitions/' + current.exhibition.id);
        activate(fresh, { tab: activeEditorTab });
        showToast('최신 내용을 불러왔습니다.');
      } else {
        await loadExhibitions();
        showToast('새로고침 완료');
      }
    } catch (error) {
      showToast(error.message, 'error');
    }
  });

  window.addEventListener('resize', () => {
    if (view === 'dashboard' && activeDashboardTab === 'exhibitions') {
      refreshAllIndicators(true);
    }
  });

  $('#preview-desktop').addEventListener('click', () => previewSize(false));
  $('#preview-mobile').addEventListener('click', () => previewSize(true));
  $('#preview-close').addEventListener('click', () => previewDialog.close());
  previewDialog.addEventListener('close', () => {
    if (previewDialog.open) return;
    previewDocument = null;
    previewFrame.removeAttribute('src');
  });
  window.addEventListener('message', (event) => {
    if (!previewDialog.open || event.origin !== window.location.origin || event.source !== previewFrame.contentWindow) return;
    if (event.data === 'archive:close-preview') previewDialog.close();
    if (event.data === 'archive:request-draft-preview' && previewDocument) {
      event.source.postMessage(previewDocument, event.origin);
    }
  });

  $('#new-exhibition').addEventListener('click', startNewExhibition);

  editor.addEventListener('input', () => {
    if (validationStatus) updateValidation();
  });

  window.addEventListener('beforeunload', (event) => {
    if (dirty || restoring) event.preventDefault();
  });

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = loginForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    message(globalStatus, '');
    message(loginStatus, '');
    try {
      const data = Object.fromEntries(new FormData(loginForm));
      await api('/csrf');
      await api('/session', { method: 'POST', data });
      loginForm.reset();
      setSession(true);
      message(globalStatus, '');
      await loadExhibitions();
    } catch (error) {
      message(loginForm.hidden ? globalStatus : loginStatus, error.message, true);
    } finally {
      submit.disabled = false;
    }
  });

  logout.addEventListener('click', async () => {
    if (view === 'editor' && !mayLeave()) return;
    try {
      await api('/session', { method: 'DELETE' });
      current = null;
      dirty = false;
      setSession(false);
      message(globalStatus, '로그아웃했습니다.');
    } catch (error) {
      message(globalStatus, error.message, true);
      showToast(error.message, 'error');
    }
  });
}

async function start() {
  try {
    await api('/session');
    setSession(true);
    message(globalStatus, '');
    await loadExhibitions();
  } catch (error) {
    if (error.status === 401) {
      setSession(false);
      message(globalStatus, '');
    } else message(globalStatus, error.message, true);
  }
}

document.querySelectorAll('button[data-icon]').forEach((control) => {
  setButtonIcon(control, control.dataset.icon, control.textContent.trim(), control.hasAttribute('data-icon-label'));
});
initThemeToggle();
bindGlobalEvents();
start();
