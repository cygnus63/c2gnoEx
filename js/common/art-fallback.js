(function (global) {
  'use strict';

  /**
   * Generates a deterministic procedural fine-art Canvas data URL when an
   * image fails to load (offline mode, blocked external host, etc.), ensuring
   * canvas prints never render broken image icons.
   */
  const PALETTES = {
    'sunlit-shore': {
      bgTop: '#7ab9dc',
      bgMid: '#b9def0',
      bgBot: '#d38c4c',
      accent: '#f5ead6',
      ink: '#2d4b5a'
    },
    'between-silence': {
      bgTop: '#16181c',
      bgMid: '#373a42',
      bgBot: '#0e0f12',
      accent: '#eceef2',
      ink: '#090a0c'
    },
    'concrete-light': {
      bgTop: '#dad7cf',
      bgMid: '#b5b1a8',
      bgBot: '#7d7a72',
      accent: '#f4f2ec',
      ink: '#242320'
    },
    'nocturne': {
      bgTop: '#0d1320',
      bgMid: '#1d2739',
      bgBot: '#090b10',
      accent: '#e2b974',
      ink: '#05070a'
    }
  };

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function makePrng(seed) {
    let s = seed || 123456789;
    return function () {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function renderArtDataUrl(seedKey, paletteHint, styleHint) {
    const pal = PALETTES[paletteHint] || PALETTES['sunlit-shore'];
    const rng = makePrng(hashString(String(seedKey || 'art') + paletteHint + styleHint));
    const width = 900;
    const height = 1125;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    const grad = ctx.createLinearGradient(0, 0, width * (0.2 + rng() * 0.6), height);
    grad.addColorStop(0, pal.bgTop);
    grad.addColorStop(0.55, pal.bgMid);
    grad.addColorStop(1, pal.bgBot);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    if (styleHint === 'water' || paletteHint === 'between-silence') {
      // High-contrast monochrome ripple ribbons
      for (let i = 0; i < 42; i += 1) {
        const y = (i / 42) * height + (rng() - 0.5) * 30;
        ctx.beginPath();
        ctx.moveTo(0, y);
        const amp = 14 + rng() * 44;
        const freq = 0.004 + rng() * 0.009;
        const phase = rng() * Math.PI * 2;
        for (let x = 0; x <= width; x += 24) {
          const dy = Math.sin(x * freq + phase) * amp + Math.cos(x * freq * 2.1) * (amp * 0.35);
          ctx.lineTo(x, y + dy);
        }
        ctx.strokeStyle = i % 3 === 0 ? 'rgba(255,255,255,0.48)' : 'rgba(255,255,255,0.16)';
        ctx.lineWidth = 1.5 + rng() * 6;
        ctx.stroke();
      }
      // Specular water glints
      for (let j = 0; j < 70; j += 1) {
        const gx = rng() * width;
        const gy = rng() * height;
        const r = 2 + rng() * 14;
        const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, r);
        g.addColorStop(0, 'rgba(255,255,255,0.85)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(gx, gy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (styleHint === 'architecture' || paletteHint === 'concrete-light') {
      // Minimalist geometric concrete shadow planes
      ctx.fillStyle = 'rgba(24, 24, 22, 0.28)';
      ctx.beginPath();
      const splitX = width * (0.32 + rng() * 0.38);
      ctx.moveTo(splitX, 0);
      ctx.lineTo(width, 0);
      ctx.lineTo(width, height);
      ctx.lineTo(splitX - width * (0.12 + rng() * 0.2), height);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 252, 244, 0.32)';
      ctx.beginPath();
      const beamY = height * (0.2 + rng() * 0.3);
      ctx.moveTo(0, beamY);
      ctx.lineTo(width, beamY + height * 0.18);
      ctx.lineTo(width, beamY + height * 0.36);
      ctx.lineTo(0, beamY + height * 0.16);
      ctx.closePath();
      ctx.fill();
    } else if (styleHint === 'nocturne' || paletteHint === 'nocturne') {
      // Atmospheric night light bloom & wet reflection streak
      const lx = width * (0.28 + rng() * 0.44);
      const ly = height * (0.24 + rng() * 0.24);
      const halo = ctx.createRadialGradient(lx, ly, 8, lx, ly, width * 0.48);
      halo.addColorStop(0, 'rgba(244, 206, 140, 0.85)');
      halo.addColorStop(0.28, 'rgba(218, 165, 98, 0.24)');
      halo.addColorStop(1, 'rgba(10, 14, 22, 0)');
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, width, height);

      for (let r = 0; r < 18; r += 1) {
        const ry = height * 0.56 + r * 24;
        const rw = 30 + rng() * 140;
        ctx.fillStyle = `rgba(240, 194, 120, ${0.06 + rng() * 0.14})`;
        ctx.fillRect(lx - rw * 0.5 + (rng() - 0.5) * 16, ry, rw, 4 + rng() * 5);
      }
    } else {
      // Sunlit aerial shore / coastal foam bands
      for (let b = 0; b < 5; b += 1) {
        const baseY = height * (0.18 + b * 0.16);
        ctx.beginPath();
        ctx.moveTo(0, baseY);
        for (let x = 0; x <= width; x += 30) {
          const wave = Math.sin(x * 0.008 + b * 1.4 + rng()) * 32;
          ctx.lineTo(x, baseY + wave);
        }
        ctx.lineTo(width, height);
        ctx.lineTo(0, height);
        ctx.closePath();
        ctx.fillStyle = b === 4 ? pal.bgBot : 'rgba(255, 255, 255, 0.22)';
        ctx.fill();
      }
      // Minimalist sun-lounger / shadow dots
      for (let d = 0; d < 18; d += 1) {
        const dx = width * (0.15 + rng() * 0.7);
        const dy = height * (0.55 + rng() * 0.36);
        ctx.fillStyle = d % 4 === 0 ? '#c83b2b' : (d % 3 === 0 ? '#f2c144' : pal.ink);
        ctx.beginPath();
        ctx.ellipse(dx, dy, 6 + rng() * 10, 3 + rng() * 5, rng() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Subtle photographic film grain
    const step = 6;
    for (let y = 0; y < height; y += step * 2) {
      for (let x = 0; x < width; x += step * 2) {
        if (rng() > 0.72) {
          ctx.fillStyle = rng() > 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.04)';
          ctx.fillRect(x, y, 2, 2);
        }
      }
    }

    return canvas.toDataURL('image/jpeg', 0.86);
  }

  function attach(imgEl, paletteHint, styleHint, seedKey) {
    if (!imgEl) return;
    let applied = false;
    imgEl.addEventListener('error', function () {
      if (applied) return;
      applied = true;
      const fallbackUrl = renderArtDataUrl(seedKey || imgEl.alt || 'artwork', paletteHint, styleHint);
      if (fallbackUrl) {
        imgEl.src = fallbackUrl;
        imgEl.dataset.fallbackApplied = 'true';
      }
    });
  }

  global.ArtFallback = {
    attach: attach,
    renderArtDataUrl: renderArtDataUrl
  };
})(window);
