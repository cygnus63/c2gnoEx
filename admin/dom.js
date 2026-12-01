export function element(tag, properties = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, properties);
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

export function button(text, action, options = {}) {
  const node = element('button', { type: 'button', textContent: text, ...options });
  node.addEventListener('click', action);
  return node;
}

// Path data for setButtonIcon/iconButton names (unknown names fall back to `edit`).
export const iconPaths = {
  add: 'M12 5v14M5 12h14',
  delete: 'M3 6h18M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2',
  up: 'M12 19V5m-6 6 6-6 6 6',
  down: 'M12 5v14m-6-6 6 6 6-6',
  done: 'M20 6L9 17l-5-5',
  preview: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  edit: 'M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z',
  reset: 'M1 4v6h6M3.51 15a9 9 0 1 0 2.13-9.36L1 10',
  place: 'M8 3H3v5m13-5h5v5m0 8v5h-5M3 16v5h5m4-13v8m-4-4h8',
  photo: 'M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2ZM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM21 15l-5-5L5 21',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  pending: 'M5 12h1m5.5 0h1m5.5 0h1',
  desktop: 'M3 4h18v12H3ZM8 20h8m-4-4v4',
  mobile: 'M7 2h10v20H7Zm4 17h2',
  back: 'M19 12H5M12 19l-7-7 7-7',
  external: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3'
};

export function setButtonIcon(control, name, labelText, showLabel = false, accessibleLabel = labelText) {
  const namespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(namespace, 'svg');
  for (const [attribute, value] of Object.entries({
    class: 'button-icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
  })) icon.setAttribute(attribute, value);
  const path = document.createElementNS(namespace, 'path');
  path.setAttribute('d', iconPaths[name] || iconPaths.edit);
  icon.append(path);
  control.classList.toggle('btn', true);
  control.classList.toggle('button-with-icon', showLabel);
  control.classList.toggle('btn-with-icon', showLabel);
  control.classList.toggle('icon-button', !showLabel);
  control.classList.toggle('btn-icon', !showLabel);
  control.title = accessibleLabel;
  if (!showLabel || accessibleLabel !== labelText) control.setAttribute('aria-label', accessibleLabel);
  else control.removeAttribute('aria-label');
  control.replaceChildren(icon, showLabel ? element('span', { textContent: labelText }) : '');
  return control;
}

export function iconButton(name, labelText, action, { showLabel = false, accessibleLabel = labelText, ...options } = {}) {
  return setButtonIcon(button('', action, options), name, labelText, showLabel, accessibleLabel);
}

export function label(text, control, className = '') {
  control.setAttribute('aria-label', text);
  return element('label', { className }, text, control);
}

export function visualChoices(title, name, choices, selected, onChange) {
  const cards = choices.map(({ value, text, caption, preview }) => {
    const input = element('input', { type: 'radio', name, value, checked: value === selected });
    input.addEventListener('change', () => {
      if (input.checked) onChange(value);
    });
    return element('label', { className: 'visual-choice' }, input, preview,
      element('span', { className: 'visual-choice-title', textContent: text }),
      caption ? element('span', { className: 'visual-choice-caption', textContent: caption }) : null);
  });
  return element('fieldset', { className: 'visual-choices' },
    element('legend', { textContent: title }),
    element('div', { className: 'visual-choice-grid' }, ...cards));
}

export function section(title, ...children) {
  return element('section', { className: 'section' }, element('h2', { textContent: title }), ...children);
}

// Standalone decorative SVG icon (fixed width/height, no button classes).
export function makeIconSvg(d, size = 14) {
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

// Accepts a dropped file on `target`, highlighting it with `drag-over` unless disabled.
export function bindFileDrop(target, isDisabled, onFile) {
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

// Runs `action` on Enter/Space (button-like keyboard activation) unless disabled.
export function bindActivationKeys(target, isDisabled, action) {
  target.addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' || event.key === ' ') && !isDisabled()) {
      event.preventDefault();
      action();
    }
  });
}
