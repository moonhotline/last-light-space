// LAST LIGHT — Original 3-Perspective Homepage & Frame-0 Boot Veil (GSAP)
// Uses LAST LIGHT's own bottom-left editorial lockup + bottom-right 3-perspective
// camera director (matching space-escape's title-shots design), directly driving the
// live WebGPU camera across 7 full-scale LAST LIGHT planets in 余晖星系.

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

export const TITLE_PERSPECTIVES = [
  { id: 'ring-horizon', code: '01', label: '01 星环地平线', status: '星环地平线 · 轨道远眺' },
  { id: 'terminator-arc', code: '02', label: '02 晨昏极光带', status: '晨昏极光带 · 大气散射' },
  { id: 'low-orbit', code: '03', label: '03 近地低轨俯瞰', status: '近地低轨 · 陆海云层' },
];

function formatRadiusKm(meters) {
  const km = Math.round((meters || 0) / 1000);
  return `${km.toLocaleString('en-US')} km`;
}

export class LastLightUi {
  constructor({ onLaunch, onSelectView, onSwitchShip, onJumpCoop, onOpenSettings, getActiveShip, getLiveRadii }) {
    this.cb = { onLaunch, onSelectView, onSwitchShip, onJumpCoop, onOpenSettings, getActiveShip, getLiveRadii };
    this.liveRadii = {};
    this.selectedBodyId = 'planet-0';
    this.selectedShotId = TITLE_PERSPECTIVES[0].id;
    this.titleVisible = false;
    this.dismissed = false;
    this._revealed = false;
    this._bootTimer = null;
    this._progress = 0;

    this._mountBoot();
    this._mountTitle();
    this._bindKeys();
  }

  _mountBoot() {
    let boot = document.getElementById('ll-boot');
    if (!boot) {
      boot = document.createElement('section');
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
      fill.id = 'll-boot-fill';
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
    }

    this.bootEl = boot;
    this.bootFillEl = document.getElementById('ll-boot-fill');
    this.bootStatusEl = document.getElementById('ll-boot-status');
    this.bootPctEl = document.getElementById('ll-boot-pct');

    // Sync progress from inline boot monitor and hide boot veil if a fatal notice opens.
    this._bootTimer = setInterval(() => {
      const notice = document.getElementById('graphics-notice');
      const err = document.getElementById('err');
      if ((notice && !notice.classList.contains('hidden')) || (err && !err.classList.contains('hidden'))) {
        clearInterval(this._bootTimer);
        this.bootEl.classList.add('is-gone');
        return;
      }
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

    // Bottom-left LAST LIGHT lockup
    const rail = document.createElement('div');
    rail.className = 'll-rail';

    const header = document.createElement('header');
    header.className = 'll-header';

    const metaRow = document.createElement('div');
    metaRow.className = 'll-meta-row';
    const metaIndex = document.createElement('span');
    metaIndex.className = 'll-meta-index';
    metaIndex.id = 'll-meta-index';
    metaIndex.textContent = 'KEPLER / 07';
    const metaRule = document.createElement('span');
    metaRule.className = 'll-meta-rule';
    const metaSub = document.createElement('span');
    metaSub.className = 'll-meta-sub';
    metaSub.textContent = '余 晖';
    metaRow.append(metaIndex, metaRule, metaSub);
    this.metaIndexEl = metaIndex;
    this.metaRuleEl = metaRule;

    const h1 = document.createElement('h1');
    h1.className = 'll-wordmark';
    h1.textContent = 'LAST LIGHT';

    const mission = document.createElement('p');
    mission.className = 'll-mission';
    mission.id = 'll-mission-line';
    mission.textContent = '修复游隼号，穿越星环余晖。';
    this.missionEl = mission;

    header.append(metaRow, h1, mission);

    // 7 high-scale LAST LIGHT planets selector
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
      btn.addEventListener('click', () => this.selectWorld(bodyId, { animate: true, notifyCamera: true }));
      worldsBox.appendChild(btn);
      this.worldButtons.set(bodyId, btn);
    }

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
    controlsNote.className = 'll-controls-note';
    controlsNote.textContent = '1/2/3 视角 · W/S 推进 · L 着陆 · M 星图 · N 电台';

    utilityRow.append(settingsBtn, controlsNote);
    actions.append(launchBtn, secondaryRow, utilityRow);

    rail.append(header, worldsBox, actions);

    // Bottom-right 3-perspective camera switcher (matches space-escape .title-shots)
    const rightDock = document.createElement('div');
    rightDock.className = 'll-right-dock';

    const shotsNav = document.createElement('nav');
    shotsNav.className = 'll-shots title-shots';
    shotsNav.setAttribute('aria-label', '星际机位');
    this.shotButtons = new Map();

    for (const shot of TITLE_PERSPECTIVES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'll-shot-btn shot-btn';
      btn.dataset.shot = shot.id;
      btn.textContent = shot.label;
      btn.setAttribute('aria-pressed', String(shot.id === this.selectedShotId));
      if (shot.id === this.selectedShotId) btn.classList.add('is-active', 'active');
      btn.addEventListener('click', () => this.selectPerspective(shot.id));
      shotsNav.appendChild(btn);
      this.shotButtons.set(shot.id, btn);
    }

    const telemetryBar = document.createElement('div');
    telemetryBar.className = 'll-telemetry-bar';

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

    telemetryBar.append(coords, credit);
    rightDock.append(shotsNav, telemetryBar);

    root.append(rail, rightDock);
    document.body.appendChild(root);

    this.titleEl = root;
    this.railEl = rail;
    this.rightDockEl = rightDock;

    this.selectWorld(this.selectedBodyId, { animate: false, notifyCamera: false });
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
        this.selectWorld(next, { animate: true, notifyCamera: true });
      } else if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3') {
        const shot = TITLE_PERSPECTIVES[Number(e.code.slice(-1)) - 1];
        if (shot) {
          e.preventDefault();
          this.selectPerspective(shot.id);
        }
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
    this.selectWorld(this.selectedBodyId, { animate: false, notifyCamera: false });
  }

