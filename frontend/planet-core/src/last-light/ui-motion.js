// Critically damped camera smoothing helper (inspired by yomotsu/camera-controls)
// and lightweight eased warp-transition veil (GSAP/Anime.js style cubic easing).

export function dampScalar(current, target, lambda, dt) {
  return current + (target - current) * (1 - Math.exp(-lambda * Math.max(0, dt)));
}

export function easeOutCubic(t) {
  const x = Math.max(0, Math.min(1, t));
  return 1 - (1 - x) ** 3;
}

export function animateWarpTransition(label, onComplete) {
  if (typeof document === 'undefined') {
    onComplete?.();
    return;
  }
  let veil = document.getElementById('ll-warp-veil');
  if (!veil) {
    veil = document.createElement('div');
    veil.id = 'll-warp-veil';
    Object.assign(veil.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '9999',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'rgba(6, 10, 18, 0.92)',
      color: '#eef2f4',
      font: '600 13px/1.4 var(--font-hud, sans-serif)',
      letterSpacing: '0.24em',
      textTransform: 'uppercase',
      opacity: '0',
      pointerEvents: 'all',
      transition: 'opacity 260ms cubic-bezier(0.22, 1, 0.36, 1)',
    });
    document.body.appendChild(veil);
  }
  veil.textContent = label || 'INITIATING SECTOR JUMP';
  requestAnimationFrame(() => {
    veil.style.opacity = '1';
  });
  setTimeout(() => onComplete?.(), 280);
}
