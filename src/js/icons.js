(function () {
  'use strict';

  const svgWrap = (inner) =>
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16" aria-hidden="true">' +
    inner +
    '</svg>';

  const ICON = {
    plus: svgWrap('<path d="M12 5.5v13M5.5 12h13"/>'),
    minus: svgWrap('<path d="M6 12h12"/>'),
    x: svgWrap('<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>'),
    check: svgWrap('<path d="M5 12.7l4.4 4.4L19 7.2"/>'),
    search: svgWrap(
      '<circle cx="10.8" cy="10.8" r="6.5" fill="#FFF3D6"/><path d="M15.7 15.7l4 4"/><path d="M8.2 9.4A3.6 3.6 0 0 1 10.4 7.1" stroke="#fff" stroke-width="1.5"/>'
    ),
    calendar: svgWrap(
      '<rect x="3.5" y="5" width="17" height="15.5" rx="4.5" fill="#FFE9D8"/><path d="M8 3v4M16 3v4M3.5 10h17"/><circle cx="8.6" cy="14.4" r="1" fill="#E88A5A" stroke="none"/><circle cx="12" cy="14.4" r="1" fill="#E88A5A" stroke="none"/><circle cx="15.4" cy="14.4" r="1" fill="#E88A5A" stroke="none"/>'
    ),
    pin: svgWrap(
      '<path d="M12 17.2v4.3"/><path d="M9.1 10.9a2 2 0 0 1-1.12 1.8l-1.7.86A2 2 0 0 0 5.25 15.4v.85a1 1 0 0 0 1 1h11.5a1 1 0 0 0 1-1v-.85a2 2 0 0 0-1.03-1.84l-1.7-.86a2 2 0 0 1-1.12-1.8V7.4a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8.1a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" fill="#F8C877"/>'
    ),
    note: svgWrap(
      '<path d="M4.6 19.4l1-4.3L15.7 5a2.2 2.2 0 0 1 3.1 3.1L8.7 18.3l-4.1 1.1z" fill="#FFF3D6"/><path d="M14.2 6.6l3.2 3.2"/>'
    ),
    'check-circle': svgWrap(
      '<circle cx="12" cy="12" r="8.8" fill="#DDF2EA"/><circle cx="12" cy="12" r="8.8"/><path d="M8.1 12.4l2.7 2.7 5.1-5.6"/>'
    ),
    trash: svgWrap(
      '<path d="M4.5 7h15"/><path d="M9 7V5.2A1.7 1.7 0 0 1 10.7 3.5h2.6A1.7 1.7 0 0 1 15 5.2V7"/><path d="M6.6 7l.8 12.1a2 2 0 0 0 2 1.9h5.2a2 2 0 0 0 2-1.9L17.4 7" fill="#FDE7E7"/><path d="M10.2 11v5.6M13.8 11v5.6"/>'
    ),
    sliders: svgWrap(
      '<path d="M4 7.5h8.2M17 7.5h3M4 16.5h2.4M10.8 16.5h9.2"/><circle cx="14.8" cy="7.5" r="2.85" fill="#FFE9D8"/><circle cx="8.7" cy="16.5" r="2.85" fill="#DDF2EA"/>'
    ),
    tag: svgWrap(
      '<path d="M20.2 12.9l-6.9 6.9a2 2 0 0 1-2.8 0L3.6 12.9V3.8h9.1l7.5 7.5a1.8 1.8 0 0 1 0 1.6z" fill="#FFE9D8"/><circle cx="8.2" cy="8.4" r="1.5" fill="#FFFDF8"/>'
    ),
    tray: svgWrap(
      '<path d="M5.5 4.5h13A2.5 2.5 0 0 1 21 7v9.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5V7a2.5 2.5 0 0 1 2.5-2.5z" fill="#DDF2EA"/><path d="M3.2 13.2h4.9l1.6 2.9h4.6l1.6-2.9h4.9"/>'
    ),
    'chevron-left': svgWrap('<path d="M14.5 6l-6 6 6 6"/>'),
    'chevron-right': svgWrap('<path d="M9.5 6l6 6-6 6"/>'),
    'chevron-down': svgWrap('<path d="M6.5 9.5l5.5 5.5 5.5-5.5"/>'),
    'chevron-up': svgWrap('<path d="M6.5 14.5L12 9l5.5 5.5"/>'),
    alert: svgWrap(
      '<path d="M12 4l9 16H3L12 4z" fill="#FDE7E7"/><path d="M12 10v4"/><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none"/>'
    ),
    fileText: svgWrap(
      '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" fill="#FFF3D6"/><path d="M14 3v5h5M9 13h6M9 17h4"/>'
    ),
    monitor: svgWrap(
      '<rect x="3" y="4.5" width="18" height="12" rx="3.5" fill="#E3F3FC"/><path d="M8 20h8M12 16.5V20"/>'
    ),
    type: svgWrap('<path d="M5 19l6.2-14h1.6L19 19"/><path d="M8.1 14.2h7.8"/>')
  };

  function logoSVG() {
    return (
      '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<rect x="1.5" y="1.5" width="21" height="21" rx="7" fill="#3E9B82"/>' +
      '<circle cx="9.1" cy="10.7" r="1.25" fill="#FFFDF8"/>' +
      '<circle cx="14.9" cy="10.7" r="1.25" fill="#FFFDF8"/>' +
      '<path d="M9.3 14.1c.7.85 1.6 1.25 2.7 1.25s2-.4 2.7-1.25" fill="none" stroke="#FFFDF8" stroke-width="1.6" stroke-linecap="round"/>' +
      '<ellipse cx="6.6" cy="13.1" rx="1.35" ry="1" fill="#FFC9B0" opacity=".9"/>' +
      '<ellipse cx="17.4" cy="13.1" rx="1.35" ry="1" fill="#FFC9B0" opacity=".9"/>' +
      '<path d="M19.2 3.2l.55 1.35 1.35.55-1.35.55-.55 1.35-.55-1.35-1.35-.55 1.35-.55.55-1.35z" fill="#F4C76B"/>' +
      '</svg>'
    );
  }

  function paintStatic() {
    Array.from(document.querySelectorAll('[data-logo]')).forEach((el) => {
      el.innerHTML = logoSVG();
    });
    Array.from(document.querySelectorAll('[data-ic]')).forEach((el) => {
      const name = el.getAttribute('data-ic');
      if (ICON[name]) el.innerHTML = ICON[name];
    });
  }

  window.SDIcons = { ICON, logoSVG, paintStatic };
})();