  _refreshTelemetry() {
    const spec = LAST_LIGHT_SYSTEM.bodies[this.selectedBodyId];
    const shot = TITLE_PERSPECTIVES.find((s) => s.id === this.selectedShotId) || TITLE_PERSPECTIVES[0];
    if (!spec) return;
    if (this.metaIndexEl) {
      this.metaIndexEl.textContent = this.selectedBodyId === 'planet-0'
        ? 'KEPLER / 07'
        : `${spec.latinName.toUpperCase()} / ${shot.code}`;
    }
    if (this.missionEl) {
      this.missionEl.textContent = this.selectedBodyId === 'planet-0' && this.selectedShotId === 'ring-horizon'
        ? '修复游隼号，穿越星环余晖。'
        : `${spec.properName} · ${spec.subtitle} · ${shot.status}`;
    }
    if (this.footerTelemetryEl) {
      const ringLabel = spec.ringSystem?.present ? ' // RINGED' : '';
      this.footerTelemetryEl.textContent = `${spec.latinName.toUpperCase()} // ${formatRadiusKm(this._radiusFor(this.selectedBodyId)).toUpperCase()}${ringLabel}`;
    }
  }

  selectWorld(bodyId, { animate = true, notifyCamera = true } = {}) {
    const spec = LAST_LIGHT_SYSTEM.bodies[bodyId];
    if (!spec) return;
    const changed = this.selectedBodyId !== bodyId;
    this.selectedBodyId = bodyId;
    let activeBtn = null;
    for (const [id, btn] of this.worldButtons.entries()) {
      const active = id === bodyId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
      if (active) activeBtn = btn;
    }
    this._refreshTelemetry();
    if (activeBtn && this.worldIndicatorEl) {
      const y = activeBtn.offsetTop;
      const h = activeBtn.offsetHeight || 33;
      if (animate) {
        gsap.to(this.worldIndicatorEl, { y, height: h, duration: 0.28, ease: 'expo.out', overwrite: 'auto' });
      } else {
        gsap.set(this.worldIndicatorEl, { y, height: h });
      }
    }
    if (notifyCamera && this.titleVisible && !this.dismissed && changed) {
      this.cb.onSelectView?.(this.selectedBodyId, this.selectedShotId, { animate: true });
    }
  }

