(function() {
  'use strict';
  var noopfn = function() {};
  var Tracker = function() {};
  Tracker.prototype.get = noopfn; Tracker.prototype.set = noopfn; Tracker.prototype.send = noopfn;
  var w = window, gaName = w.GoogleAnalyticsObject || 'ga';
  var gaQueue = w[gaName];
  var ga = function() {
    var len = arguments.length;
    if (len === 0) return;
    var args = Array.prototype.slice.call(arguments);
    var fn = args[len - 1];
    if (typeof args[len - 1] !== 'object' || typeof fn.hitCallback !== 'function') {
      if (typeof fn === 'function') try { fn(); } catch (e) {}
      return;
    }
    try { fn.hitCallback(); } catch (e) {}
  };
  ga.create = function() { return new Tracker(); };
  ga.getByName = function() { return new Tracker(); };
  ga.getAll = function() { return [new Tracker()]; };
  ga.remove = noopfn; ga.loaded = true;
  w[gaName] = ga;
  var dl = w.dataLayer;
  if (dl instanceof Object) {
    if (dl.hide instanceof Object && typeof dl.hide.end === 'function') { dl.hide.end(); dl.hide.end = function() {}; }
    if (typeof dl.push === 'function') {
      var doCallback = function(item) {
        if (item instanceof Object === false) return;
        if (typeof item.eventCallback !== 'function') return;
        setTimeout(item.eventCallback, 1);
        item.eventCallback = function() {};
      };
      dl.push = new Proxy(dl.push, { apply: function(target, thisArg, args) { doCallback(args[0]); return Reflect.apply(target, thisArg, args); } });
      if (Array.isArray(dl)) { var q = dl.slice(); for (var i = 0; i < q.length; i++) doCallback(q[i]); }
    }
  }
  if (gaQueue instanceof Function && Array.isArray(gaQueue.q)) {
    var q2 = gaQueue.q.slice(); gaQueue.q.length = 0;
    for (var j = 0; j < q2.length; j++) ga.apply(null, q2[j]);
  }
})();
