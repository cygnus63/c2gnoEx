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

const iconPaths = {
  add: 'M12 5v14M5 12h14',
  delete: 'M3 6h18M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2',
  up: 'M12 19V5m-6 6 6-6 6 6',
  down: 'M12 5v14m-6-6 6 6 6-6',
  close: 'M1 1L17 17M17 1L1 17',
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
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  back: 'M19 12H5M12 19l-7-7 7-7',
  external: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3',
  chevron: 'M6 9l6 6 6-6',
  refresh: 'M1 4v6h6M23 20v-6h-6M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4-4.64 4.36A9 9 0 0 1 3.51 15',
  grip: 'M8 6h8M8 12h8M8 18h8',
  eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  check: 'M20 6L9 17l-5-5',
  warning: 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0ZM12 9v4M12 17h.01'
};

export function setButtonIcon(control, name, labelText, showLabel = false, accessibleLabel = labelText) {
  const namespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(namespace, 'svg');
  const viewBox = name === 'close' ? '0 0 18 18' : '0 0 24 24';
  for (const [attribute, value] of Object.entries({
    class: 'button-icon', viewBox, fill: 'none', stroke: 'currentColor',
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