  selectPerspective(shotId, { notifyCamera = true } = {}) {
    const shot = TITLE_PERSPECTIVES.find((s) => s.id === shotId);
    if (!shot) return;
    this.selectedShotId = shot.id;
    for (const [id, btn] of this.shotButtons.entries()) {
      const active = id === shot.id;
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    this._refreshTelemetry();
    if (notifyCamera && this.titleVisible && !this.dismissed) {
      this.cb.onSelectView?.(this.selectedBodyId, this.selectedShotId, { animate: true });
    }
  }

  hideBootImmediate() {
    clearInterval(this._bootTimer);
    this.setBootProgress(1, '就绪');
    this.titleVisible = false;
    this.dismissed = true;
    document.body.classList.remove('hero-active');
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
      this.selectWorld(this.selectedBodyId, { animate: false, notifyCamera: false });
    });

    mm.add('(prefers-reduced-motion: no-preference)', () => {
      const rows = [...this.worldButtons.values()];
      const shots = [...this.shotButtons.values()];
      const tl = gsap.timeline({ defaults: { ease: 'expo.out' } });
      tl.to(this.bootEl, {
        autoAlpha: 0,
        duration: 0.42,
        ease: 'power2.out',
        onComplete: () => this.bootEl.classList.add('is-gone'),
      })
        .fromTo(this.titleEl, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.32 }, '<0.1')
        .fromTo(this.metaRuleEl, { scaleX: 0 }, { scaleX: 1, duration: 0.5 }, '<0.06')
        .fromTo(this.railEl.querySelector('.ll-wordmark'), { y: 16, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.5 }, '<0.04')
        .fromTo(rows, { y: 8, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.36, stagger: 0.035 }, '<0.1')
        .fromTo(this.railEl.querySelector('.ll-actions'), { y: 10, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.4 }, '<0.14')
        .fromTo(shots, { y: 10, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.38, stagger: 0.05 }, '<0.06')
        .add(() => this.selectWorld(this.selectedBodyId, { animate: false, notifyCamera: false }));
    });
  }

  showTitleAgain() {
    this.titleVisible = true;
    this.dismissed = false;
    this.titleEl.classList.remove('is-hidden');
    document.body.classList.add('hero-active');
    gsap.fromTo(this.titleEl, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.3, ease: 'power2.out' });
    gsap.fromTo(this.railEl, { y: 14, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.4, ease: 'expo.out' });
    this.selectWorld(this.selectedBodyId, { animate: false, notifyCamera: false });
  }

  _triggerLaunch() {
    if (this.dismissed) return;
    this.dismissed = true;
    this.titleVisible = false;
    const rawSpec = LAST_LIGHT_SYSTEM.bodies[this.selectedBodyId] || LAST_LIGHT_SYSTEM.bodies['planet-0'];
    const targetSpec = { bodyId: this.selectedBodyId, shotId: this.selectedShotId, ...rawSpec };

    gsap.to(this.railEl, { x: -20, autoAlpha: 0, duration: 0.32, ease: 'power3.in' });
    gsap.to(this.rightDockEl, { y: 14, autoAlpha: 0, duration: 0.28, ease: 'power2.in' });
    gsap.to(this.titleEl, {
      autoAlpha: 0,
      duration: 0.36,
      ease: 'power2.inOut',
      onComplete: () => {
        this.titleEl.classList.add('is-hidden');
        gsap.set([this.railEl, this.rightDockEl], { clearProps: 'transform,opacity,visibility' });
      },
    });
    this.cb.onLaunch?.(targetSpec);
  }
}
