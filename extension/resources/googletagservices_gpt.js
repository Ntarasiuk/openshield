(function() {
  'use strict';
  var noop = function() {}, noopThis = function() { return this; }, noopNull = function() { return null; },
      noopArr = function() { return []; }, noopStr = function() { return ''; };
  var companionAdsService = { addEventListener: noopThis, enableSyncLoading: noop, setRefreshUnfilledSlots: noop };
  var contentService = { addEventListener: noopThis, setContent: noop };
  function PassbackSlot() {}
  var p = PassbackSlot.prototype;
  p.display = noop; p.get = noopNull; p.set = noopThis; p.setClickUrl = noopThis; p.setTagForChildDirectedTreatment = noopThis;
  p.setTargeting = noopThis; p.updateTargetingFromMap = noopThis;
  var pubAdsService = {
    addEventListener: noopThis, removeEventListener: noopThis, clear: noop, clearCategoryExclusions: noopThis,
    clearTagForChildDirectedTreatment: noopThis, clearTargeting: noopThis, collapseEmptyDivs: noop, defineOutOfPagePassback: function() { return new PassbackSlot(); },
    definePassback: function() { return new PassbackSlot(); }, disableInitialLoad: noop, display: noop, enableAsyncRendering: noop,
    enableLazyLoad: noop, enableSingleRequest: noop, enableSyncRendering: noop, enableVideoAds: noop, get: noopNull, getAttributeKeys: noopArr,
    getTargeting: noopArr, getTargetingKeys: noopArr, getSlots: noopArr, isInitialLoadDisabled: function() { return true; }, refresh: noop,
    set: noopThis, setCategoryExclusion: noopThis, setCentering: noop, setCookieOptions: noopThis, setForceSafeFrame: noopThis,
    setLocation: noopThis, setPublisherProvidedId: noopThis, setPrivacySettings: noopThis, setRequestNonPersonalizedAds: noopThis,
    setSafeFrameConfig: noopThis, setTagForChildDirectedTreatment: noopThis, setTargeting: noopThis, setVideoContent: noopThis, updateCorrelator: noop
  };
  function SizeMappingBuilder() { this.addSize = noopThis; this.build = noopNull; }
  function Slot() {}
  var s = Slot.prototype;
  s.addService = noopThis; s.clearCategoryExclusions = noopThis; s.clearTargeting = noopThis; s.defineSizeMapping = noopThis;
  s.get = noopNull; s.getAdUnitPath = noopArr; s.getAttributeKeys = noopArr; s.getCategoryExclusions = noopArr; s.getDomId = noopStr;
  s.getResponseInformation = noopNull; s.getSlotElementId = noopStr; s.getSlotId = noopThis; s.getTargeting = noopArr; s.getTargetingKeys = noopArr;
  s.set = noopThis; s.setCategoryExclusion = noopThis; s.setClickUrl = noopThis; s.setCollapseEmptyDiv = noopThis; s.setTargeting = noopThis; s.updateTargetingFromMap = noopThis;
  var gpt = window.googletag || {};
  var cmd = gpt.cmd || [];
  gpt.apiReady = true;
  gpt.cmd = []; gpt.cmd.push = function(a) { try { a(); } catch (e) {} return 1; };
  gpt.companionAds = function() { return companionAdsService; };
  gpt.content = function() { return contentService; };
  gpt.defineOutOfPageSlot = function() { return new Slot(); };
  gpt.defineSlot = function() { return new Slot(); };
  gpt.destroySlots = noop; gpt.disablePublisherConsole = noop; gpt.display = noop; gpt.enableServices = noop;
  gpt.getVersion = noopStr; gpt.pubads = function() { return pubAdsService; }; gpt.pubadsReady = true;
  gpt.setAdIframeTitle = noop; gpt.sizeMapping = function() { return new SizeMappingBuilder(); };
  window.googletag = gpt;
  while (cmd.length !== 0) { gpt.cmd.push(cmd.shift()); }
})();
