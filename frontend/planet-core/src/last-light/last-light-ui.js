// LAST LIGHT — Original Leonxlnx-Taste Title & Boot UI powered by GSAP.
// Replaces upstream title-card/splash/dossier UI completely while preserving
// engine launch, world selection, fleet switcher, co-op jump, settings, and
// non-endorsement upstream attribution.

import gsap from 'gsap';
import { LAST_LIGHT_SYSTEM } from './planets-catalog.js';

const SELECTABLE_WORLD_IDS = [
  'planet-0',
  'planet-1',
  'planet-2',
  'planet-3',
  'planet-4',
  'planet-5',
  'planet-6',
];

function formatRadiusKm(meters) {
  const km = Math.round((meters || 0) / 1000);
  return `${km.toLocaleString('en-US')} km`;
}

export class LastLightUi {
  constructor({ onLaunch, onSwitchShip, onJumpCoop, onOpenSettings, getActiveShip, getLiveRadii }) {
    this.cb = { onLaunch, onSwitchShip, onJumpCoop, onOpenSettings, getActiveShip, getLiveRadii };
    this.liveRadii = {};
    this.selectedBodyId = 'planet-0';
    this.titleVisible = false;
    this.dismissed = false;
    this._bootTimer = null;
    this._progress = 0;

    this._mountBoot();
    this._mountTitle();
    this._bindKeys();
  }

  _mountBoot() {
    const boot = document.createElement('section');
    boot.id = 'll-boot';
    boot.setAttribute('aria-label', 'Loading LAST LIGHT');

    const block = document.createElement('div');
    block.className = 'll-boot-block';

    const word = document.createElement('div');
    word.className = 'll-boot-word';
    word.textContent = 'LAST LIGHT';

    const track = document.createElement('div');
    track.className = 'll-boot-track';
    const fill = document.createElement('div');
    fill.className = 'll-boot-fill';
    track.appendChild(fill);

    const meta = document.createElement('div');
    meta.className = 'll-boot-meta';
    const status = document.createElement('span');
    status.id = 'll-boot-status';
    status.textContent = '初始化 WebGPU 连续宇宙';
    const pct = document.createElement('span');
    pct.id = 'll-boot-pct';
    pct.textContent = '0%';
    meta.append(status, pct);

    block.append(word, track, meta);
    boot.appendChild(block);
    document.body.appendChild(boot);

    this.bootEl = boot;
    this.bootFillEl = fill;
    this.bootStatusEl = status;
    this.bootPctEl = pct;

    // Mirror upstream boot percentage smoothly without polling DOM heavily.
    this._bootTimer = setInterval(() => {
      const legacyPct = document.getElementById('loading-percent')?.textContent || '';
      const parsed = parseInt(legacyPct, 10);
      if (Number.isFinite(parsed) && parsed / 100 > this._progress) {
        this.setBootProgress(parsed / 100);
      }
    }, 180);
  }

  setBootProgress(fraction, label) {
    const clamped = Math.max(this._progress, Math.min(1, Number(fraction) || 0));
    this._progress = clamped;
    if (this.bootPctEl) this.bootPctEl.textContent = `${Math.round(clamped * 100)}%`;
    if (label && this.bootStatusEl) this.bootStatusEl.textContent = label;
    if (this.bootFillEl) {
      gsap.to(this.bootFillEl, {
        scaleX: clamped,
        duration: 0.24,
        ease: 'power2.out',
        overwrite: 'auto',
      });
    }
  }

