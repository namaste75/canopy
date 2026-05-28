/**
 * Canopy shared navigation — slide-out side menu + hamburger trigger.
 *
 * Usage: include <script src="/nav.js"></script> on any page.
 * It injects a hamburger button (top-left), a slide-out menu, and a scrim.
 * Pure vanilla, no dependencies. Reads the current path to highlight the
 * active item.
 *
 * To add a destination, append to NAV_ITEMS below.
 */

(function () {
  const NAV_ITEMS = [
    { label: 'Dashboard',          href: '/',                 icon: '◳' },
    { label: 'Morning Briefing',   href: '/briefing.html',    icon: '☀' },
    { label: 'Trading & Finance',  href: '/finance.html',     icon: '$' },
    { label: 'Productivity',       href: '/productivity.html',icon: '✓' },
    { label: 'Decisions',          href: '/decisions.html',   icon: '⚖' },
    { label: 'Insights',           href: '/insights.html',    icon: '◈' },
    { label: 'Lights',             href: '/hue.html',         icon: '💡' },
    { label: 'Personal Growth',    href: '/growth.html',      icon: '↑' },
    { label: 'Quest System',       href: '/quests.html',      icon: '⚔' },
    { label: 'Sports Hub',         href: '/sports.html',      icon: '⚉' },
    { label: 'Race Weekend',       href: '/race.html',        icon: '🏁' },
    { label: 'News',               href: '/news.html',        icon: '◫' },
    { label: 'Discover',           href: '/discover.html',    icon: '✦' },
    { label: 'Weather & Safety',   href: '/weather-safety.html', icon: '⛅' },
    { label: 'Recipes',            href: '/recipes.html',     icon: '🍳' },
    { label: 'Solari Board',       href: '/solari.html',      icon: '▦' },
    { label: 'Status',             href: '/status.html',      icon: '◉' },
    { label: 'Settings',           href: '/settings.html',    icon: '⚙' },
    { label: 'System',             href: '/system.html',      icon: '⊞' },
  ];

  const css = `
    .cnav-trigger {
      position: fixed; top: calc(env(safe-area-inset-top,0px) + 14px); left: 16px; z-index: 50;
      width: 40px; height: 40px; border-radius: 11px;
      background: rgba(8,18,10,.65); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
      border: 1px solid rgba(52,144,79,.22);
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
      cursor: pointer; transition: background .2s;
    }
    .cnav-trigger:active { background: rgba(52,144,79,.2); }
    .cnav-trigger span { display:block; width: 16px; height: 1.5px; background: #a8b8ac; border-radius: 2px; transition: .25s; }
    .cnav-trigger.open span:nth-child(1){ transform: translateY(5.5px) rotate(45deg); }
    .cnav-trigger.open span:nth-child(2){ opacity: 0; }
    .cnav-trigger.open span:nth-child(3){ transform: translateY(-5.5px) rotate(-45deg); }

    .cnav-scrim {
      position: fixed; inset: 0; z-index: 48;
      background: rgba(2,5,3,.6); backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px);
      opacity: 0; pointer-events: none; transition: opacity .3s;
    }
    .cnav-scrim.open { opacity: 1; pointer-events: auto; }

    .cnav-menu {
      position: fixed; top: 0; left: 0; bottom: 0; z-index: 49;
      width: min(78vw, 320px);
      background: linear-gradient(180deg, rgba(10,17,12,.97), rgba(4,8,6,.97));
      backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
      border-right: 1px solid rgba(52,144,79,.18);
      transform: translateX(-100%); transition: transform .32s cubic-bezier(.22,1,.36,1);
      padding: calc(env(safe-area-inset-top,0px) + 26px) 0 0;
      display: flex; flex-direction: column;
      overflow: hidden;   /* children scroll, not the panel itself */
    }
    /* Scrollable region holding the nav items, so long lists don't clip
       the bottom entries (System, Status) on short screens. */
    .cnav-scroll {
      flex: 1 1 auto; overflow-y: auto; overflow-x: hidden;
      -webkit-overflow-scrolling: touch;
      padding-bottom: 8px;
    }
    .cnav-scroll::-webkit-scrollbar { width: 0; background: transparent; }
    .cnav-menu.open { transform: translateX(0); }

    .cnav-brand {
      font-family: 'Cormorant Garamond', Georgia, serif;
      font-size: 34px; font-weight: 300; color: #e4ece6;
      padding: 0 24px 4px; letter-spacing: .02em;
    }
    .cnav-sub {
      font-family: 'JetBrains Mono', monospace; font-size: 9.5px;
      letter-spacing: .16em; text-transform: uppercase; color: #3e5444;
      padding: 0 24px 22px;
    }
    .cnav-item {
      display: flex; align-items: center; gap: 14px;
      padding: 14px 24px; color: #a8b8ac; text-decoration: none;
      font-size: 15px; font-weight: 300; transition: background .15s, color .15s;
      border-left: 2px solid transparent;
    }
    .cnav-item:active { background: rgba(52,144,79,.08); }
    .cnav-item.active { color: #e4ece6; border-left-color: #42b462; background: rgba(52,144,79,.06); }
    .cnav-item .cnav-icon {
      font-size: 16px; width: 22px; text-align: center; color: #5cd47a; opacity: .8;
    }
    .cnav-item.active .cnav-icon { opacity: 1; }
    .cnav-soon {
      margin-left: auto; font-family: 'JetBrains Mono', monospace; font-size: 8px;
      letter-spacing: .12em; text-transform: uppercase; color: #3e5444;
      border: 1px solid rgba(52,144,79,.15); border-radius: 100px; padding: 2px 7px;
    }
    .cnav-foot {
      margin-top: auto; padding: 14px 24px calc(env(safe-area-inset-bottom,0px) + 18px);
      flex-shrink: 0;
      font-family: 'JetBrains Mono', monospace; font-size: 9px;
      letter-spacing: .14em; text-transform: uppercase; color: #253028;
      border-top: 1px solid rgba(52,144,79,.08);
    }
  `;

  function init() {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);

    const path = window.location.pathname.replace(/index\.html$/, '') || '/';

    const trigger = document.createElement('div');
    trigger.className = 'cnav-trigger';
    trigger.setAttribute('aria-label', 'Menu');
    trigger.innerHTML = '<span></span><span></span><span></span>';

    const scrim = document.createElement('div');
    scrim.className = 'cnav-scrim';

    const menu = document.createElement('nav');
    menu.className = 'cnav-menu';
    menu.innerHTML = `
      <div class="cnav-brand">Canopy</div>
      <div class="cnav-sub">Navigate</div>
      <div class="cnav-scroll">
      ${NAV_ITEMS.map(item => {
        const isActive = (item.href === '/' && path === '/') ||
                         (item.href !== '/' && path.startsWith(item.href.replace('.html','')) &&
                          window.location.pathname.includes(item.href.replace('/','').replace('.html','')));
        const active = (window.location.pathname === item.href ||
                        (item.href === '/' && (path === '/' )) ) ? 'active' : '';
        return `
          <a class="cnav-item ${active}" href="${item.href}">
            <span class="cnav-icon">${item.icon}</span>
            <span>${item.label}</span>
            ${item.soon ? '<span class="cnav-soon">soon</span>' : ''}
          </a>`;
      }).join('')}
      </div>
      <div class="cnav-foot">Canopy · personal dashboard</div>
    `;

    document.body.appendChild(trigger);
    document.body.appendChild(scrim);
    document.body.appendChild(menu);

    const toggle = (open) => {
      const isOpen = open ?? !menu.classList.contains('open');
      menu.classList.toggle('open', isOpen);
      scrim.classList.toggle('open', isOpen);
      trigger.classList.toggle('open', isOpen);
    };

    trigger.addEventListener('click', () => toggle());
    scrim.addEventListener('click', () => toggle(false));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') toggle(false); });

    applyTheme();
  }

  // ── Theming ──────────────────────────────────────────────────
  // Each theme overrides the green accent ramp + a couple of accent vars.
  // Forest is the default (no override). Applied by injecting a <style>
  // that re-defines the :root tokens every page already uses.
  const THEMES = {
    forest: null, // default tokens in each page
    ocean: {
      g1:'#0c1f2e', g2:'#123043', g3:'#16435e', g4:'#1d5a7e', g5:'#2575a0',
      g6:'#3a93c4', g7:'#5cb4e0', g8:'#88d2f0',
    },
    amber: {
      g1:'#2a1e0c', g2:'#3d2d12', g3:'#5e431b', g4:'#7e5a24', g5:'#a07530',
      g6:'#c4933a', g7:'#e0b45c', g8:'#f0d288',
    },
    violet: {
      g1:'#1e0f2e', g2:'#2d1543', g3:'#43215e', g4:'#5a2d7e', g5:'#7538a0',
      g6:'#9352c4', g7:'#b478e0', g8:'#d29ff0',
    },
    ember: {
      g1:'#2e0f0c', g2:'#431712', g3:'#5e231b', g4:'#7e2f24', g5:'#a03e30',
      g6:'#c4503a', g7:'#e06b5c', g8:'#f08c88',
    },
    teal: {
      g1:'#0c2e28', g2:'#12433a', g3:'#1b5e52', g4:'#247e6e', g5:'#30a08c',
      g6:'#3ac4aa', g7:'#5ce0c8', g8:'#88f0dc',
    },
  };

  async function applyTheme() {
    let theme = 'forest';
    try {
      const resp = await fetch('/api/settings');
      if (resp.ok) {
        const data = await resp.json();
        theme = data.settings?.theme || 'forest';
      }
    } catch { /* default */ }
    const t = THEMES[theme];
    if (!t) return; // forest / unknown → leave page defaults
    const vars = Object.entries(t).map(([k, v]) => `  --${k}: ${v};`).join('\n');
    const style = document.createElement('style');
    style.id = 'cnav-theme';
    style.textContent = `:root {\n${vars}\n}`;
    document.head.appendChild(style);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
