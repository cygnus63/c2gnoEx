(function (global) {
  'use strict';

  const PLACARD = '@placard';
  // Landscape phones use the 16:9 desktop arrangement; only portrait phones use the 4:5 wall.
  const mobileQuery = '(max-width: 599px) and (orientation: portrait)';
  const GAP = .023;
  const PORTRAIT_RATIO = 2 / 3;
  const DESKTOP_WALL_RATIO = 16 / 9;
  const MOBILE_WALL_RATIO = 4 / 5;
  const rect = (x, y, w, h) => ({ x, y, w, h });
  const DESKTOP_PLACARD = rect(.81, .72, .16, .18);
  const MOBILE_PLACARD = rect(.23, .79, .54, .16);
  const WALL_RATIO = { mobile: MOBILE_WALL_RATIO, desktop: DESKTOP_WALL_RATIO };
  // Below this rendered size (px) the wall placard leaves its coordinates and sits beside the works.
  const COMPACT_PLACARD_MIN = { w: 96, h: 40 };
  // Large screens keep the curator's placement even when the placard is drawn small.
  const compactQuery = '(max-width: 1032px), (max-height: 600px)';

  function fitPrint(box, ratio) {
    const w = Math.min(box.w, box.h * ratio);
    const h = w / ratio;
    return rect(box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h);
  }

  function grid(columns, rows, region) {
    const w = (region.w - GAP * (columns - 1)) / columns;
    const h = (region.h - GAP * (rows - 1)) / rows;
    return Array.from({ length: columns * rows }, (_, index) =>
      rect(region.x + (index % columns) * (w + GAP), region.y + Math.floor(index / columns) * (h + GAP), w, h));
  }

  const presets = {
    'single-hero': { title: '단독 작품', count: 1, columns: 1, ratio: PORTRAIT_RATIO, height: .74 },
    'wide-hero': {
      title: '단독 작품 · 넓은 여백', count: 1, ratio: PORTRAIT_RATIO,
      desktop: [rect(.08, .22, .70, .56)],
      mobile: [rect(.04, .19, .92, .50)]
    },
    diptych: { title: '이연작', count: 2, columns: 2, ratio: PORTRAIT_RATIO, height: .62 },
    triptych: { title: '삼연작', count: 3, columns: 3, ratio: PORTRAIT_RATIO, height: .55 },
    'feature-stack': {
      title: '대표작과 보조작', count: 3, ratio: PORTRAIT_RATIO,
      desktop: [rect(.08, .10, .45, .80), rect(.56, .10, .22, .385), rect(.56, .515, .22, .385)],
      mobile: [rect(.05, .05, .90, .42), ...grid(2, 1, rect(.05, .50, .90, .25))]
    },
    'grid-2x2': {
      title: '2×2 격자', count: 4,
      desktop: grid(2, 2, rect(.20, .10, .50, .80)),
      mobile: grid(2, 2, rect(.06, .05, .88, .70))
    },
    'grid-2x3': {
      title: '2×3 격자', count: 6,
      desktop: grid(3, 2, rect(.11, .10, .66, .80)),
      mobile: grid(2, 3, rect(.06, .04, .88, .72))
    },
    'grid-2x4': { title: '2×4 격자', count: 8, columns: 4, ratio: .75, height: .79 },
    'grid-3x3': { title: '3×3 격자', count: 9, columns: 3, ratio: .80, height: .85 }
  };

  function isPositioned(name) {
    return name === 'custom' || Boolean(presets[name]?.desktop);
  }

  function positionedPresetBoxes(station, mobile) {
    const preset = presets[station.layout];
    const slots = preset[mobile ? 'mobile' : 'desktop'];
    const wallRatio = mobile ? MOBILE_WALL_RATIO : DESKTOP_WALL_RATIO;
    const boxes = Object.fromEntries(station.panels.slice(0, slots.length).map(({ id }, index) => {
      const slot = slots[index];
      const { x, y, w, h } = preset.ratio ? fitPrint(slot, preset.ratio / wallRatio) : slot;
      return [id, rect(x + (!mobile && !station.placardVisible ? .07 : 0),
        y + (mobile && !station.placardVisible ? .09 : 0), w, h)];
    }));
    if (station.placardVisible) {
      boxes[PLACARD] = mobile ? { ...MOBILE_PLACARD } : { ...DESKTOP_PLACARD };
    }
    return boxes;
  }

  function arrange(station, columns, region) {
    const panels = station.panels;
    const rows = Math.ceil(panels.length / columns);
    const width = (region.w - GAP * (columns - 1)) / columns;
    const height = (region.h - GAP * (rows - 1)) / Math.max(1, rows);
    return Object.fromEntries(panels.map((panel, index) => {
      const row = Math.floor(index / columns);
      const count = Math.min(columns, panels.length - row * columns);
      const indent = (columns - count) * (width + GAP) / 2;
      return [panel.id, {
        x: region.x + indent + (index % columns) * (width + GAP),
        y: region.y + row * (height + GAP), w: width, h: height
      }];
    }));
  }

  function mobileBoxes(station) {
    if (presets[station.layout]?.mobile) return positionedPresetBoxes(station, true);
    const count = station.panels.length;
    const columns = count <= 1 ? 1 : count <= 6 ? 2 : 3;
    const width = columns === 1 ? .71 : .90;
    const height = station.placardVisible ? .72 : .86;
    const boxes = arrange(station, columns, { x: (1 - width) / 2, y: .05, w: width, h: height });
    if (station.placardVisible) {
      boxes[PLACARD] = { ...MOBILE_PLACARD };
    }
    return boxes;
  }

  function desktopBoxes(station) {
    const preset = presets[station.layout];
    if (preset?.desktop) return positionedPresetBoxes(station, false);
    const count = station.panels.length;
    const columns = Math.min(Math.max(1, count), preset?.columns || (count < 7 ? 3 : 4));
    const height = preset?.height || .74;
    const rows = Math.max(1, Math.ceil(count / columns));
    const ratio = preset?.ratio;
    const panelHeight = (height - GAP * (rows - 1)) / rows;
    const width = ratio
      ? Math.min(.72, columns * panelHeight * ratio / DESKTOP_WALL_RATIO + (columns - 1) * GAP)
      : columns === 1 ? .42 : .72;
    const center = station.placardVisible ? .43 : .5;
    const boxes = arrange(station, columns, { x: center - width / 2, y: (.96 - height) / 2, w: width, h: height });
    if (station.placardVisible) {
      boxes[PLACARD] = rect(center + width / 2 + .025, .72, .16, .18);
    }
    return boxes;
  }

  function templatePreview(station, mobile) {
    const preset = presets[station.layout];
    const panels = Array.from({ length: preset.count }, (_, index) => station.panels[index] || { id: '@slot-' + index });
    const template = { ...station, panels };
    if (!mobile || preset.mobile) {
      return { panels, boxes: (mobile ? mobileBoxes : desktopBoxes)(template) };
    }
    const rows = Math.ceil(preset.count / preset.columns);
    const availableHeight = station.placardVisible ? .67 : .84;
    const ratio = preset.ratio / MOBILE_WALL_RATIO;
    const xGap = GAP * (preset.columns - 1);
    const yGap = GAP * (rows - 1);
    const panelWidth = Math.min((.88 - xGap) / preset.columns, (availableHeight - yGap) / rows * ratio);
    const width = panelWidth * preset.columns + xGap;
    const height = panelWidth / ratio * rows + yGap;
    const boxes = arrange(template, preset.columns, rect((1 - width) / 2, .07 + (availableHeight - height) / 2, width, height));
    if (station.placardVisible) boxes[PLACARD] = { ...MOBILE_PLACARD };
    return { panels, boxes };
  }

  function availableBox(boxes, id, ids, initial) {
    const candidates = initial ? [initial] : [];
    for (let y = .03; y < .86; y += .14) {
      for (let x = .03; x < .86; x += .14) candidates.push(rect(x, y, .12, .12));
    }
    return candidates.find((candidate) => !issues({ ...boxes, [id]: candidate }, ids).has(id));
  }

  function issues(boxes, ids) {
    const invalid = new Map();
    const valid = [];
    for (const id of ids) {
      const box = boxes[id];
      if (!box) {
        invalid.set(id, '위치를 지정하세요.');
      } else if (
        !['x', 'y', 'w', 'h'].every((field) => Number.isFinite(box[field])) ||
        Math.min(box.x, box.y) < 0 ||
        Math.min(box.w, box.h) < .02 ||
        box.x + box.w > 1.000001 || box.y + box.h > 1.000001
      ) {
        invalid.set(id, '벽면 안으로 옮기고 크기를 조정하세요.');
      } else {
        for (const [otherId, other] of valid) {
          if (Math.min(box.x + box.w, other.x + other.w) - Math.max(box.x, other.x) > .000001 &&
              Math.min(box.y + box.h, other.y + other.h) - Math.max(box.y, other.y) > .000001) {
            invalid.set(id, '다른 항목과 겹칩니다.');
            invalid.set(otherId, '다른 항목과 겹칩니다.');
          }
        }
        valid.push([id, box]);
      }
    }
    return invalid;
  }

  function artBounds(boxes) {
    const art = Object.entries(boxes).filter(([id]) => id !== PLACARD).map(([, box]) => box);
    if (!art.length) return null;
    const x = Math.min(...art.map((box) => box.x));
    const y = Math.min(...art.map((box) => box.y));
    return rect(x, y, Math.max(...art.map((box) => box.x + box.w)) - x, Math.max(...art.map((box) => box.y + box.h)) - y);
  }

  function normalizeBoxes(boxes, bounds) {
    return Object.fromEntries(Object.entries(boxes).filter(([id]) => id !== PLACARD).map(([id, box]) =>
      [id, rect((box.x - bounds.x) / bounds.w, (box.y - bounds.y) / bounds.h, box.w / bounds.w, box.h / bounds.h)]));
  }

  function placardTooSmall(box, wallWidth, wallRatio) {
    return box.w * wallWidth < COMPACT_PLACARD_MIN.w || box.h * wallWidth / wallRatio < COMPACT_PLACARD_MIN.h;
  }

  function position(node, box) {
    for (const field of ['x', 'y', 'w', 'h']) {
      node.style.setProperty('--box-' + field, `${box[field] * 100}%`);
    }
  }

  global.GalleryLayout = {
    PLACARD, presets, mobileQuery, compactQuery, WALL_RATIO, isPositioned, mobileBoxes, desktopBoxes,
    templatePreview, availableBox, issues, artBounds, normalizeBoxes, placardTooSmall, position
  };
})(window);