  _mountTitle() {
    const root = document.createElement('section');
    root.id = 'll-title';
    root.className = 'is-hidden';
    root.setAttribute('aria-label', 'LAST LIGHT 主界面');

    const rail = document.createElement('div');
    rail.className = 'll-rail';

    const header = document.createElement('header');
    header.className = 'll-header';
    const h1 = document.createElement('h1');
    h1.className = 'll-wordmark';
    h1.textContent = 'LAST LIGHT';

    const sub = document.createElement('div');
    sub.className = 'll-subline';
    const zh = document.createElement('strong');
    zh.textContent = '余 晖';
    const sys = document.createElement('span');
    sys.textContent = `${LAST_LIGHT_SYSTEM.systemName} · WEBGPU`;
    sub.append(zh, sys);
    header.append(h1, sub);

    const ruleTop = document.createElement('div');
    ruleTop.className = 'll-rule';

    // Hairline Swiss planet selector (full-scale LAST LIGHT worlds)
    const worldsBox = document.createElement('div');
    worldsBox.className = 'll-worlds';
    worldsBox.setAttribute('role', 'listbox');
    worldsBox.setAttribute('aria-label', '选择余晖星系目的地');

    const indicator = document.createElement('div');
    indicator.className = 'll-world-indicator';
    worldsBox.appendChild(indicator);
    this.worldIndicatorEl = indicator;
    this.worldButtons = new Map();

    for (const bodyId of SELECTABLE_WORLD_IDS) {
      const spec = LAST_LIGHT_SYSTEM.bodies[bodyId];
      if (!spec) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'll-world-row';
      btn.dataset.bodyId = bodyId;
      btn.setAttribute('role', 'option');

      const nameCol = document.createElement('span');
      nameCol.className = 'll-world-name';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = spec.properName;
      const latinSpan = document.createElement('span');
      latinSpan.className = 'll-world-latin';
      latinSpan.textContent = spec.latinName;
      nameCol.append(titleSpan, latinSpan);

      const metaCol = document.createElement('span');
      metaCol.className = 'll-world-spec';
      const ringTag = spec.ringSystem?.present ? 'RING · ' : '';
      metaCol.textContent = `${ringTag}${formatRadiusKm(spec.radiusMeters)}`;

      btn.append(nameCol, metaCol);
      btn.addEventListener('click', () => this.selectWorld(bodyId));
      worldsBox.appendChild(btn);
      this.worldButtons.set(bodyId, btn);
    }

    const summary = document.createElement('div');
    summary.className = 'll-world-summary';
    const summaryText = document.createElement('span');
    summaryText.id = 'll-world-summary-text';
    const summaryType = document.createElement('span');
    summaryType.id = 'll-world-summary-type';
    summary.append(summaryText, summaryType);
    this.summaryTextEl = summaryText;
    this.summaryTypeEl = summaryType;

    // Actions
    const actions = document.createElement('div');
    actions.className = 'll-actions';

    const launchBtn = document.createElement('button');
    launchBtn.type = 'button';
    launchBtn.id = 'll-launch-btn';
    launchBtn.className = 'll-launch-btn';
    const launchLabel = document.createElement('span');
    launchLabel.textContent = '启航进入轨道';
    const launchKbd = document.createElement('kbd');
    launchKbd.textContent = 'ENTER';
    launchBtn.append(launchLabel, launchKbd);
    launchBtn.addEventListener('click', () => this._triggerLaunch());
    this.launchBtn = launchBtn;

    const secondaryRow = document.createElement('div');
    secondaryRow.className = 'll-secondary-row';

    const shipBtn = document.createElement('button');
    shipBtn.type = 'button';
    shipBtn.id = 'll-ship-btn';
    shipBtn.className = 'll-sub-btn';
    const shipLabel = document.createElement('span');
    shipLabel.textContent = '舰船';
    const shipValue = document.createElement('small');
    shipValue.id = 'll-ship-name';
    shipValue.textContent = this.cb.getActiveShip?.()?.callsign || 'PEREGRINE-07';
    shipBtn.append(shipLabel, shipValue);
    shipBtn.addEventListener('click', () => this.cb.onSwitchShip?.());
    this.shipValueEl = shipValue;

    const coopBtn = document.createElement('button');
    coopBtn.type = 'button';
    coopBtn.id = 'll-coop-btn';
    coopBtn.className = 'll-sub-btn';
    const coopLabel = document.createElement('span');
    coopLabel.textContent = '回声盆地联机';
    const coopTag = document.createElement('small');
    coopTag.textContent = 'CO-OP';
    coopBtn.append(coopLabel, coopTag);
    coopBtn.addEventListener('click', () => this.cb.onJumpCoop?.());

    secondaryRow.append(shipBtn, coopBtn);

    const utilityRow = document.createElement('div');
    utilityRow.className = 'll-utility-row';

    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.id = 'll-settings-btn';
    settingsBtn.className = 'll-text-btn';
    settingsBtn.textContent = '图形与音频设置';
    settingsBtn.addEventListener('click', () => this.cb.onOpenSettings?.());

    const controlsNote = document.createElement('span');
    controlsNote.style.fontSize = '11px';
    controlsNote.style.color = 'var(--ll-faint)';
    controlsNote.textContent = 'W/S 推进 · G 高速 · L 着陆 · M 星图 · N 电台';

    utilityRow.append(settingsBtn, controlsNote);
    actions.append(launchBtn, secondaryRow, utilityRow);

    rail.append(header, ruleTop, worldsBox, summary, actions);

    // Bottom editorial footer (including required non-endorsement upstream credit)
    const footer = document.createElement('footer');
    footer.className = 'll-footer';
    const coords = document.createElement('span');
    coords.id = 'll-footer-telemetry';
    coords.textContent = 'KEPLER-07 // 2,500 KM // RINGED';
    this.footerTelemetryEl = coords;

    const credit = document.createElement('a');
    credit.id = 'll-upstream-credit';
    credit.href = 'https://github.com/Eray114514/Deep-Space';
    credit.target = '_blank';
    credit.rel = 'noopener noreferrer';
    credit.textContent = 'Engine base: Deep Space / Eray114514';

    footer.append(coords, credit);

    root.append(rail, footer);
    document.body.appendChild(root);

    this.titleEl = root;
    this.railEl = rail;
    this.ruleTopEl = ruleTop;
    this.footerEl = footer;

    this.selectWorld(this.selectedBodyId, { animate: false });
  }

