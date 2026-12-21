(function() {
  'use strict';
  window.adsbygoogle = { loaded: true, push: function() {} };
  var ins = document.querySelectorAll('.adsbygoogle');
  for (var i = 0; i < ins.length; i++) {
    ins[i].setAttribute('data-adsbygoogle-status', 'done');
    ins[i].style.setProperty('display', 'none', 'important');
  }
})();
