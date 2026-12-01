(function (global) {
  'use strict';

  const storageKey = 'archive_theme_preference';
  const light = 'warm-gallery';
  const dark = 'dark-gallery';
  const root = document.documentElement;

  function current() {
    return root.dataset.theme === dark ? dark : light;
  }

  function apply(preset, { persist = true } = {}) {
    const next = preset === dark ? dark : light;
    root.dataset.theme = next;
    if (persist) {
      try {
        global.localStorage.setItem(storageKey, next);
      } catch {
        // Theme selection remains usable when storage is disabled.
      }
    }
    return next;
  }

  function updateButton(button, preset = current()) {
    const isDark = preset === dark;
    const label = isDark ? '라이트 모드로 전환' : '다크 모드로 전환';
    button.setAttribute('aria-pressed', String(isDark));
    button.setAttribute('aria-label', label);
    button.title = label;
    const text = button.querySelector('.theme-toggle-label');
    if (text) text.textContent = isDark ? 'Light' : 'Dark';
  }

  function onPreferenceChange(update) {
    global.addEventListener('storage', ({ key, newValue }) => {
      if (key === storageKey && (newValue === light || newValue === dark)) update(newValue);
    });
  }

  try {
    const saved = global.localStorage.getItem(storageKey);
    if (saved === light || saved === dark) apply(saved, { persist: false });
  } catch {
    // Use the theme declared in HTML.
  }

  global.ArchiveTheme = {
    current, apply, updateButton, onPreferenceChange,
    other: (preset = current()) => preset === dark ? light : dark
  };
})(window);
