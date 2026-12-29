/*
 * Tela cheia (requestFullscreen) atendida dentro da própria página, no "modo TV" dos dashboards.
 * A tela cheia nativa da WebView não serve aqui: descarta a resolução virtual do painel (a página
 * volta a ter 960px e fica gigante) e exige um toque físico, que o controle pelo PC não tem.
 * O painel já ocupa o espaço todo; basta pôr o elemento por cima e avisar a página.
 */
(function () {
  if (window !== window.top || window.__tvFullscreen) { return; }
  window.__tvFullscreen = true;

  var MARK = 'data-tv-fullscreen';
  // :where() tem especificidade zero: só desfaz o estilo padrão de popover, sem vencer o do site.
  var CSS = ':where([' + MARK + ']){color:inherit;background-color:transparent;padding:0;border:0;overflow:visible}'
    + '[' + MARK + ']{position:fixed!important;inset:0!important;margin:0!important;box-sizing:border-box!important;'
    + 'width:100%!important;height:100%!important;min-width:0!important;min-height:0!important;'
    + 'max-width:none!important;max-height:none!important;transform:none!important;z-index:2147483647!important}'
    + 'video[' + MARK + ']{object-fit:contain}'
    + '[' + MARK + ']::backdrop{background:#000}';
  var current = null;
  var eventName = 'fullscreenchange';
  var ownPopover = false;
  var styled = false;

  function addStyles() {
    if (styled) { return; }
    styled = true;
    try { // não é bloqueado pelo CSP do site, ao contrário de uma tag <style>
      var sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      document.adoptedStyleSheets = [].concat(Array.from(document.adoptedStyleSheets), sheet);
    } catch (e) {
      var tag = document.createElement('style');
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }
  }

  function active() { return current && current.isConnected ? current : null; }

  function cover(el) {
    if (el === document.documentElement || el === document.body) { return; }
    addStyles();
    el.setAttribute(MARK, '');
    // Popover põe o elemento acima de tudo, mesmo dentro de um pai com transform ou overflow.
    if (el.showPopover && !el.hasAttribute('popover')) {
      ownPopover = true;
      try {
        el.setAttribute('popover', 'manual');
        el.showPopover();
      } catch (e) {
        el.removeAttribute('popover');
        ownPopover = false;
      }
    }
  }

  function uncover(el) {
    if (ownPopover) { el.removeAttribute('popover'); }
    ownPopover = false;
    el.removeAttribute(MARK);
  }

  function notify(el) {
    return new Promise(function (resolve) {
      setTimeout(function () {
        (el.isConnected ? el : document).dispatchEvent(new Event(eventName, { bubbles: true, composed: true }));
        resolve();
      }, 0);
    });
  }

  function enter(el, name) {
    if (!el.isConnected) { return Promise.reject(new TypeError('Element is not connected')); }
    if (active() === el) { return Promise.resolve(); }
    if (current) { uncover(current); }
    current = el;
    eventName = name;
    cover(el);
    return notify(el);
  }

  function leave() {
    if (!current) { return Promise.reject(new TypeError('Not in fullscreen mode')); }
    var el = current;
    current = null;
    uncover(el);
    return notify(el);
  }

  function method(proto, name, fn) {
    Object.defineProperty(proto, name, { configurable: true, writable: true, value: fn });
  }
  function getter(name, fn) {
    Object.defineProperty(Document.prototype, name, { configurable: true, get: fn });
  }

  method(Element.prototype, 'requestFullscreen', function () { return enter(this, 'fullscreenchange'); });
  ['webkitRequestFullscreen', 'webkitRequestFullScreen'].forEach(function (name) {
    method(Element.prototype, name, function () { enter(this, 'webkitfullscreenchange').catch(function () {}); });
  });
  method(Document.prototype, 'exitFullscreen', leave);
  ['webkitExitFullscreen', 'webkitCancelFullScreen'].forEach(function (name) {
    method(Document.prototype, name, function () { leave().catch(function () {}); });
  });
  ['fullscreenElement', 'webkitFullscreenElement', 'webkitCurrentFullScreenElement'].forEach(function (name) {
    getter(name, active);
  });
  ['fullscreen', 'webkitIsFullScreen'].forEach(function (name) {
    getter(name, function () { return !!active(); });
  });
  ['fullscreenEnabled', 'webkitFullscreenEnabled'].forEach(function (name) {
    getter(name, function () { return true; });
  });

  // Como no navegador: Esc sai da tela cheia e não chega à página.
  window.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && active()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      leave();
    }
  }, true);
})();