  _bindKeys() {
    window.addEventListener('keydown', (e) => {
      if (!this.titleVisible || this.dismissed) return;
      const gfxPanel = document.getElementById('graphics-settings-panel');
      if (gfxPanel && !gfxPanel.classList.contains('hidden')) return;
      if (e.code === 'ArrowDown' || e.code === 'ArrowUp') {
        e.preventDefault();
        const idx = SELECTABLE_WORLD_IDS.indexOf(this.selectedBodyId);
        const delta = e.code === 'ArrowDown' ? 1 : -1;
        const next = SELECTABLE_WORLD_IDS[(idx + delta + SELECTABLE_WORLD_IDS.length) % SELECTABLE_WORLD_IDS.length];
        this.selectWorld(next);
      } else if (e.code === 'Enter') {
        e.preventDefault();
        this._triggerLaunch();
      }
    });
  }

  _radiusFor(bodyId) {
    const live = this.liveRadii?.[bodyId];
    if (Number.isFinite(live) && live > 0) return live;
    return LAST_LIGHT_SYSTEM.bodies[bodyId]?.radiusMeters || 0;
  }

  syncLiveRadii() {
    const live = this.cb.getLiveRadii?.();
    if (!live || typeof live !== 'object') return;
    this.liveRadii = live;
    for (const [bodyId, btn] of this.worldButtons.entries()) {
      const spec = LAST_LIGHT_SYSTEM.bodies[bodyId];
      const metaCol = btn.querySelector('.ll-world-spec');
      if (!spec || !metaCol) continue;
      const ringTag = spec.ringSystem?.present ? 'RING · ' : '';
      metaCol.textContent = `${ringTag}${formatRadiusKm(this._radiusFor(bodyId))}`;
    }
    this.selectWorld(this.selectedBodyId, { animate: false });
  }

  selectWorld(bodyId, { animate = true } = {}) {
    const spec = LAST_LIGHT_SYSTEM.bodies[bodyId];
    if (!spec) return;
    this.selectedBodyId = bodyId;
    let activeBtn = null;
    for (const [id, btn] of this.worldButtons.entries()) {
      const active = id === bodyId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
      if (active) activeBtn = btn;
    }
    if (this.summaryTextEl) this.summaryTextEl.textContent = spec.subtitle;
    if (this.summaryTypeEl) this.summaryTypeEl.textContent = spec.type.toUpperCase();
    if (this.footerTelemetryEl) {
      const ringLabel = spec.ringSystem?.present ? ' // RINGED' : '';
      this.footerTelemetryEl.textContent = `${spec.latinName.toUpperCase()} // ${formatRadiusKm(this._radiusFor(bodyId)).toUpperCase()}${ringLabel}`;
    }
    if (activeBtn && this.worldIndicatorEl) {
      const y = activeBtn.offsetTop;
      const h = activeBtn.offsetHeight || 36;
      if (animate) {
        gsap.to(this.worldIndicatorEl, { y, height: h, duration: 0.28, ease: 'expo.out', overwrite: 'auto' });
      } else {
        gsap.set(this.worldIndicatorEl, { y, height: h });
      }
    }
  }

