import { button, element, iconButton, label } from './dom.js';
import { MEDIA_EVENT } from './constants.js';

const layout = window.GalleryLayout;
const boxFieldLabels = { x: '왼쪽 (%)', y: '위쪽 (%)', w: '너비 (%)', h: '높이 (%)' };
const emptySlot = '@slot-0';
const snapDistance = 6;

function nearestSnap(position, offsets, min, max, targets, tolerance) {
  let nearest = null;
  for (const edge of targets) {
    for (const offset of offsets) {
      const aligned = edge - offset;
      const distance = Math.abs(aligned - position);
      if (aligned < min || aligned > max || distance > tolerance) continue;
      if (!nearest || distance < nearest.distance) nearest = { position: aligned, edge, distance };
    }
  }
  return nearest;
}

function collectSnapTargets(boxes, ids, excludeId) {
  const xEdges = [0, 1];
  const yEdges = [0, 1];
  const widths = [];
  const heights = [];
  for (const otherId of ids) {
    const other = boxes[otherId];
    if (otherId === excludeId || !other) continue;
    const { x, y, w, h } = other;
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
    xEdges.push(x, x + w);
    yEdges.push(y, y + h);
    widths.push(w);
    heights.push(h);
  }
  return { xEdges, yEdges, widths, heights };
}

function showGuide(guide, edge) {
  guide.hidden = edge === undefined;
  if (edge !== undefined) guide.style.setProperty('--guide-edge', `${edge * 100}%`);
}

function resizeAxis(guide, origin, requestedSize, edges, sizes, tolerance) {
  const maxSize = 1 - origin;
  const size = Math.max(.02, Math.min(maxSize, requestedSize));
  const targets = edges.map((edge) => edge - origin).concat(sizes);
  const snap = nearestSnap(size, [0], .02, maxSize, targets, tolerance);
  showGuide(guide, snap && origin + snap.position);
  return snap?.position ?? size;
}

function moveAxis(guide, requestedPos, size, edges, tolerance) {
  const limit = 1 - size;
  const clamped = Math.max(0, Math.min(limit, requestedPos));
  const snap = nearestSnap(clamped, [0, size], 0, limit, edges, tolerance);
  showGuide(guide, snap?.edge);
  return snap?.position ?? clamped;
}

function bindSlotDropZone(item, pending, onDropFile) {
  item.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = pending ? 'none' : 'copy';
    item.classList.toggle('is-drop-target', !pending);
  });
  item.addEventListener('dragleave', (event) => {
    if (!item.contains(event.relatedTarget)) item.classList.remove('is-drop-target');
  });
  item.addEventListener('drop', (event) => {
    const [file] = event.dataTransfer.files;
    if (!file) return;
    event.preventDefault();
    item.classList.remove('is-drop-target');
    if (!pending) onDropFile(file);
  });
}

function restoreLayoutFocus(root, focus, selection) {
  if (!focus) return;
  const control = root.querySelector(`[data-layout-focus="${CSS.escape(focus)}"]`);
  control?.focus({ preventScroll: true });
  if (selection) control?.setSelectionRange(...selection);
}

