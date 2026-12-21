// Minimal Google IMA SDK stub: reports "no ads" so video players continue to content.
(function() {
  'use strict';
  if (window.google && window.google.ima && window.google.ima.VERSION) return;
  var noop = function() {};
  function EventTarget() { this.l = {}; }
  EventTarget.prototype.addEventListener = function(t, f) { (this.l[t] = this.l[t] || []).push(f); };
  EventTarget.prototype.removeEventListener = function(t, f) { var a = this.l[t] || []; var i = a.indexOf(f); if (i >= 0) a.splice(i, 1); };
  EventTarget.prototype._fire = function(t, e) { (this.l[t] || []).slice().forEach(function(f) { try { f(e); } catch (x) {} }); };
  function AdError(msg) { this.getErrorCode = function() { return 1009; }; this.getMessage = function() { return msg; }; this.getType = function() { return 'adLoadError'; }; this.getVastErrorCode = function() { return 303; }; this.getInnerError = function() { return null; }; this.toString = function() { return 'AdError 1009: ' + msg; }; }
  function AdErrorEvent(msg) { var err = new AdError(msg); this.getError = function() { return err; }; this.getUserRequestContext = function() { return {}; }; this.type = 'adError'; }
  AdErrorEvent.Type = { AD_ERROR: 'adError' };
  function AdsLoader() { EventTarget.call(this); }
  AdsLoader.prototype = Object.create(EventTarget.prototype);
  AdsLoader.prototype.contentComplete = noop; AdsLoader.prototype.destroy = noop;
  AdsLoader.prototype.getSettings = function() { return settings; };
  AdsLoader.prototype.requestAds = function() { var self = this; setTimeout(function() { self._fire('adError', new AdErrorEvent('No ads (OpenShield)')); }, 1); };
  function AdDisplayContainer() {} AdDisplayContainer.prototype.initialize = noop; AdDisplayContainer.prototype.destroy = noop;
  var settings = { setLocale: noop, setVpaidMode: noop, setNumRedirects: noop, setPlayerType: noop, setPlayerVersion: noop, setAutoPlayAdBreaks: noop, setDisableCustomPlaybackForIOS10Plus: noop, getLocale: function() { return 'en'; }, setCookiesEnabled: noop, setPpid: noop, setSessionId: noop, setFeatureFlags: noop };
  function AdsRequest() {} AdsRequest.prototype.setAdWillAutoPlay = noop; AdsRequest.prototype.setAdWillPlayMuted = noop; AdsRequest.prototype.setContinuousPlayback = noop;
  function AdsRenderingSettings() {}
  window.google = window.google || {};
  window.google.ima = {
    VERSION: '3.517.2', AdDisplayContainer: AdDisplayContainer, AdsLoader: AdsLoader, AdsRequest: AdsRequest, AdsRenderingSettings: AdsRenderingSettings,
    AdErrorEvent: AdErrorEvent, AdError: { ErrorCode: {}, Type: { AD_LOAD: 'adLoadError', AD_PLAY: 'adPlayError' } },
    AdEvent: { Type: { LOADED: 'loaded', STARTED: 'start', COMPLETE: 'complete', ALL_ADS_COMPLETED: 'allAdsCompleted', CONTENT_PAUSE_REQUESTED: 'contentPauseRequested', CONTENT_RESUME_REQUESTED: 'contentResumeRequested' } },
    AdsManagerLoadedEvent: { Type: { ADS_MANAGER_LOADED: 'adsManagerLoaded' } },
    ViewMode: { NORMAL: 'normal', FULLSCREEN: 'fullscreen' }, settings: settings,
    ImaSdkSettings: { VpaidMode: { DISABLED: 0, ENABLED: 1, INSECURE: 2 } }, UiElements: {}, OmidAccessMode: {}
  };
})();