  hideBootImmediate() {
    clearInterval(this._bootTimer);
    this.setBootProgress(1, '就绪');
    this.titleVisible = false;
    this.dismissed = true;
    this.titleEl.classList.add('is-hidden');
    gsap.to(this.bootEl, {
      autoAlpha: 0,
      duration: 0.25,
      ease: 'power2.out',
      onComplete: () => this.bootEl.classList.add('is-gone'),
    });
  }

  revealAfterBoot() {
    if (this._revealed) return;
    this._revealed = true;
    clearInterval(this._bootTimer);
    this.setBootProgress(1, '就绪');
    this.syncLiveRadii();
    if (this.shipValueEl) {
      this.shipValueEl.textContent = this.cb.getActiveShip?.()?.callsign || 'PEREGRINE-07';
    }
    this.titleVisible = true;
    this.dismissed = false;
    this.titleEl.classList.remove('is-hidden');
    document.body.classList.add('hero-active');

    const mm = gsap.matchMedia();
    mm.add('(prefers-reduced-motion: reduce)', () => {
      gsap.set(this.bootEl, { autoAlpha: 0 });
      this.bootEl.classList.add('is-gone');
      gsap.set(this.titleEl, { autoAlpha: 1 });
      this.selectWorld(this.selectedBodyId, { animate: false });
    });

    mm.add('(prefers-reduced-motion: no-preference)', () => {
      const rows = [...this.worldButtons.values()];
      const tl = gsap.timeline({ defaults: { ease: 'expo.out' } });
      tl.to(this.bootEl, {
        autoAlpha: 0,
        duration: 0.45,
        ease: 'power2.out',
        onComplete: () => this.bootEl.classList.add('is-gone'),
      })
        .fromTo(this.titleEl, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.35 }, '<0.12')
        .fromTo(this.ruleTopEl, { scaleX: 0 }, { scaleX: 1, duration: 0.55 }, '<0.06')
        .fromTo(this.railEl.querySelector('.ll-wordmark'), { y: 18, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.55 }, '<0.04')
        .fromTo(rows, { y: 10, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.42, stagger: 0.04 }, '<0.12')
        .fromTo(this.railEl.querySelector('.ll-actions'), { y: 12, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.45 }, '<0.16')
        .fromTo(this.footerEl, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.4 }, '<0.1')
        .add(() => this.selectWorld(this.selectedBodyId, { animate: false }));
    });
  }

  showTitleAgain() {
    this.titleVisible = true;
    this.dismissed = false;
    this.titleEl.classList.remove('is-hidden');
    document.body.classList.add('hero-active');
    gsap.fromTo(this.titleEl, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.32, ease: 'power2.out' });
    gsap.fromTo(this.railEl, { x: -18, autoAlpha: 0 }, { x: 0, autoAlpha: 1, duration: 0.42, ease: 'expo.out' });
    this.selectWorld(this.selectedBodyId, { animate: false });
  }

  _triggerLaunch() {
    if (this.dismissed) return;
    this.dismissed = true;
    this.titleVisible = false;
    const rawSpec = LAST_LIGHT_SYSTEM.bodies[this.selectedBodyId] || LAST_LIGHT_SYSTEM.bodies['planet-0'];
    const targetSpec = { bodyId: this.selectedBodyId, ...rawSpec };

    gsap.to(this.railEl, { x: -24, autoAlpha: 0, duration: 0.34, ease: 'power3.in' });
    gsap.to(this.titleEl, {
      autoAlpha: 0,
      duration: 0.38,
      ease: 'power2.inOut',
      onComplete: () => {
        this.titleEl.classList.add('is-hidden');
        gsap.set(this.railEl, { clearProps: 'transform,opacity,visibility' });
      },
    });
    this.cb.onLaunch?.(targetSpec);
  }
}