export function layoutEditor(station, state, {
  changed, fieldControl, validationControl, updateValidation, editPlacard, photoTypes, photoState, preview, upload
}) {
  const root = element('div', { className: 'layout-tool' });
  const custom = station.layout === 'custom';
  let activeDrag = null;

  function createCustomControls({
    boxes, ids, key, name, automatic, editable, defaults, items, inputs, entries, issues, updateInputs, updateIssues
  }) {
    const select = element('select', { disabled: !ids.length });
    select.dataset.layoutFocus = 'selection';
    ids.forEach((id) => select.append(element('option', { value: id, textContent: name(id), selected: id === key })));
    select.addEventListener('change', () => { state.selected = select.value; render(); });
    if (key && boxes[key]) {
      for (const [field, text] of Object.entries(boxFieldLabels)) {
        const input = element('input', { type: 'number', step: 'any', inputMode: 'decimal', disabled: automatic });
        input.dataset.layoutFocus = field;
        input.addEventListener('change', () => {
          if (!Number.isFinite(input.valueAsNumber)) {
            updateInputs();
            return;
          }
          boxes[key][field] = input.valueAsNumber / 100;
          layout.position(items.get(key), boxes[key]);
          changed();
          updateIssues();
        });
        inputs.set(field, input);
        entries.append(label(text, input));
      }
    }
    const placeStatus = element('p', { className: 'message is-error', role: 'status' });
    const place = key && !boxes[key] && editable ? iconButton('place', '선택한 항목 배치', () => {
      const initial = defaults(station)[key];
      const box = layout.availableBox(boxes, key, ids, initial);
      if (!box) {
        placeStatus.textContent = '빈 공간을 만들면 이 항목을 배치할 수 있습니다.';
        return;
      }
      boxes[key] = box;
      changed();
      render();
    }, { showLabel: true, className: 'btn btn-ghost btn-sm' }) : null;
    return element('div', { className: 'stack' }, label('배치 항목', select), entries, place, placeStatus, issues);
  }

  function createCanvasItem(id, box, index, panel, {
    ids, key, editable, boxes, canvas, items, verticalGuide, horizontalGuide, updateIssues, updateInputs, onPickFile
  }) {
    const placard = id === layout.PLACARD;
    const selectable = custom && ids.includes(id);
    const empty = !placard && !panel?.mediaId;
    const hasPanel = panel && station.panels[index] === panel;
    const className = 'canvas-item' + (placard ? ' canvas-placard' : '') + (empty ? ' is-empty' : '');
    const item = element('div', { className });
    item.classList.toggle('selected', selectable && key === id);
    if (panel?.mediaId) {
      item.append(element('img', { alt: '', src: '/media/' + panel.mediaId + '/thumb', draggable: false }));
    }
    if (selectable) {
      const handle = button('', () => { state.selected = id; render(); }, {
        className: 'canvas-position', ariaLabel: (placard ? '명판' : '작품 ' + (index + 1)) + ' 배치'
      });
      handle.dataset.layoutFocus = 'position-' + id;
      if (placard) handle.append(element('span', { className: 'placard-move', textContent: '↕', ariaHidden: 'true' }));
      if (editable) {
        handle.classList.add('is-movable');
        handle.append(element('span', { className: 'resize-grip', ariaHidden: 'true' }));
        bindPointer({ handle, item, canvas, boxes, ids, id, verticalGuide, horizontalGuide, updateIssues, updateInputs });
      }
      item.append(handle);
    }

    if (placard) {
      const title = fieldControl('명판 제목', station.placard, 'title', {
        className: 'canvas-text', placeholder: '명판 제목'
      });
      title.dataset.layoutFocus = 'placard-title';
      const details = iconButton('edit', '명판 내용 편집', editPlacard, {
        className: 'canvas-placard-details'
      });
      details.dataset.layoutFocus = 'placard-details';
      item.append(element('div', { className: 'canvas-placard-content' }, title, details));
    } else {
      const pending = Boolean(photoState(panel)?.pending);
      const action = empty ? '업로드' : '교체';
      const text = `작품 ${index + 1} 사진 ${action}`;
      const uploadButton = iconButton(pending ? 'pending' : empty ? 'photo' : 'upload', text, () => {
        if (!pending) onPickFile(index);
      }, { className: 'canvas-upload' });
      uploadButton.dataset.layoutFocus = 'upload-' + index;
      if (pending) uploadButton.setAttribute('aria-disabled', 'true');
      if (empty && !selectable) uploadButton.classList.add('covers-slot');
      if (hasPanel) validationControl(uploadButton, panel, 'mediaId');
      else validationControl(uploadButton, station, 'addPanel');
      item.append(uploadButton, element('span', {
        className: 'canvas-artwork-number', textContent: String(index + 1), ariaHidden: 'true'
      }));
      if (hasPanel) {
        const title = fieldControl(`작품 ${index + 1} 제목`, panel, 'title', {
          className: 'canvas-text canvas-artwork-title', placeholder: '작품 제목', required: true
        });
        title.dataset.layoutFocus = 'title-' + id;
        item.append(title);
      }
      bindSlotDropZone(item, pending, (file) => upload(index, file));
    }
    layout.position(item, box);
    items.set(id, item);
    canvas.append(item);
  }

  function render() {
    const active = document.activeElement;
    const focus = root.contains(active) ? active.dataset.layoutFocus : null;
    const selection = focus && active.classList.contains('canvas-text')
      ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
    const mobile = state.mobile;
    const automatic = custom && mobile && station.mobile === null;
    const editable = custom && !automatic;
    const defaults = mobile ? layout.mobileBoxes : layout.desktopBoxes;
    const template = custom
      ? { panels: station.panels, boxes: mobile ? station.mobile || defaults(station) : station.desktop }
      : layout.templatePreview(station, mobile);
    const { boxes } = template;
    const items = new Map();
    const ids = template.panels.map(({ id }) => id);
    if (station.placardVisible) ids.push(layout.PLACARD);
    const name = (id) => {
      if (id === layout.PLACARD) return '명판';
      const index = ids.indexOf(id);
      return template.panels[index]?.title || ('작품 ' + (index + 1));
    };
    if (!ids.includes(state.selected)) state.selected = ids[0];
    const key = state.selected;

    const viewTab = (text, mode) => {
      const tab = iconButton(mode ? 'mobile' : 'desktop', text, () => { state.mobile = mode; render(); });
      tab.dataset.layoutFocus = mode ? 'mobile' : 'desktop';
      tab.setAttribute('aria-pressed', String(mobile === mode));
      return tab;
    };
    const desktopTab = viewTab('데스크톱 배치', false);
    const mobileTab = viewTab('모바일 배치', true);
    const viewportGroup = element('div', { className: 'segmented-group', role: 'group', ariaLabel: '배치 화면 선택' },
      desktopTab, mobileTab);
    const mode = custom && mobile ? iconButton(automatic ? 'edit' : 'reset', automatic ? '모바일 직접 편집' : '자동 배치로 되돌리기', () => {
      if (!automatic && !window.confirm('휴대폰에서 자동 배치를 다시 적용할까요?')) return;
      station.mobile = automatic ? defaults(station) : null;
      changed();
      render();
    }, { showLabel: true, className: 'btn btn-ghost btn-sm' }) : null;
    if (mode) mode.dataset.layoutFocus = 'mode';

    const canvas = element('div', { className: 'canvas' + (mobile ? ' mobile' : '') });
    const verticalGuide = element('div', { className: 'canvas-guide vertical', hidden: true, ariaHidden: 'true' });
    const horizontalGuide = element('div', { className: 'canvas-guide horizontal', hidden: true, ariaHidden: 'true' });
    canvas.addEventListener('dragover', (event) => {
      if (!event.defaultPrevented && event.dataTransfer.types.includes('Files')) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'none';
      }
    });
    canvas.addEventListener('drop', (event) => {
      if (event.dataTransfer.files.length) event.preventDefault();
    });
    const fileInput = element('input', { type: 'file', accept: photoTypes, hidden: true });
    let fileIndex;
    fileInput.addEventListener('change', () => upload(fileIndex, fileInput.files[0]));

    const entries = element('div', { className: 'box-entries' });
    const issues = element('ul', { className: 'box-issue' });
    const inputs = new Map();

    function updateInputs() {
      for (const [field, input] of inputs) input.value = (boxes[key][field] * 100).toFixed(2);
    }

    function updateIssues() {
      const errors = layout.issues(boxes, ids);
      for (const [id, item] of items) item.classList.toggle('invalid', errors.has(id));
      issues.replaceChildren(...[...errors].map(([id, message]) =>
        element('li', { textContent: name(id) + ' · ' + message })));
      issues.hidden = !errors.size;
    }

    const controls = custom
      ? createCustomControls({ boxes, ids, key, name, automatic, editable, defaults, items, inputs, entries, issues, updateInputs, updateIssues })
      : undefined;

    const itemContext = {
      ids, key, editable, boxes, canvas, items, verticalGuide, horizontalGuide, updateIssues, updateInputs,
      onPickFile: (index) => {
        fileIndex = index;
        fileInput.value = '';
        fileInput.click();
      }
    };
    for (const id of ids) {
      if (!boxes[id]) continue;
      createCanvasItem(id, boxes[id], ids.indexOf(id), template.panels.find((panel) => panel.id === id), itemContext);
    }
    if (custom && !station.panels.length) {
      const initial = defaults({ ...station, panels: [{ id: emptySlot }] })[emptySlot];
      const box = layout.availableBox(boxes, emptySlot, [...ids, emptySlot], initial);
      if (box) createCanvasItem(emptySlot, box, 0, undefined, itemContext);
    }
    if (editable) canvas.append(verticalGuide, horizontalGuide);

    const extra = station.panels.length - template.panels.length;
    const uploadIndex = station.panels.findIndex(({ id }) => id === state.uploadedPanel);
    const status = photoState(station.panels[uploadIndex]);
    const previewButton = iconButton('preview', '전시실 미리보기', preview, { showLabel: true, className: 'btn btn-ghost btn-sm' });
    previewButton.dataset.layoutFocus = 'preview';
    const placardButton = !items.has(layout.PLACARD)
      ? iconButton('edit', '명판 편집', editPlacard, { showLabel: true, accessibleLabel: '명판 내용 편집', className: 'btn btn-ghost btn-sm' }) : null;
    if (placardButton) validationControl(placardButton, station.placard, 'title');
    root.replaceChildren(
      element('div', { className: 'row between' },
        element('div', { className: 'row layout-toolbar-view' }, viewportGroup, mode),
        element('div', { className: 'row layout-toolbar-actions' }, placardButton, previewButton)),
      element('p', { className: 'compact', textContent:
        '사진 자리에서 사진을 올리거나 끌어 놓고, 슬라이드 안에서 작품 제목과 명판을 편집하세요.' +
        (editable ? ' 작품이나 명판을 끌면 가까운 가장자리에 자동으로 맞춰집니다. 모서리 손잡이로 크기를 바꿀 때는 가장자리와 다른 항목의 너비·높이에 맞춰집니다.' : '') }),
      element('div', { className: 'layout-grid' + (custom ? ' with-controls' : '') }, canvas, controls),
      element('p', { className: 'compact', hidden: extra <= 0, textContent:
        `이 배치에는 앞의 ${template.panels.length}점이 표시됩니다. 아래 작품 목록에서 순서를 조정할 수 있습니다.` }),
      element('p', { className: 'message' + (status?.error ? ' is-error' : ''), role: 'status',
        textContent: status ? `작품 ${uploadIndex + 1} · ${status.text}` : '' }),
      fileInput
    );
    restoreLayoutFocus(root, focus, selection);
    if (custom) {
      updateInputs();
      updateIssues();
    }
    if (root.isConnected) updateValidation();
  }

  function bindPointer({ handle, item, canvas, boxes, ids, id, verticalGuide, horizontalGuide, updateIssues, updateInputs }) {
    handle.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0 || activeDrag) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const { xEdges, yEdges, widths, heights } = collectSnapTargets(boxes, ids, id);
      handle.setPointerCapture(event.pointerId);
      activeDrag = {
        id, pointer: event.pointerId, x: event.clientX, y: event.clientY,
        width, height, xEdges, yEdges, widths, heights, start: { ...boxes[id] },
        resize: event.target.classList.contains('resize-grip'), moved: false
      };
    });

    handle.addEventListener('pointermove', (event) => {
      const drag = activeDrag;
      if (drag?.pointer !== event.pointerId || drag.id !== id) return;
      const dx = (event.clientX - drag.x) / drag.width;
      const dy = (event.clientY - drag.y) / drag.height;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < .004) return;
      drag.moved = true;
      const box = boxes[id];
      const xTolerance = snapDistance / drag.width;
      const yTolerance = snapDistance / drag.height;
      if (drag.resize) {
        box.w = resizeAxis(verticalGuide, box.x, drag.start.w + dx, drag.xEdges, drag.widths, xTolerance);
        box.h = resizeAxis(horizontalGuide, box.y, drag.start.h + dy, drag.yEdges, drag.heights, yTolerance);
      } else {
        box.x = moveAxis(verticalGuide, drag.start.x + dx, box.w, drag.xEdges, xTolerance);
        box.y = moveAxis(horizontalGuide, drag.start.y + dy, box.h, drag.yEdges, yTolerance);
      }
      layout.position(item, box);
      if (state.selected === id) updateInputs();
      updateIssues();
    });

    function finish(event, cancelled) {
      const drag = activeDrag;
      if (drag?.pointer !== event.pointerId || drag.id !== id) return;
      activeDrag = null;
      if (cancelled) boxes[id] = drag.start;
      else if (drag.moved) changed();
      state.selected = id;
      render();
    }

    handle.addEventListener('pointerup', (event) => finish(event, false));
    handle.addEventListener('pointercancel', (event) => finish(event, true));
    handle.addEventListener('lostpointercapture', (event) => finish(event, true));
  }

  root.addEventListener(MEDIA_EVENT, (event) => {
    if (!station.panels.includes(event.detail)) return;
    state.uploadedPanel = event.detail.id;
    if (!activeDrag) render();
  });
  render();
  return root;
}
