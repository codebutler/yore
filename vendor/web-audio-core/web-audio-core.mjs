var __create = Object.create;
var __getProtoOf = Object.getPrototypeOf;
var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toESMCache_node;
var __toESMCache_esm;
var __toESM = (mod, isNodeMode, target) => {
  var canCache = mod != null && typeof mod === "object";
  if (canCache) {
    var cache = isNodeMode ? __toESMCache_node ??= new WeakMap : __toESMCache_esm ??= new WeakMap;
    var cached = cache.get(mod);
    if (cached)
      return cached;
  }
  target = mod != null ? __create(__getProtoOf(mod)) : {};
  const to = isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", { value: mod, enumerable: true }) : target;
  if (mod && typeof mod === "object" || typeof mod === "function") {
    for (let key of __getOwnPropNames(mod))
      if (!__hasOwnProp.call(to, key))
        __defProp(to, key, {
          get: __accessProp.bind(mod, key),
          enumerable: true
        });
  }
  if (canCache)
    cache.set(mod, to);
  return to;
};
var __commonJS = (cb, mod) => () => (mod || cb((mod = { exports: {} }).exports, mod), mod.exports);
var __esm = (fn, res, err) => () => {
  if (fn)
    try {
      res = fn(fn = 0);
    } catch (e) {
      err = [e];
    }
  if (err)
    throw err[0];
  return res;
};

// vendor/web-audio-core/node_modules/audio-buffer/index.js
var _Error, AudioBuffer2;
var init_audio_buffer = __esm(() => {
  _Error = globalThis.DOMException || Error;
  AudioBuffer2 = class AudioBuffer2 {
    #sampleRate;
    #length;
    #duration;
    #numberOfChannels;
    #data;
    #channels;
    get sampleRate() {
      return this.#sampleRate;
    }
    get length() {
      return this.#length;
    }
    get duration() {
      return this.#duration;
    }
    get numberOfChannels() {
      return this.#numberOfChannels;
    }
    get _channels() {
      return this.#channels;
    }
    constructor(options, length, sampleRate) {
      if (typeof options === "number")
        options = { numberOfChannels: options, length, sampleRate };
      if (!options || typeof options !== "object")
        throw new TypeError("options must be a dictionary");
      if (options.sampleRate == null)
        throw new TypeError("options.sampleRate is required");
      if (options.length == null)
        throw new TypeError("options.length is required");
      if (!(options.sampleRate >= 3000 && options.sampleRate <= 768000))
        throw new _Error("sampleRate " + options.sampleRate + " outside valid range [3000, 768000]", "NotSupportedError");
      if (!(options.length >= 1))
        throw new _Error("length must be > 0", "NotSupportedError");
      if (options.numberOfChannels != null && !(options.numberOfChannels >= 1))
        throw new _Error("numberOfChannels must be > 0", "NotSupportedError");
      let nch = options.numberOfChannels || 1;
      let len = Math.trunc(options.length);
      this.#sampleRate = options.sampleRate;
      this.#numberOfChannels = nch;
      this.#length = len;
      this.#duration = len / options.sampleRate;
      this.#data = new Float32Array(len * nch);
      let channels = this.#channels = new Array(nch);
      for (let c = 0;c < nch; c++)
        channels[c] = this.#data.subarray(c * len, (c + 1) * len);
    }
    getChannelData(channel) {
      if (channel == null || channel < 0 || channel >= this.#numberOfChannels)
        throw new _Error("channel index (" + channel + ") exceeds numberOfChannels (" + this.#numberOfChannels + ")", "IndexSizeError");
      return this.#channels[channel];
    }
    copyFromChannel(destination, channelNumber, startInChannel = 0) {
      if (!(destination instanceof Float32Array))
        throw new TypeError("destination must be a Float32Array");
      if (typeof SharedArrayBuffer !== "undefined" && destination.buffer instanceof SharedArrayBuffer)
        throw new TypeError("destination must not be backed by a SharedArrayBuffer");
      if (channelNumber < 0 || channelNumber >= this.#numberOfChannels)
        throw new _Error("channel index out of bounds", "IndexSizeError");
      startInChannel = startInChannel < 0 ? startInChannel >>> 0 : startInChannel;
      let data = this.#channels[channelNumber];
      let len = Math.min(destination.length, this.#length - startInChannel);
      if (len > 0)
        destination.set(data.subarray(startInChannel, startInChannel + len));
    }
    copyToChannel(source, channelNumber, startInChannel = 0) {
      if (!(source instanceof Float32Array))
        throw new TypeError("source must be a Float32Array");
      if (typeof SharedArrayBuffer !== "undefined" && source.buffer instanceof SharedArrayBuffer)
        throw new TypeError("source must not be backed by a SharedArrayBuffer");
      if (channelNumber < 0 || channelNumber >= this.#numberOfChannels)
        throw new _Error("channel index out of bounds", "IndexSizeError");
      startInChannel = startInChannel < 0 ? startInChannel >>> 0 : startInChannel;
      let data = this.#channels[channelNumber];
      let len = Math.min(source.length, this.#length - startInChannel);
      if (len > 0)
        data.set(source.subarray(0, len), startInChannel);
    }
    *[Symbol.iterator]() {
      for (let c = 0;c < this.#numberOfChannels; c++)
        yield this.#channels[c];
    }
  };
});

// vendor/web-audio-core/node_modules/@babel/runtime/helpers/arrayWithHoles.js
var require_arrayWithHoles = __commonJS(function(exports, module) {
  function _arrayWithHoles(r) {
    if (Array.isArray(r))
      return r;
  }
  module.exports = _arrayWithHoles, module.exports.__esModule = true, module.exports["default"] = module.exports;
});

// vendor/web-audio-core/node_modules/@babel/runtime/helpers/iterableToArrayLimit.js
var require_iterableToArrayLimit = __commonJS(function(exports, module) {
  function _iterableToArrayLimit(r, l) {
    var t = r == null ? null : typeof Symbol != "undefined" && r[Symbol.iterator] || r["@@iterator"];
    if (t != null) {
      var e, n, i, u, a = [], f = true, o = false;
      try {
        if (i = (t = t.call(r)).next, l === 0) {
          if (Object(t) !== t)
            return;
          f = false;
        } else
          for (;!(f = (e = i.call(t)).done) && (a.push(e.value), a.length !== l); f = true)
            ;
      } catch (r) {
        o = true, n = r;
      } finally {
        try {
          if (!f && t["return"] != null && (u = t["return"](), Object(u) !== u))
            return;
        } finally {
          if (o)
            throw n;
        }
      }
      return a;
    }
  }
  module.exports = _iterableToArrayLimit, module.exports.__esModule = true, module.exports["default"] = module.exports;
});

// vendor/web-audio-core/node_modules/@babel/runtime/helpers/arrayLikeToArray.js
var require_arrayLikeToArray = __commonJS(function(exports, module) {
  function _arrayLikeToArray(r, a) {
    (a == null || a > r.length) && (a = r.length);
    for (var e = 0, n = Array(a);e < a; e++)
      n[e] = r[e];
    return n;
  }
  module.exports = _arrayLikeToArray, module.exports.__esModule = true, module.exports["default"] = module.exports;
});

// vendor/web-audio-core/node_modules/@babel/runtime/helpers/unsupportedIterableToArray.js
var require_unsupportedIterableToArray = __commonJS(function(exports, module) {
  var arrayLikeToArray = require_arrayLikeToArray();
  function _unsupportedIterableToArray(r, a) {
    if (r) {
      if (typeof r == "string")
        return arrayLikeToArray(r, a);
      var t = {}.toString.call(r).slice(8, -1);
      return t === "Object" && r.constructor && (t = r.constructor.name), t === "Map" || t === "Set" ? Array.from(r) : t === "Arguments" || /^(?:Ui|I)nt(?:8|16|32)(?:Clamped)?Array$/.test(t) ? arrayLikeToArray(r, a) : undefined;
    }
  }
  module.exports = _unsupportedIterableToArray, module.exports.__esModule = true, module.exports["default"] = module.exports;
});

// vendor/web-audio-core/node_modules/@babel/runtime/helpers/nonIterableRest.js
var require_nonIterableRest = __commonJS(function(exports, module) {
  function _nonIterableRest() {
    throw new TypeError(`Invalid attempt to destructure non-iterable instance.
In order to be iterable, non-array objects must have a [Symbol.iterator]() method.`);
  }
  module.exports = _nonIterableRest, module.exports.__esModule = true, module.exports["default"] = module.exports;
});

// vendor/web-audio-core/node_modules/@babel/runtime/helpers/slicedToArray.js
var require_slicedToArray = __commonJS(function(exports, module) {
  var arrayWithHoles = require_arrayWithHoles();
  var iterableToArrayLimit = require_iterableToArrayLimit();
  var unsupportedIterableToArray = require_unsupportedIterableToArray();
  var nonIterableRest = require_nonIterableRest();
  function _slicedToArray(r, e) {
    return arrayWithHoles(r) || iterableToArrayLimit(r, e) || unsupportedIterableToArray(r, e) || nonIterableRest();
  }
  module.exports = _slicedToArray, module.exports.__esModule = true, module.exports["default"] = module.exports;
});

// vendor/web-audio-core/node_modules/@babel/runtime/helpers/classCallCheck.js
var require_classCallCheck = __commonJS(function(exports, module) {
  function _classCallCheck(a, n) {
    if (!(a instanceof n))
      throw new TypeError("Cannot call a class as a function");
  }
  module.exports = _classCallCheck, module.exports.__esModule = true, module.exports["default"] = module.exports;
});

// vendor/web-audio-core/node_modules/@babel/runtime/helpers/typeof.js
var require_typeof = __commonJS(function(exports, module) {
  function _typeof(o) {
    "@babel/helpers - typeof";
    return module.exports = _typeof = typeof Symbol == "function" && typeof Symbol.iterator == "symbol" ? function(o) {
      return typeof o;
    } : function(o) {
      return o && typeof Symbol == "function" && o.constructor === Symbol && o !== Symbol.prototype ? "symbol" : typeof o;
    }, module.exports.__esModule = true, module.exports["default"] = module.exports, _typeof(o);
  }
  module.exports = _typeof, module.exports.__esModule = true, module.exports["default"] = module.exports;
});

// vendor/web-audio-core/node_modules/@babel/runtime/helpers/toPrimitive.js
var require_toPrimitive = __commonJS(function(exports, module) {
  var _typeof = require_typeof()["default"];
  function toPrimitive(t, r) {
    if (_typeof(t) != "object" || !t)
      return t;
    var e = t[Symbol.toPrimitive];
    if (e !== undefined) {
      var i = e.call(t, r || "default");
      if (_typeof(i) != "object")
        return i;
      throw new TypeError("@@toPrimitive must return a primitive value.");
    }
    return (r === "string" ? String : Number)(t);
  }
  module.exports = toPrimitive, module.exports.__esModule = true, module.exports["default"] = module.exports;
});

// vendor/web-audio-core/node_modules/@babel/runtime/helpers/toPropertyKey.js
var require_toPropertyKey = __commonJS(function(exports, module) {
  var _typeof = require_typeof()["default"];
  var toPrimitive = require_toPrimitive();
  function toPropertyKey(t) {
    var i = toPrimitive(t, "string");
    return _typeof(i) == "symbol" ? i : i + "";
  }
  module.exports = toPropertyKey, module.exports.__esModule = true, module.exports["default"] = module.exports;
});

// vendor/web-audio-core/node_modules/@babel/runtime/helpers/createClass.js
var require_createClass = __commonJS(function(exports, module) {
  var toPropertyKey = require_toPropertyKey();
  function _defineProperties(e, r) {
    for (var t = 0;t < r.length; t++) {
      var o = r[t];
      o.enumerable = o.enumerable || false, o.configurable = true, "value" in o && (o.writable = true), Object.defineProperty(e, toPropertyKey(o.key), o);
    }
  }
  function _createClass(e, r, t) {
    return r && _defineProperties(e.prototype, r), t && _defineProperties(e, t), Object.defineProperty(e, "prototype", {
      writable: false
    }), e;
  }
  module.exports = _createClass, module.exports.__esModule = true, module.exports["default"] = module.exports;
});

// vendor/web-audio-core/node_modules/automation-events/build/es5/bundle.js
var require_bundle = __commonJS(function(exports, module) {
  (function(global, factory) {
    typeof exports === "object" && typeof module !== "undefined" ? factory(exports, require_slicedToArray(), require_classCallCheck(), require_createClass()) : typeof define === "function" && define.amd ? define(["exports", "@babel/runtime/helpers/slicedToArray", "@babel/runtime/helpers/classCallCheck", "@babel/runtime/helpers/createClass"], factory) : (global = typeof globalThis !== "undefined" ? globalThis : global || self, factory(global.automationEvents = {}, global._slicedToArray, global._classCallCheck, global._createClass));
  })(exports, function(exports2, _slicedToArray, _classCallCheck, _createClass) {
    var createExtendedExponentialRampToValueAutomationEvent = function createExtendedExponentialRampToValueAutomationEvent(value, endTime, insertTime) {
      return {
        endTime,
        insertTime,
        type: "exponentialRampToValue",
        value
      };
    };
    var createExtendedLinearRampToValueAutomationEvent = function createExtendedLinearRampToValueAutomationEvent(value, endTime, insertTime) {
      return {
        endTime,
        insertTime,
        type: "linearRampToValue",
        value
      };
    };
    var createSetValueAutomationEvent = function createSetValueAutomationEvent(value, startTime) {
      return {
        startTime,
        type: "setValue",
        value
      };
    };
    var createSetValueCurveAutomationEvent = function createSetValueCurveAutomationEvent(values, startTime, duration) {
      return {
        duration,
        startTime,
        type: "setValueCurve",
        values
      };
    };
    var getTargetValueAtTime = function getTargetValueAtTime(time, valueAtStartTime, _ref) {
      var { startTime, target, timeConstant } = _ref;
      return target + (valueAtStartTime - target) * Math.exp((startTime - time) / timeConstant);
    };
    var isExponentialRampToValueAutomationEvent = function isExponentialRampToValueAutomationEvent(automationEvent) {
      return automationEvent.type === "exponentialRampToValue";
    };
    var isLinearRampToValueAutomationEvent = function isLinearRampToValueAutomationEvent(automationEvent) {
      return automationEvent.type === "linearRampToValue";
    };
    var isAnyRampToValueAutomationEvent = function isAnyRampToValueAutomationEvent(automationEvent) {
      return isExponentialRampToValueAutomationEvent(automationEvent) || isLinearRampToValueAutomationEvent(automationEvent);
    };
    var isSetValueAutomationEvent = function isSetValueAutomationEvent(automationEvent) {
      return automationEvent.type === "setValue";
    };
    var isSetValueCurveAutomationEvent = function isSetValueCurveAutomationEvent(automationEvent) {
      return automationEvent.type === "setValueCurve";
    };
    var _getValueOfAutomationEventAtIndexAtTime = function getValueOfAutomationEventAtIndexAtTime(automationEvents, index, time, defaultValue) {
      var automationEvent = automationEvents[index];
      return automationEvent === undefined ? defaultValue : isAnyRampToValueAutomationEvent(automationEvent) || isSetValueAutomationEvent(automationEvent) ? automationEvent.value : isSetValueCurveAutomationEvent(automationEvent) ? automationEvent.values[automationEvent.values.length - 1] : getTargetValueAtTime(time, _getValueOfAutomationEventAtIndexAtTime(automationEvents, index - 1, automationEvent.startTime, defaultValue), automationEvent);
    };
    var getEndTimeAndValueOfPreviousAutomationEvent = function getEndTimeAndValueOfPreviousAutomationEvent(automationEvents, index, currentAutomationEvent, nextAutomationEvent, defaultValue) {
      return currentAutomationEvent === undefined ? [nextAutomationEvent.insertTime, defaultValue] : isAnyRampToValueAutomationEvent(currentAutomationEvent) ? [currentAutomationEvent.endTime, currentAutomationEvent.value] : isSetValueAutomationEvent(currentAutomationEvent) ? [currentAutomationEvent.startTime, currentAutomationEvent.value] : isSetValueCurveAutomationEvent(currentAutomationEvent) ? [currentAutomationEvent.startTime + currentAutomationEvent.duration, currentAutomationEvent.values[currentAutomationEvent.values.length - 1]] : [currentAutomationEvent.startTime, _getValueOfAutomationEventAtIndexAtTime(automationEvents, index - 1, currentAutomationEvent.startTime, defaultValue)];
    };
    var isCancelAndHoldAutomationEvent = function isCancelAndHoldAutomationEvent(automationEvent) {
      return automationEvent.type === "cancelAndHold";
    };
    var isCancelScheduledValuesAutomationEvent = function isCancelScheduledValuesAutomationEvent(automationEvent) {
      return automationEvent.type === "cancelScheduledValues";
    };
    var getEventTime = function getEventTime(automationEvent) {
      if (isCancelAndHoldAutomationEvent(automationEvent) || isCancelScheduledValuesAutomationEvent(automationEvent)) {
        return automationEvent.cancelTime;
      }
      if (isExponentialRampToValueAutomationEvent(automationEvent) || isLinearRampToValueAutomationEvent(automationEvent)) {
        return automationEvent.endTime;
      }
      return automationEvent.startTime;
    };
    var getExponentialRampValueAtTime = function getExponentialRampValueAtTime(time, startTime, valueAtStartTime, _ref) {
      var { endTime, value } = _ref;
      if (valueAtStartTime === value) {
        return value;
      }
      if (0 < valueAtStartTime && 0 < value || valueAtStartTime < 0 && value < 0) {
        return valueAtStartTime * Math.pow(value / valueAtStartTime, (time - startTime) / (endTime - startTime));
      }
      return time < endTime ? valueAtStartTime : value;
    };
    var getLinearRampValueAtTime = function getLinearRampValueAtTime(time, startTime, valueAtStartTime, _ref) {
      var { endTime, value } = _ref;
      return valueAtStartTime + (time - startTime) / (endTime - startTime) * (value - valueAtStartTime);
    };
    var interpolateValue = function interpolateValue(values, theoreticIndex) {
      var lowerIndex = Math.floor(theoreticIndex);
      if (lowerIndex === theoreticIndex) {
        return values[lowerIndex];
      }
      var upperIndex = Math.ceil(theoreticIndex);
      return (1 - (theoreticIndex - lowerIndex)) * values[lowerIndex] + (1 - (upperIndex - theoreticIndex)) * values[upperIndex];
    };
    var getValueCurveValueAtTime = function getValueCurveValueAtTime(time, _ref) {
      var { duration, startTime, values } = _ref;
      var theoreticIndex = (time - startTime) / duration * (values.length - 1);
      return interpolateValue(values, theoreticIndex);
    };
    var truncateValueCurve = function truncateValueCurve(values, originalDuration, targetDuration) {
      var length = values.length;
      var truncatedLength = Math.max(1, Math.floor(targetDuration / originalDuration * length)) + 1;
      var truncatedValues = values instanceof Float32Array ? new Float32Array(truncatedLength) : values.slice(0, truncatedLength);
      for (var i = 0;i < truncatedLength; i += 1) {
        var time = i / (truncatedLength - 1) * targetDuration;
        var theoreticIndex = time / originalDuration * (length - 1);
        truncatedValues[i] = interpolateValue(values, theoreticIndex);
      }
      return truncatedValues;
    };
    var isSetTargetAutomationEvent = function isSetTargetAutomationEvent(automationEvent) {
      return automationEvent.type === "setTarget";
    };
    var AutomationEventList = /* @__PURE__ */ function() {
      function AutomationEventList(defaultValue) {
        _classCallCheck(this, AutomationEventList);
        this._automationEvents = [];
        this._currenTime = 0;
        this._defaultValue = defaultValue;
      }
      return _createClass(AutomationEventList, [{
        key: Symbol.iterator,
        value: function value() {
          return this._automationEvents[Symbol.iterator]();
        }
      }, {
        key: "add",
        value: function add(automationEvent) {
          var eventTime = getEventTime(automationEvent);
          if (isCancelAndHoldAutomationEvent(automationEvent) || isCancelScheduledValuesAutomationEvent(automationEvent)) {
            var index = this._automationEvents.findIndex(function(currentAutomationEvent) {
              if (isCancelScheduledValuesAutomationEvent(automationEvent) && isSetValueCurveAutomationEvent(currentAutomationEvent)) {
                return currentAutomationEvent.startTime + currentAutomationEvent.duration >= eventTime;
              }
              return getEventTime(currentAutomationEvent) >= eventTime;
            });
            var removedAutomationEvent = this._automationEvents[index];
            if (index !== -1) {
              this._automationEvents = this._automationEvents.slice(0, index);
            }
            if (isCancelAndHoldAutomationEvent(automationEvent)) {
              var lastAutomationEvent = this._automationEvents[this._automationEvents.length - 1];
              if (removedAutomationEvent !== undefined && isAnyRampToValueAutomationEvent(removedAutomationEvent)) {
                if (lastAutomationEvent !== undefined && isSetTargetAutomationEvent(lastAutomationEvent)) {
                  throw new Error("The internal list is malformed.");
                }
                var startTime = lastAutomationEvent === undefined ? removedAutomationEvent.insertTime : isSetValueCurveAutomationEvent(lastAutomationEvent) ? lastAutomationEvent.startTime + lastAutomationEvent.duration : getEventTime(lastAutomationEvent);
                var startValue = lastAutomationEvent === undefined ? this._defaultValue : isSetValueCurveAutomationEvent(lastAutomationEvent) ? lastAutomationEvent.values[lastAutomationEvent.values.length - 1] : lastAutomationEvent.value;
                var value = isExponentialRampToValueAutomationEvent(removedAutomationEvent) ? getExponentialRampValueAtTime(eventTime, startTime, startValue, removedAutomationEvent) : getLinearRampValueAtTime(eventTime, startTime, startValue, removedAutomationEvent);
                var truncatedAutomationEvent = isExponentialRampToValueAutomationEvent(removedAutomationEvent) ? createExtendedExponentialRampToValueAutomationEvent(value, eventTime, this._currenTime) : createExtendedLinearRampToValueAutomationEvent(value, eventTime, this._currenTime);
                this._automationEvents.push(truncatedAutomationEvent);
              }
              if (lastAutomationEvent !== undefined && isSetTargetAutomationEvent(lastAutomationEvent)) {
                this._automationEvents.push(createSetValueAutomationEvent(this.getValue(eventTime), eventTime));
              }
              if (lastAutomationEvent !== undefined && isSetValueCurveAutomationEvent(lastAutomationEvent) && lastAutomationEvent.startTime + lastAutomationEvent.duration > eventTime) {
                var duration = eventTime - lastAutomationEvent.startTime;
                this._automationEvents[this._automationEvents.length - 1] = createSetValueCurveAutomationEvent(truncateValueCurve(lastAutomationEvent.values, lastAutomationEvent.duration, duration), lastAutomationEvent.startTime, duration);
              }
            }
          } else {
            var _index = this._automationEvents.findIndex(function(currentAutomationEvent) {
              return getEventTime(currentAutomationEvent) > eventTime;
            });
            var previousAutomationEvent = _index === -1 ? this._automationEvents[this._automationEvents.length - 1] : this._automationEvents[_index - 1];
            if (previousAutomationEvent !== undefined && isSetValueCurveAutomationEvent(previousAutomationEvent) && getEventTime(previousAutomationEvent) + previousAutomationEvent.duration > eventTime) {
              return false;
            }
            var persistentAutomationEvent = isExponentialRampToValueAutomationEvent(automationEvent) ? createExtendedExponentialRampToValueAutomationEvent(automationEvent.value, automationEvent.endTime, this._currenTime) : isLinearRampToValueAutomationEvent(automationEvent) ? createExtendedLinearRampToValueAutomationEvent(automationEvent.value, eventTime, this._currenTime) : automationEvent;
            if (_index === -1) {
              this._automationEvents.push(persistentAutomationEvent);
            } else {
              if (isSetValueCurveAutomationEvent(automationEvent) && eventTime + automationEvent.duration > getEventTime(this._automationEvents[_index])) {
                return false;
              }
              this._automationEvents.splice(_index, 0, persistentAutomationEvent);
            }
          }
          return true;
        }
      }, {
        key: "flush",
        value: function flush(time) {
          var index = this._automationEvents.findIndex(function(currentAutomationEvent) {
            return getEventTime(currentAutomationEvent) > time;
          });
          if (index > 1) {
            var remainingAutomationEvents = this._automationEvents.slice(index - 1);
            var firstRemainingAutomationEvent = remainingAutomationEvents[0];
            if (isSetTargetAutomationEvent(firstRemainingAutomationEvent)) {
              remainingAutomationEvents.unshift(createSetValueAutomationEvent(_getValueOfAutomationEventAtIndexAtTime(this._automationEvents, index - 2, firstRemainingAutomationEvent.startTime, this._defaultValue), firstRemainingAutomationEvent.startTime));
            }
            this._automationEvents = remainingAutomationEvents;
          }
        }
      }, {
        key: "getValue",
        value: function getValue(time) {
          if (this._automationEvents.length === 0) {
            return this._defaultValue;
          }
          var indexOfNextEvent = this._automationEvents.findIndex(function(automationEvent) {
            return getEventTime(automationEvent) > time;
          });
          var nextAutomationEvent = this._automationEvents[indexOfNextEvent];
          var indexOfCurrentEvent = (indexOfNextEvent === -1 ? this._automationEvents.length : indexOfNextEvent) - 1;
          var currentAutomationEvent = this._automationEvents[indexOfCurrentEvent];
          if (currentAutomationEvent !== undefined && isSetTargetAutomationEvent(currentAutomationEvent) && (nextAutomationEvent === undefined || !isAnyRampToValueAutomationEvent(nextAutomationEvent) || nextAutomationEvent.insertTime > time)) {
            return getTargetValueAtTime(time, _getValueOfAutomationEventAtIndexAtTime(this._automationEvents, indexOfCurrentEvent - 1, currentAutomationEvent.startTime, this._defaultValue), currentAutomationEvent);
          }
          if (currentAutomationEvent !== undefined && isSetValueAutomationEvent(currentAutomationEvent) && (nextAutomationEvent === undefined || !isAnyRampToValueAutomationEvent(nextAutomationEvent))) {
            return currentAutomationEvent.value;
          }
          if (currentAutomationEvent !== undefined && isSetValueCurveAutomationEvent(currentAutomationEvent) && (nextAutomationEvent === undefined || !isAnyRampToValueAutomationEvent(nextAutomationEvent) || currentAutomationEvent.startTime + currentAutomationEvent.duration > time)) {
            if (time < currentAutomationEvent.startTime + currentAutomationEvent.duration) {
              return getValueCurveValueAtTime(time, currentAutomationEvent);
            }
            return currentAutomationEvent.values[currentAutomationEvent.values.length - 1];
          }
          if (currentAutomationEvent !== undefined && isAnyRampToValueAutomationEvent(currentAutomationEvent) && (nextAutomationEvent === undefined || !isAnyRampToValueAutomationEvent(nextAutomationEvent))) {
            return currentAutomationEvent.value;
          }
          if (nextAutomationEvent !== undefined && isExponentialRampToValueAutomationEvent(nextAutomationEvent)) {
            var _getEndTimeAndValueOf = getEndTimeAndValueOfPreviousAutomationEvent(this._automationEvents, indexOfCurrentEvent, currentAutomationEvent, nextAutomationEvent, this._defaultValue), _getEndTimeAndValueOf2 = _slicedToArray(_getEndTimeAndValueOf, 2), startTime = _getEndTimeAndValueOf2[0], value = _getEndTimeAndValueOf2[1];
            return getExponentialRampValueAtTime(time, startTime, value, nextAutomationEvent);
          }
          if (nextAutomationEvent !== undefined && isLinearRampToValueAutomationEvent(nextAutomationEvent)) {
            var _getEndTimeAndValueOf3 = getEndTimeAndValueOfPreviousAutomationEvent(this._automationEvents, indexOfCurrentEvent, currentAutomationEvent, nextAutomationEvent, this._defaultValue), _getEndTimeAndValueOf4 = _slicedToArray(_getEndTimeAndValueOf3, 2), _startTime = _getEndTimeAndValueOf4[0], _value = _getEndTimeAndValueOf4[1];
            return getLinearRampValueAtTime(time, _startTime, _value, nextAutomationEvent);
          }
          return this._defaultValue;
        }
      }]);
    }();
    var createCancelAndHoldAutomationEvent = function createCancelAndHoldAutomationEvent(cancelTime) {
      return {
        cancelTime,
        type: "cancelAndHold"
      };
    };
    var createCancelScheduledValuesAutomationEvent = function createCancelScheduledValuesAutomationEvent(cancelTime) {
      return {
        cancelTime,
        type: "cancelScheduledValues"
      };
    };
    var createExponentialRampToValueAutomationEvent = function createExponentialRampToValueAutomationEvent(value, endTime) {
      return {
        endTime,
        type: "exponentialRampToValue",
        value
      };
    };
    var createLinearRampToValueAutomationEvent = function createLinearRampToValueAutomationEvent(value, endTime) {
      return {
        endTime,
        type: "linearRampToValue",
        value
      };
    };
    var createSetTargetAutomationEvent = function createSetTargetAutomationEvent(target, startTime, timeConstant) {
      return {
        startTime,
        target,
        timeConstant,
        type: "setTarget"
      };
    };
    exports2.AutomationEventList = AutomationEventList;
    exports2.createCancelAndHoldAutomationEvent = createCancelAndHoldAutomationEvent;
    exports2.createCancelScheduledValuesAutomationEvent = createCancelScheduledValuesAutomationEvent;
    exports2.createExponentialRampToValueAutomationEvent = createExponentialRampToValueAutomationEvent;
    exports2.createLinearRampToValueAutomationEvent = createLinearRampToValueAutomationEvent;
    exports2.createSetTargetAutomationEvent = createSetTargetAutomationEvent;
    exports2.createSetValueAutomationEvent = createSetValueAutomationEvent;
    exports2.createSetValueCurveAutomationEvent = createSetValueCurveAutomationEvent;
  });
});

// vendor/web-audio-core/host.mjs
async function decodeAudioData() {
  throw new Error("The audio host must supply decodeAudioData");
}
function evaluateWorkletModule(code, scope) {
  new Function("_s", `with(_s){return (function(){"use strict";
` + code + `
}).call(undefined)}`)(scope);
}
async function readWorkletModule() {
  throw new Error("The audio host must supply worklet module loading");
}

// vendor/web-audio-core/node_modules/web-audio-api/src/constants.js
var BLOCK_SIZE = 128;
var fpCeil = (v) => {
  let r = Math.round(v);
  return Math.abs(v - r) < 0.00000001 ? r : Math.ceil(v);
};

// vendor/web-audio-core/node_modules/web-audio-api/src/errors.js
var _DOMException = globalThis.DOMException;
var DOMErr = _DOMException ? (msg, name) => new _DOMException(msg, name) : (msg, name) => {
  let e = new Error(msg);
  e.name = name;
  return e;
};

// vendor/web-audio-core/node_modules/web-audio-api/src/BaseAudioContext.js
init_audio_buffer();

// vendor/web-audio-core/node_modules/web-audio-api/src/mathUtils.js
var fixNANs = (x) => Number.isFinite(x) ? x : 0;
var rad2deg = (r) => r * 180 / Math.PI;
var clampTo = (value, min, max) => Math.min(Math.max(min, value), max);

// vendor/web-audio-core/node_modules/web-audio-api/src/FloatPoint3D.js
class FloatPoint3D {
  constructor(x, y, z) {
    this.x = x || 0;
    this.y = y || 0;
    this.z = z || 0;
  }
  isZero() {
    return !this.x && !this.y && !this.z;
  }
  normalize() {
    const tempNorm = this.norm();
    if (tempNorm) {
      this.x /= tempNorm;
      this.y /= tempNorm;
      this.z /= tempNorm;
    }
  }
  dot(a) {
    return this.x * a.x + this.y * a.y + this.z * a.z;
  }
  norm() {
    return Math.sqrt(this.dot(this));
  }
  distanceTo(a) {
    let dx = this.x - a.x, dy = this.y - a.y, dz = this.z - a.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  setFrom(a) {
    this.x = a.x;
    this.y = a.y;
    this.z = a.z;
    return this;
  }
  set(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }
  subFrom(a) {
    this.x -= a.x;
    this.y -= a.y;
    this.z -= a.z;
    return this;
  }
  crossInto(b, out) {
    out.x = this.y * b.z - this.z * b.y;
    out.y = this.z * b.x - this.x * b.z;
    out.z = this.x * b.y - this.y * b.x;
    return out;
  }
  mulSelf(k) {
    this.x *= k;
    this.y *= k;
    this.z *= k;
    return this;
  }
  angleBetween(y) {
    const xNorm = this.norm();
    const yNorm = y.norm();
    if (xNorm && yNorm) {
      const cosAngle = this.dot(y) / (xNorm * yNorm);
      return Math.acos(clampTo(cosAngle, -1, 1));
    }
    return 0;
  }
}
var FloatPoint3D_default = FloatPoint3D;

// vendor/web-audio-core/node_modules/web-audio-api/src/Emitter.js
class Emitter extends EventTarget {
  #events = new Map;
  addEventListener(type, fn) {
    if (!fn)
      return;
    let s = this.#events.get(type);
    if (!s)
      this.#events.set(type, s = new Set);
    s.add(fn);
  }
  removeEventListener(type, fn) {
    const listeners = this.#events.get(type);
    if (listeners)
      listeners.delete(fn);
  }
  dispatchEvent(event) {
    let s = this.#events.get(event.type);
    if (s)
      for (let fn of s)
        fn.call(this, event);
    return true;
  }
  on(type, fn) {
    this.addEventListener(type, fn);
  }
  off(type, fn) {
    this.removeEventListener(type, fn);
  }
  once(type, fn) {
    let w = (e) => {
      fn(e);
      this.off(type, w);
    };
    this.on(type, w);
  }
  emit(type, detail) {
    let e = new Event(type);
    if (detail !== undefined)
      e.detail = detail;
    this.dispatchEvent(e);
  }
  listenerCount(type) {
    return this.#events.get(type)?.size || 0;
  }
  removeAllListeners(type) {
    if (type)
      this.#events.delete(type);
    else
      this.#events.clear();
  }
}

// vendor/web-audio-core/node_modules/web-audio-api/src/DspObject.js
class DspObject extends Emitter {
  #context;
  get context() {
    return this.#context;
  }
  constructor(context) {
    super();
    this.#context = context;
    this._scheduled = [];
  }
  _tick() {
    if (!this._scheduled.length)
      return;
    let event = this._scheduled.shift();
    let eventsSameTime, eventsToExecute = [];
    let previousTime;
    while (event?.time <= this.context.currentTime) {
      previousTime = event.time;
      eventsSameTime = [];
      while (event?.time === previousTime) {
        if (eventsSameTime.every((other) => event.type !== other.type))
          eventsSameTime.push(event);
        event = this._scheduled.shift();
      }
      eventsToExecute.push(...eventsSameTime);
    }
    if (event)
      this._scheduled.unshift(event);
    while (event = eventsToExecute.pop())
      event.func?.();
  }
  _schedule(type, time, func, args) {
    let event = { time, func, type };
    if (args)
      event.args = args;
    let ind = this._scheduled.findIndex((e) => e.time >= time);
    if (ind < 0)
      ind = this._scheduled.length;
    this._scheduled.splice(ind, 0, event);
  }
  _unscheduleTypes(types) {
    this._scheduled = this._scheduled.filter((event) => !types.includes(event.type));
  }
}
var DspObject_default = DspObject;

// vendor/web-audio-core/node_modules/web-audio-api/src/audioports.js
init_audio_buffer();

// vendor/web-audio-core/node_modules/web-audio-api/src/ChannelMixing.js
var SQRT1_2 = Math.fround(Math.SQRT1_2);
var SPEAKER_MIX = {};

class ChannelMixing {
  constructor(numberOfChannels, computedNumberOfChannels, channelInterpretation) {
    this.numberOfChannels = numberOfChannels;
    this.computedNumberOfChannels = computedNumberOfChannels;
    if (numberOfChannels === computedNumberOfChannels) {
      this._process = this.identityProcess;
    } else if (channelInterpretation === "speakers") {
      let key = numberOfChannels * 10 + computedNumberOfChannels;
      this._process = SPEAKER_MIX[key] || (numberOfChannels < computedNumberOfChannels ? this.discreteUpMix : this.discreteDownMix);
    } else {
      this._process = numberOfChannels < computedNumberOfChannels ? this.discreteUpMix : this.discreteDownMix;
    }
  }
  identityProcess(inBuffer, outBuffer) {
    for (let ch = 0;ch < this.computedNumberOfChannels; ch++) {
      let inp = inBuffer.getChannelData(ch), out = outBuffer.getChannelData(ch);
      for (let i = 0;i < BLOCK_SIZE; i++)
        out[i] += inp[i];
    }
  }
  discreteUpMix(inBuffer, outBuffer) {
    for (let ch = 0;ch < this.numberOfChannels; ch++) {
      let inp = inBuffer.getChannelData(ch), out = outBuffer.getChannelData(ch);
      for (let i = 0;i < BLOCK_SIZE; i++)
        out[i] += inp[i];
    }
  }
  discreteDownMix(inBuffer, outBuffer) {
    for (let ch = 0;ch < this.computedNumberOfChannels; ch++) {
      let inp = inBuffer.getChannelData(ch), out = outBuffer.getChannelData(ch);
      for (let i = 0;i < BLOCK_SIZE; i++)
        out[i] += inp[i];
    }
  }
  process(inBuffer, outBuffer) {
    this._process(inBuffer, outBuffer);
    return outBuffer;
  }
}
SPEAKER_MIX[12] = function(inBuffer, outBuffer) {
  let inp = inBuffer.getChannelData(0);
  let outL = outBuffer.getChannelData(0), outR = outBuffer.getChannelData(1);
  for (let i = 0;i < BLOCK_SIZE; i++) {
    outL[i] += inp[i];
    outR[i] += inp[i];
  }
};
SPEAKER_MIX[14] = function(inBuffer, outBuffer) {
  let inp = inBuffer.getChannelData(0);
  let outL = outBuffer.getChannelData(0), outR = outBuffer.getChannelData(1);
  for (let i = 0;i < BLOCK_SIZE; i++) {
    outL[i] += inp[i];
    outR[i] += inp[i];
  }
};
SPEAKER_MIX[16] = function(inBuffer, outBuffer) {
  let inp = inBuffer.getChannelData(0), outC = outBuffer.getChannelData(2);
  for (let i = 0;i < BLOCK_SIZE; i++)
    outC[i] += inp[i];
};
SPEAKER_MIX[24] = function(inBuffer, outBuffer) {
  let L = inBuffer.getChannelData(0), R = inBuffer.getChannelData(1);
  let oL = outBuffer.getChannelData(0), oR = outBuffer.getChannelData(1);
  for (let i = 0;i < BLOCK_SIZE; i++) {
    oL[i] += L[i];
    oR[i] += R[i];
  }
};
SPEAKER_MIX[26] = function(inBuffer, outBuffer) {
  let L = inBuffer.getChannelData(0), R = inBuffer.getChannelData(1);
  let oL = outBuffer.getChannelData(0), oR = outBuffer.getChannelData(1);
  for (let i = 0;i < BLOCK_SIZE; i++) {
    oL[i] += L[i];
    oR[i] += R[i];
  }
};
SPEAKER_MIX[46] = function(inBuffer, outBuffer) {
  let L = inBuffer.getChannelData(0), R = inBuffer.getChannelData(1);
  let SL = inBuffer.getChannelData(2), SR = inBuffer.getChannelData(3);
  let oL = outBuffer.getChannelData(0), oR = outBuffer.getChannelData(1);
  let oSL = outBuffer.getChannelData(4), oSR = outBuffer.getChannelData(5);
  for (let i = 0;i < BLOCK_SIZE; i++) {
    oL[i] += L[i];
    oR[i] += R[i];
    oSL[i] += SL[i];
    oSR[i] += SR[i];
  }
};
SPEAKER_MIX[21] = function(inBuffer, outBuffer) {
  let L = inBuffer.getChannelData(0), R = inBuffer.getChannelData(1);
  let out = outBuffer.getChannelData(0);
  for (let i = 0;i < BLOCK_SIZE; i++)
    out[i] += 0.5 * (L[i] + R[i]);
};
SPEAKER_MIX[41] = function(inBuffer, outBuffer) {
  let L = inBuffer.getChannelData(0), R = inBuffer.getChannelData(1);
  let SL = inBuffer.getChannelData(2), SR = inBuffer.getChannelData(3);
  let out = outBuffer.getChannelData(0);
  for (let i = 0;i < BLOCK_SIZE; i++)
    out[i] += 0.25 * (L[i] + R[i] + SL[i] + SR[i]);
};
SPEAKER_MIX[42] = function(inBuffer, outBuffer) {
  let L = inBuffer.getChannelData(0), R = inBuffer.getChannelData(1);
  let SL = inBuffer.getChannelData(2), SR = inBuffer.getChannelData(3);
  let oL = outBuffer.getChannelData(0), oR = outBuffer.getChannelData(1);
  for (let i = 0;i < BLOCK_SIZE; i++) {
    oL[i] += 0.5 * (L[i] + SL[i]);
    oR[i] += 0.5 * (R[i] + SR[i]);
  }
};
SPEAKER_MIX[61] = function(inBuffer, outBuffer) {
  let L = inBuffer.getChannelData(0), R = inBuffer.getChannelData(1);
  let C = inBuffer.getChannelData(2), SL = inBuffer.getChannelData(4), SR = inBuffer.getChannelData(5);
  let out = outBuffer.getChannelData(0);
  for (let i = 0;i < BLOCK_SIZE; i++)
    out[i] += SQRT1_2 * (L[i] + R[i]) + C[i] + 0.5 * (SL[i] + SR[i]);
};
SPEAKER_MIX[62] = function(inBuffer, outBuffer) {
  let L = inBuffer.getChannelData(0), R = inBuffer.getChannelData(1);
  let C = inBuffer.getChannelData(2), SL = inBuffer.getChannelData(4), SR = inBuffer.getChannelData(5);
  let oL = outBuffer.getChannelData(0), oR = outBuffer.getChannelData(1);
  for (let i = 0;i < BLOCK_SIZE; i++) {
    oL[i] += L[i] + SQRT1_2 * (C[i] + SL[i]);
    oR[i] += R[i] + SQRT1_2 * (C[i] + SR[i]);
  }
};
SPEAKER_MIX[64] = function(inBuffer, outBuffer) {
  let L = inBuffer.getChannelData(0), R = inBuffer.getChannelData(1);
  let C = inBuffer.getChannelData(2), SL = inBuffer.getChannelData(4), SR = inBuffer.getChannelData(5);
  let oL = outBuffer.getChannelData(0), oR = outBuffer.getChannelData(1);
  let oSL = outBuffer.getChannelData(2), oSR = outBuffer.getChannelData(3);
  for (let i = 0;i < BLOCK_SIZE; i++) {
    oL[i] += L[i] + SQRT1_2 * C[i];
    oR[i] += R[i] + SQRT1_2 * C[i];
    oSL[i] += SL[i];
    oSR[i] += SR[i];
  }
};
var ChannelMixing_default = ChannelMixing;

// vendor/web-audio-core/node_modules/web-audio-api/src/audioports.js
class AudioPort extends Emitter {
  constructor(context, node, id) {
    super();
    this.connections = [];
    this.node = node;
    this.id = id;
    this.context = context;
  }
  connect(otherPort) {
    if (this.connections.includes(otherPort))
      return false;
    this.connections.push(otherPort);
    otherPort.connect(this);
    this.emit("connection");
    return true;
  }
  disconnect(otherPort) {
    let idx = this.connections.indexOf(otherPort);
    if (idx === -1)
      return false;
    this.connections.splice(idx, 1);
    otherPort.disconnect(this);
    this.emit("disconnection");
    return true;
  }
  [Symbol.dispose]() {
    this.connections.slice(0).forEach((port) => this.disconnect(port));
    this.removeAllListeners();
  }
}

class AudioInput extends AudioPort {
  constructor(context, node, id) {
    super(context, node, id);
    this.computedNumberOfChannels = null;
    this.on("connection", () => {
      this.computedNumberOfChannels = null;
      this._mixCache = null;
    });
    this.on("disconnection", () => {
      this.computedNumberOfChannels = null;
      this._mixCache = null;
    });
    this._chHandlers = new WeakMap;
  }
  get sources() {
    return this.connections;
  }
  connect(source) {
    if (this.connections.includes(source))
      return false;
    let handler = () => {
      this.computedNumberOfChannels = null;
    };
    this._chHandlers.set(source, handler);
    source.on("_numberOfChannels", handler);
    super.connect(source);
    this.node._wake?.();
  }
  disconnect(source) {
    let handler = this._chHandlers.get(source);
    if (handler) {
      source.off("_numberOfChannels", handler);
      this._chHandlers.delete(source);
    }
    super.disconnect(source);
  }
  _tick() {
    let connections = this.connections;
    let count = connections.length;
    let sources = this._srcScratch || (this._srcScratch = []);
    sources.length = count;
    for (let i = 0;i < count; i++)
      sources[i] = connections[i];
    let ctx = this.context;
    let blockEnd = ctx._frame != null ? (ctx._frame + BLOCK_SIZE) / ctx.sampleRate : ctx.currentTime + BLOCK_SIZE / ctx.sampleRate;
    let silent = this._silentBuf || (this._silentBuf = Object.assign(new AudioBuffer2(1, BLOCK_SIZE, ctx.sampleRate), { _silent: true }));
    let inBuffers = this._bufScratch || (this._bufScratch = []);
    inBuffers.length = count;
    for (let i = 0;i < count; i++)
      inBuffers[i] = sources[i]._horizon(blockEnd) > blockEnd ? silent : sources[i]._tick();
    if (this.computedNumberOfChannels === null) {
      let maxUp = 0;
      for (let i = 0;i < count; i++)
        maxUp = Math.max(maxUp, inBuffers[i].numberOfChannels);
      this._computeNumberOfChannels(maxUp);
    }
    if (inBuffers.length === 1 && !this._useFloat64 && inBuffers[0].numberOfChannels === this.computedNumberOfChannels) {
      return inBuffers[0];
    }
    if (!this._mixBuf || this._mixBuf.numberOfChannels !== this.computedNumberOfChannels) {
      this._mixBuf = new AudioBuffer2(this.computedNumberOfChannels, BLOCK_SIZE, this.context.sampleRate);
      this._mixBuf._silent = true;
      if (this._useFloat64) {
        for (let ch = 0;ch < this.computedNumberOfChannels; ch++)
          this._mixBuf._channels[ch] = new Float64Array(BLOCK_SIZE);
      }
    } else if (!this._mixBuf._silent) {
      for (let ch = 0;ch < this._mixBuf.numberOfChannels; ch++)
        this._mixBuf.getChannelData(ch).fill(0);
    }
    let interp = this.node.channelInterpretation;
    let outCh = this.computedNumberOfChannels;
    let mixed = false;
    for (let inBuffer of inBuffers) {
      if (inBuffer._silent)
        continue;
      mixed = true;
      let inCh = inBuffer.numberOfChannels;
      let key = inCh << 16 | outCh << 8 | (interp === "speakers" ? 0 : 1);
      let mix = this._mixCache?.get(key);
      if (!mix) {
        mix = new ChannelMixing_default(inCh, outCh, interp);
        if (!this._mixCache)
          this._mixCache = new Map;
        this._mixCache.set(key, mix);
      }
      mix.process(inBuffer, this._mixBuf);
    }
    this._mixBuf._silent = !mixed;
    return this._mixBuf;
  }
  _computeNumberOfChannels(maxChannelsUpstream) {
    let countMode = this.node.channelCountMode;
    let channelCount = this.node.channelCount;
    maxChannelsUpstream = maxChannelsUpstream || 1;
    if (countMode === "max")
      this.computedNumberOfChannels = maxChannelsUpstream;
    else if (countMode === "clamped-max")
      this.computedNumberOfChannels = Math.min(maxChannelsUpstream, channelCount);
    else if (countMode === "explicit")
      this.computedNumberOfChannels = channelCount;
    else
      throw new Error("invalid channelCountMode");
  }
}

class AudioOutput extends AudioPort {
  constructor(context, node, id) {
    super(context, node, id);
    this._cachedBlock = { time: -1, buffer: null };
    this._numberOfChannels = null;
    this._ticking = false;
    this._silentUntil = -Infinity;
    this._horizonBusy = false;
  }
  get sinks() {
    return this.connections;
  }
  _horizon(blockEnd) {
    if (this._silentUntil > blockEnd)
      return this._silentUntil;
    let node = this.node;
    if (!node._silentUntil || this._horizonBusy)
      return -Infinity;
    this._horizonBusy = true;
    let horizon = node._silentUntil(blockEnd);
    this._horizonBusy = false;
    if (horizon > blockEnd)
      this._silentUntil = horizon;
    return horizon;
  }
  _tick() {
    let ctx = this.context;
    let cycle = ctx._cycle || (ctx._cycle = { delayCount: 0, withoutDelay: false, detected: false, deferred: null });
    if (this._ticking) {
      if (!cycle.delayCount)
        cycle.withoutDelay = true;
      else
        cycle.detected = true;
      return this._cachedBlock.buffer || new AudioBuffer2(1, BLOCK_SIZE, ctx.sampleRate);
    }
    if (this._cachedBlock.time < ctx.currentTime) {
      this._ticking = true;
      let prevCycleFlag = cycle.withoutDelay;
      cycle.withoutDelay = false;
      let outBuffer = this.node._tickOutput ? this.node._tickOutput(this.id) : this.node._tick();
      let hasCycleWithoutDelay = cycle.withoutDelay;
      cycle.withoutDelay = prevCycleFlag;
      if (hasCycleWithoutDelay) {
        outBuffer = new AudioBuffer2(outBuffer.numberOfChannels, BLOCK_SIZE, this.context.sampleRate);
      }
      if (this._numberOfChannels !== outBuffer.numberOfChannels) {
        this._numberOfChannels = outBuffer.numberOfChannels;
        this.emit("_numberOfChannels");
      }
      this._cachedBlock.time = this.context.currentTime;
      this._cachedBlock.buffer = outBuffer;
      this._ticking = false;
      return outBuffer;
    }
    return this._cachedBlock.buffer;
  }
}

// vendor/web-audio-core/node_modules/web-audio-api/src/AudioParam.js
var import_automation_events = __toESM(require_bundle(), 1);
var _assertTime = (t) => {
  if (typeof t !== "number" || isNaN(t) || t === Infinity || t === -Infinity)
    throw new TypeError("time must be a finite number");
  if (t < 0)
    throw new RangeError("time must be non-negative");
};
var _assertFinite = (v) => {
  if (typeof v !== "number" || !isFinite(v))
    throw new TypeError("value must be a finite number");
};

class AudioParam extends DspObject_default {
  #defaultValue;
  #intrinsicValue;
  #rate;
  #automationEventList;
  #minValue;
  #maxValue;
  #paramVersion = 0;
  #cachedVersion = -1;
  #cachedValue = 0;
  #staticBufferReady = false;
  #tickTime = -1;
  get defaultValue() {
    return this.#defaultValue;
  }
  get minValue() {
    return this.#minValue;
  }
  get maxValue() {
    return this.#maxValue;
  }
  get automationRate() {
    return this.#rate === "a" ? "a-rate" : "k-rate";
  }
  set automationRate(val) {
    if (this._fixedRate)
      throw DOMErr("automationRate is fixed and cannot be changed", "InvalidStateError");
    this.#rate = val === "k-rate" ? "k" : "a";
  }
  get value() {
    let v = this.#intrinsicValue;
    if (this.#tickTime !== this.context.currentTime && !this._input.sources.length && this.#automationEventList._automationEvents.length)
      v = this.#automationEventList.getValue(this.context.currentTime);
    v = Math.min(this.#maxValue, Math.max(this.#minValue, v));
    return Math.fround(v);
  }
  set value(newVal) {
    let t = this.context.currentTime;
    this._assertNotInCurve(t);
    this.#intrinsicValue = newVal;
    this.#automationEventList.add(import_automation_events.createSetValueAutomationEvent(newVal, t));
    this.#paramVersion++;
  }
  _assertNotInCurve(time) {
    for (let e of this.#automationEventList) {
      if (e.type === "setValueCurve") {
        let eEnd = e.startTime + e.duration;
        if (time >= e.startTime && time < eEnd)
          throw DOMErr("Cannot set value during a setValueCurve", "NotSupportedError");
      }
    }
  }
  constructor(context, defaultValue, rate, minValue, maxValue) {
    super(context);
    if (typeof defaultValue !== "number")
      throw new Error("defaultValue must be a number");
    this.#rate = rate || "k";
    this.#minValue = minValue ?? -340282346638528860000000000000000000000;
    this.#maxValue = maxValue ?? 340282346638528860000000000000000000000;
    if (this.#rate !== "a" && this.#rate !== "k")
      throw new Error("invalid rate, must be a or k");
    this.#defaultValue = defaultValue;
    this.#intrinsicValue = defaultValue;
    this.#automationEventList = new import_automation_events.AutomationEventList(defaultValue);
    this.channelInterpretation = "discrete";
    this.channelCount = 1;
    this.channelCountMode = "explicit";
    this._input = new AudioInput(this.context, this, 0);
    this._input._useFloat64 = true;
    this._outBuf = new Float64Array(BLOCK_SIZE);
  }
  setValueAtTime(value, startTime) {
    _assertFinite(value);
    _assertTime(startTime);
    startTime = Math.max(startTime, this.context.currentTime);
    this._assertNotInCurve(startTime);
    this.#automationEventList.add(import_automation_events.createSetValueAutomationEvent(value, startTime));
    this.#paramVersion++;
    return this;
  }
  linearRampToValueAtTime(value, endTime) {
    _assertFinite(value);
    _assertTime(endTime);
    endTime = Math.max(endTime, this.context.currentTime);
    this._assertNotInCurve(endTime);
    this.#automationEventList.add(import_automation_events.createLinearRampToValueAutomationEvent(value, endTime));
    this.#paramVersion++;
    return this;
  }
  exponentialRampToValueAtTime(value, endTime) {
    _assertFinite(value);
    _assertTime(endTime);
    if (Math.fround(value) === 0)
      throw new RangeError("exponentialRamp target value must be non-zero");
    endTime = Math.max(endTime, this.context.currentTime);
    this._assertNotInCurve(endTime);
    this.#automationEventList.add(import_automation_events.createExponentialRampToValueAutomationEvent(value, endTime));
    this.#paramVersion++;
    return this;
  }
  setTargetAtTime(target, startTime, timeConstant) {
    _assertFinite(target);
    _assertTime(startTime);
    _assertFinite(timeConstant);
    if (timeConstant < 0)
      throw new RangeError("timeConstant must be non-negative");
    startTime = Math.max(startTime, this.context.currentTime);
    this._assertNotInCurve(startTime);
    this.#automationEventList.add(import_automation_events.createSetTargetAutomationEvent(target, startTime, timeConstant));
    this.#paramVersion++;
    return this;
  }
  setValueCurveAtTime(values, startTime, duration) {
    _assertTime(startTime);
    _assertFinite(duration);
    if (duration <= 0)
      throw new RangeError("duration must be strictly positive");
    if (!values || values.length < 2)
      throw DOMErr("setValueCurve requires at least 2 values", "InvalidStateError");
    for (let i = 0;i < values.length; i++)
      _assertFinite(values[i]);
    startTime = Math.max(startTime, this.context.currentTime);
    let endTime = startTime + duration;
    for (let e of this.#automationEventList) {
      let eTime = e.startTime ?? e.endTime;
      if (e.type === "setValueCurve") {
        let eEnd = e.startTime + e.duration;
        if (startTime < eEnd && endTime > e.startTime)
          throw DOMErr("setValueCurveAtTime overlaps an existing setValueCurve", "NotSupportedError");
      } else {
        if (eTime > startTime && eTime < endTime)
          throw DOMErr("setValueCurveAtTime overlaps an existing event", "NotSupportedError");
      }
    }
    if (ArrayBuffer.isView(values))
      values = Array.from(values);
    this.#automationEventList.add(import_automation_events.createSetValueCurveAutomationEvent(values, startTime, duration));
    this.#paramVersion++;
    return this;
  }
  _tick() {
    super._tick();
    this._dsp(this._outBuf);
    this.#tickTime = this.context.currentTime;
    return this._outBuf;
  }
  _dsp(array) {
    let hasInput = this._input.sources.length > 0;
    if (!hasInput && this.#cachedVersion === this.#paramVersion && !this.#automationEventList._automationEvents.length) {
      if (array !== this._outBuf || !this.#staticBufferReady)
        array.fill(this.#cachedValue);
      this.#staticBufferReady = array === this._outBuf;
      this.#intrinsicValue = this.#cachedValue;
      return;
    }
    this.#staticBufferReady = false;
    let sr = this.context.sampleRate;
    let f0 = this.context._frame ?? Math.round(this.context.currentTime * sr);
    if (this.#rate === "a") {
      if (hasInput) {
        let inputBuf = this._input._tick();
        let ch0 = inputBuf.getChannelData(0);
        for (let i = 0;i < BLOCK_SIZE; i++)
          array[i] = this.#automationEventList.getValue((f0 + i) / sr) + ch0[i];
        let def = this.#defaultValue;
        for (let i = 0;i < BLOCK_SIZE; i++)
          if (isNaN(array[i]))
            array[i] = def;
      } else {
        let v0 = this.#automationEventList.getValue(f0 / sr);
        let v1 = this.#automationEventList.getValue((f0 + BLOCK_SIZE - 1) / sr);
        if (v0 === v1) {
          array.fill(v0);
          this.#cachedVersion = this.#paramVersion;
          this.#cachedValue = v0;
        } else {
          this.#cachedVersion = -1;
          for (let i = 0;i < BLOCK_SIZE; i++)
            array[i] = this.#automationEventList.getValue((f0 + i) / sr);
        }
      }
    } else {
      let val = this.#automationEventList.getValue(f0 / sr);
      if (hasInput) {
        let inputBuf = this._input._tick();
        val += inputBuf.getChannelData(0)[0];
        if (isNaN(val))
          val = this.#defaultValue;
      } else if (!this.#automationEventList._automationEvents.length) {
        this.#cachedVersion = this.#paramVersion;
        this.#cachedValue = val;
      }
      array.fill(val);
    }
    this.#intrinsicValue = array[BLOCK_SIZE - 1];
    this.#staticBufferReady = array === this._outBuf && !hasInput && this.#cachedVersion === this.#paramVersion;
  }
  cancelScheduledValues(startTime) {
    _assertTime(startTime);
    this.#automationEventList.add(import_automation_events.createCancelScheduledValuesAutomationEvent(startTime));
    this.#paramVersion++;
    return this;
  }
  cancelAndHoldAtTime(cancelTime) {
    _assertTime(cancelTime);
    this.#automationEventList.add(import_automation_events.createCancelAndHoldAutomationEvent(cancelTime));
    this.#paramVersion++;
    let events = this.#automationEventList._automationEvents;
    let last = events[events.length - 1];
    if (last) {
      if ((last.type === "linearRampToValue" || last.type === "exponentialRampToValue") && last.endTime === cancelTime) {
        last.value = Math.fround(last.value);
      } else if (last.type === "setValue" && last.startTime === cancelTime) {
        last.value = Math.fround(last.value);
      }
    }
    return this;
  }
}
var AudioParam_default = AudioParam;

// vendor/web-audio-core/node_modules/web-audio-api/src/AudioListener.js
class AudioListener {
  #positionX;
  #positionY;
  #positionZ;
  #forwardX;
  #forwardY;
  #forwardZ;
  #upX;
  #upY;
  #upZ;
  get positionX() {
    return this.#positionX;
  }
  get positionY() {
    return this.#positionY;
  }
  get positionZ() {
    return this.#positionZ;
  }
  get forwardX() {
    return this.#forwardX;
  }
  get forwardY() {
    return this.#forwardY;
  }
  get forwardZ() {
    return this.#forwardZ;
  }
  get upX() {
    return this.#upX;
  }
  get upY() {
    return this.#upY;
  }
  get upZ() {
    return this.#upZ;
  }
  #context;
  constructor(context) {
    this.#context = context;
    this._cachedTime = -1;
    this._cached = null;
    this.#positionX = new AudioParam_default(context, 0, "a");
    this.#positionY = new AudioParam_default(context, 0, "a");
    this.#positionZ = new AudioParam_default(context, 0, "a");
    this.#forwardX = new AudioParam_default(context, 0, "a");
    this.#forwardY = new AudioParam_default(context, 0, "a");
    this.#forwardZ = new AudioParam_default(context, -1, "a");
    this.#upX = new AudioParam_default(context, 0, "a");
    this.#upY = new AudioParam_default(context, 1, "a");
    this.#upZ = new AudioParam_default(context, 0, "a");
  }
  get position() {
    return new FloatPoint3D_default(this.#positionX.value, this.#positionY.value, this.#positionZ.value);
  }
  get orientation() {
    return new FloatPoint3D_default(this.#forwardX.value, this.#forwardY.value, this.#forwardZ.value);
  }
  get upVector() {
    return new FloatPoint3D_default(this.#upX.value, this.#upY.value, this.#upZ.value);
  }
  _tick() {
    let t = this.#context.currentTime;
    if (this._cachedTime === t)
      return this._cached;
    this._cachedTime = t;
    let px = this.#positionX._tick();
    let py = this.#positionY._tick();
    let pz = this.#positionZ._tick();
    let fx = this.#forwardX._tick();
    let fy = this.#forwardY._tick();
    let fz = this.#forwardZ._tick();
    let ux = this.#upX._tick();
    let uy = this.#upY._tick();
    let uz = this.#upZ._tick();
    return this._cached = {
      position: new FloatPoint3D_default(px[0], py[0], pz[0]),
      orientation: new FloatPoint3D_default(fx[0], fy[0], fz[0]),
      upVector: new FloatPoint3D_default(ux[0], uy[0], uz[0])
    };
  }
  setPosition(x, y, z) {
    if (!(isFinite(Math.fround(x)) && isFinite(Math.fround(y)) && isFinite(Math.fround(z))))
      throw new TypeError("The provided float value is non-finite.");
    this.#positionX.value = x;
    this.#positionY.value = y;
    this.#positionZ.value = z;
  }
  setOrientation(x, y, z, xUp, yUp, zUp) {
    if (!(isFinite(Math.fround(x)) && isFinite(Math.fround(y)) && isFinite(Math.fround(z)) && isFinite(Math.fround(xUp)) && isFinite(Math.fround(yUp)) && isFinite(Math.fround(zUp))))
      throw new TypeError("The provided float value is non-finite.");
    this.#forwardX.value = x;
    this.#forwardY.value = y;
    this.#forwardZ.value = z;
    this.#upX.value = xUp;
    this.#upY.value = yUp;
    this.#upZ.value = zUp;
  }
}
var AudioListener_default = AudioListener;

// vendor/web-audio-core/node_modules/web-audio-api/src/AudioNode.js
var CHANNEL_COUNT_MODES = ["max", "clamped-max", "explicit"];
var CHANNEL_INTERPRETATIONS = ["speakers", "discrete"];

class AudioNode extends DspObject_default {
  #channelCount;
  get channelCount() {
    return this.#channelCount;
  }
  set channelCount(val) {
    this._validateChannelCount(val);
    if (val < 1 || val > 32)
      throw DOMErr("channelCount must be between 1 and 32", "NotSupportedError");
    this.#channelCount = val;
  }
  #channelCountMode;
  get channelCountMode() {
    return this.#channelCountMode;
  }
  set channelCountMode(val) {
    if (!CHANNEL_COUNT_MODES.includes(val))
      return;
    this._validateChannelCountMode(val);
    this.#channelCountMode = val;
  }
  #channelInterpretation;
  get channelInterpretation() {
    return this.#channelInterpretation;
  }
  set channelInterpretation(val) {
    if (!CHANNEL_INTERPRETATIONS.includes(val))
      return;
    this._validateChannelInterpretation(val);
    this.#channelInterpretation = val;
  }
  #numberOfInputs;
  get numberOfInputs() {
    return this.#numberOfInputs;
  }
  #numberOfOutputs;
  get numberOfOutputs() {
    return this.#numberOfOutputs;
  }
  _wake() {
    for (let output of this._outputs) {
      if (output._silentUntil === -Infinity)
        continue;
      output._silentUntil = -Infinity;
      for (let sink of output.connections)
        sink.node?._wake?.();
    }
  }
  _validateChannelCount(val) {}
  _validateChannelCountMode(val) {}
  _validateChannelInterpretation(val) {}
  static _checkOpts(opts) {
    if (opts !== undefined && opts !== null && typeof opts !== "object")
      throw new TypeError("Options must be an object");
    return opts || {};
  }
  constructor(context, numberOfInputs, numberOfOutputs, channelCount, channelCountMode, channelInterpretation) {
    if (!context || typeof context !== "object" || !("sampleRate" in context))
      throw new TypeError("Expected BaseAudioContext as first argument");
    super(context);
    this.#numberOfInputs = numberOfInputs;
    this.#numberOfOutputs = numberOfOutputs;
    this.#channelCount = channelCount || 2;
    this.#channelCountMode = channelCountMode || "max";
    this.#channelInterpretation = channelInterpretation || "speakers";
    this._inputs = [];
    this._outputs = [];
    for (let i = 0;i < this.numberOfInputs; i++)
      this._inputs.push(new AudioInput(context, this, i));
    for (let i = 0;i < this.numberOfOutputs; i++)
      this._outputs.push(new AudioOutput(context, this, i));
  }
  _applyOpts(opts) {
    if ("channelCount" in opts)
      this.channelCount = opts.channelCount;
    if (opts.channelCountMode !== undefined) {
      if (!CHANNEL_COUNT_MODES.includes(opts.channelCountMode))
        throw new TypeError("Invalid channelCountMode: " + opts.channelCountMode);
      this.channelCountMode = opts.channelCountMode;
    }
    if (opts.channelInterpretation !== undefined) {
      if (!CHANNEL_INTERPRETATIONS.includes(opts.channelInterpretation))
        throw new TypeError("Invalid channelInterpretation: " + opts.channelInterpretation);
      this.channelInterpretation = opts.channelInterpretation;
    }
  }
  connect(destination, output = 0, input = 0) {
    if (!destination)
      throw new TypeError("destination must be an AudioNode or AudioParam");
    if (destination._input && destination.defaultValue !== undefined) {
      if (destination.context && this.context && destination.context !== this.context)
        throw DOMErr("cannot connect nodes from different AudioContexts", "InvalidAccessError");
      if (output >= this.numberOfOutputs)
        throw DOMErr("output index " + output + " out of bounds", "IndexSizeError");
      this._outputs[output].connect(destination._input);
      return;
    }
    if (typeof destination.numberOfInputs === "undefined")
      throw new TypeError("destination must be an AudioNode or AudioParam");
    if (destination.context && this.context && destination.context !== this.context)
      throw DOMErr("cannot connect nodes from different AudioContexts", "InvalidAccessError");
    if (output >= this.numberOfOutputs)
      throw DOMErr("output index " + output + " out of bounds", "IndexSizeError");
    if (input >= destination.numberOfInputs)
      throw DOMErr("input index " + input + " out of bounds", "IndexSizeError");
    this._outputs[output].connect(destination._inputs[input]);
    return destination;
  }
  disconnect(outputOrDest, output, input) {
    if (outputOrDest === undefined) {
      for (let o of this._outputs)
        o.sinks.slice(0).forEach((sink) => o.disconnect(sink));
      return;
    }
    if (typeof outputOrDest === "number") {
      if (outputOrDest >= this.numberOfOutputs || outputOrDest < 0)
        throw DOMErr("output index " + outputOrDest + " out of bounds", "IndexSizeError");
      let o = this._outputs[outputOrDest];
      o.sinks.slice(0).forEach((sink) => o.disconnect(sink));
      return;
    }
    let dest = outputOrDest;
    if (dest._input && dest.defaultValue !== undefined) {
      if (dest.context && this.context && dest.context !== this.context)
        throw DOMErr("cannot disconnect nodes from different AudioContexts", "InvalidAccessError");
      if (output !== undefined) {
        if (output >= this.numberOfOutputs || output < 0)
          throw DOMErr("output index " + output + " out of bounds", "IndexSizeError");
        let o = this._outputs[output];
        if (!o.sinks.includes(dest._input))
          throw DOMErr("not connected to this destination", "InvalidAccessError");
        o.disconnect(dest._input);
      } else {
        let found = false;
        for (let o of this._outputs) {
          if (o.sinks.includes(dest._input)) {
            o.disconnect(dest._input);
            found = true;
          }
        }
        if (!found)
          throw DOMErr("not connected to this destination", "InvalidAccessError");
      }
      return;
    }
    if (dest.context && this.context && dest.context !== this.context)
      throw DOMErr("cannot disconnect nodes from different AudioContexts", "InvalidAccessError");
    if (output !== undefined && (output >= this.numberOfOutputs || output < 0))
      throw DOMErr("output index " + output + " out of bounds", "IndexSizeError");
    if (input !== undefined && (input >= dest.numberOfInputs || input < 0))
      throw DOMErr("input index " + input + " out of bounds", "IndexSizeError");
    if (output !== undefined && input !== undefined) {
      let o = this._outputs[output];
      let target = dest._inputs[input];
      if (!o.sinks.includes(target))
        throw DOMErr("not connected to this destination", "InvalidAccessError");
      o.disconnect(target);
    } else if (output !== undefined) {
      let o = this._outputs[output];
      let found = false;
      for (let inp of dest._inputs) {
        if (o.sinks.includes(inp)) {
          o.disconnect(inp);
          found = true;
        }
      }
      if (!found)
        throw DOMErr("not connected to this destination", "InvalidAccessError");
    } else {
      let found = false;
      for (let o of this._outputs) {
        for (let inp of dest._inputs) {
          if (o.sinks.includes(inp)) {
            o.disconnect(inp);
            found = true;
          }
        }
      }
      if (!found)
        throw DOMErr("not connected to this destination", "InvalidAccessError");
    }
  }
  [Symbol.dispose]() {
    this._inputs.forEach((input) => input[Symbol.dispose]());
    this._outputs.forEach((output) => output[Symbol.dispose]());
    this.removeAllListeners();
    this._tick = () => {
      throw new Error("this node has been disposed");
    };
  }
}
var AudioNode_default = AudioNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/AudioDestinationNode.js
class AudioDestinationNode extends AudioNode_default {
  #maxChannelCount = 32;
  get maxChannelCount() {
    return this.#maxChannelCount;
  }
  constructor(context, channelCount = 2) {
    super(context, 1, 1, channelCount, "explicit", "speakers");
  }
  _validateChannelCount(val) {
    if (val > this.#maxChannelCount)
      throw DOMErr("channelCount cannot exceed maxChannelCount (" + this.#maxChannelCount + ")", "IndexSizeError");
  }
  _validateChannelCountMode(val) {
    if (val === "max")
      throw DOMErr('channelCountMode "max" is not allowed for AudioDestinationNode', "InvalidStateError");
  }
  _tick() {
    return this._inputs[0]._tick();
  }
}
var AudioDestinationNode_default = AudioDestinationNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/AudioScheduledSourceNode.js
init_audio_buffer();
class AudioScheduledSourceNode extends AudioNode_default {
  #onended = null;
  get onended() {
    return this.#onended;
  }
  set onended(fn) {
    if (this.#onended)
      this.removeEventListener("ended", this.#onended);
    this.#onended = fn;
    if (fn)
      this.addEventListener("ended", fn);
  }
  constructor(context, numberOfInputs, numberOfOutputs, channelCount, channelCountMode, channelInterpretation) {
    super(context, numberOfInputs, numberOfOutputs, channelCount, channelCountMode, channelInterpretation);
    this._playing = false;
    this._started = false;
    this._startTime = -1;
    this._stopTime = -1;
    this._ended = false;
    this._zeroBuf = new AudioBuffer2(1, BLOCK_SIZE, context.sampleRate);
    this._zeroBuf._silent = true;
  }
  start(when = 0) {
    if (typeof when !== "number" || isNaN(when) || !isFinite(when))
      throw new TypeError("when must be a finite number");
    if (when < 0)
      throw new RangeError("when must be non-negative");
    if (this._started)
      throw DOMErr("start has already been called", "InvalidStateError");
    this._started = true;
    this._startTime = when;
    this._wake();
  }
  _silentUntil() {
    if (this._scheduled.length)
      return -Infinity;
    if (this._ended || !this._started)
      return Infinity;
    return this._playing ? -Infinity : this._startTime;
  }
  stop(when = 0) {
    if (typeof when !== "number" || isNaN(when) || !isFinite(when))
      throw new TypeError("when must be a finite number");
    if (when < 0)
      throw new RangeError("when must be non-negative");
    if (!this._started)
      throw DOMErr("cannot stop before start", "InvalidStateError");
    this._stopTime = when;
  }
  _onStart() {}
  _scheduleEnded(delay = 0) {
    if (this._ended)
      return;
    this._ended = true;
    this._playing = false;
    this._schedule("ended", this.context.currentTime + delay, () => {
      this.dispatchEvent(new Event("ended"));
    });
    this._schedule("kill", this.context.currentTime + delay, () => this[Symbol.dispose]());
  }
  _tick() {
    super._tick();
    if (this._ended)
      return this._zeroBuf;
    let sr = this.context.sampleRate;
    let blockStart = this.context.currentTime;
    let blockEnd = this.context._frame != null ? (this.context._frame + BLOCK_SIZE) / sr : blockStart + BLOCK_SIZE / sr;
    if (!this._started || this._startTime >= blockEnd)
      return this._zeroBuf;
    let startSample = 0;
    if (this._startTime > blockStart)
      startSample = fpCeil((this._startTime - blockStart) * sr);
    if (startSample >= BLOCK_SIZE)
      return this._zeroBuf;
    if (!this._playing) {
      this._playing = true;
      this._onStart();
    }
    let stopSample = BLOCK_SIZE;
    if (this._stopTime >= 0 && this._stopTime < blockEnd) {
      stopSample = Math.max(0, fpCeil((this._stopTime - blockStart) * sr));
      if (stopSample <= startSample) {
        this._scheduleEnded(0);
        return this._zeroBuf;
      }
    }
    if (startSample === 0 && stopSample === BLOCK_SIZE)
      return this._dsp(0, BLOCK_SIZE);
    let activeSamples = stopSample - startSample;
    let out = this._dsp(startSample, activeSamples);
    if (startSample > 0 || stopSample < BLOCK_SIZE) {
      let nch = out.numberOfChannels;
      let partial = new AudioBuffer2(nch, BLOCK_SIZE, sr);
      for (let ch = 0;ch < nch; ch++) {
        let src = out.getChannelData(ch);
        let dst = partial.getChannelData(ch);
        for (let i = 0;i < activeSamples; i++)
          dst[startSample + i] = src[i];
      }
      out = partial;
    }
    if (this._stopTime >= 0 && this._stopTime < blockEnd)
      this._scheduleEnded(0);
    return out;
  }
  _dsp(offset, count) {
    return this._zeroBuf;
  }
}
var AudioScheduledSourceNode_default = AudioScheduledSourceNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/AudioBufferSourceNode.js
init_audio_buffer();
class AudioBufferSourceNode extends AudioScheduledSourceNode_default {
  #playbackRate;
  get playbackRate() {
    return this.#playbackRate;
  }
  #detune;
  get detune() {
    return this.#detune;
  }
  #buffer = null;
  #bufferSet = false;
  get buffer() {
    return this.#buffer;
  }
  set buffer(val) {
    if (val !== null && !(val instanceof AudioBuffer2))
      throw new TypeError("buffer must be an AudioBuffer or null");
    if (val !== null && this.#bufferSet)
      throw DOMErr("buffer can only be set once", "InvalidStateError");
    if (val !== null) {
      this.#bufferSet = true;
      let { numberOfChannels: nch, length: len } = val;
      let copy = new AudioBuffer2(nch, len, val.sampleRate);
      for (let c = 0;c < nch; c++) {
        let snapshot = new Float32Array(val.getChannelData(c));
        copy.getChannelData(c).set(snapshot);
        if (val._channels)
          val._channels[c] = new Float32Array(snapshot);
      }
      this.#buffer = copy;
    } else {
      this.#buffer = null;
    }
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    super(context, 0, 1, undefined, "max", "speakers");
    this.#buffer = options.buffer ?? null;
    this.loop = options.loop ?? false;
    this.loopStart = options.loopStart ?? 0;
    this.loopEnd = options.loopEnd ?? 0;
    this.#playbackRate = new AudioParam_default(this.context, options.playbackRate ?? 1, "k");
    this.#playbackRate._fixedRate = true;
    this.#detune = new AudioParam_default(this.context, options.detune ?? 0, "k");
    this.#detune._fixedRate = true;
    this._cursor = 0;
    this._bufEnd = 0;
    this._framesLeft = 0;
    this._offset = 0;
    this._duration = 0;
    this._applyOpts(options);
  }
  start(when, offset, duration) {
    if (offset !== undefined && offset < 0)
      throw new RangeError("offset must be non-negative");
    if (duration !== undefined && duration < 0)
      throw new RangeError("duration must be non-negative");
    this._offset = offset || 0;
    this._duration = duration || 0;
    super.start(when);
  }
  _onStart() {
    if (!this.buffer)
      return;
    let bufSr = this.buffer.sampleRate;
    this._cursor = this._offset * bufSr;
    this._bufEnd = this.loopEnd > 0 ? this.loopEnd * bufSr : this.buffer.length;
    this._framesLeft = this._duration > 0 ? Math.round(this._duration * this.context.sampleRate) : 0;
    let sr = this.context.sampleRate;
    let startFrame = this._startTime * sr;
    let firstOutputFrame = fpCeil(startFrame);
    let subSampleOffset = firstOutputFrame - startFrame;
    if (Math.abs(subSampleOffset) < 0.00000001)
      subSampleOffset = 0;
    this._cursor += subSampleOffset * (bufSr / sr) * (this.#playbackRate.value || 0);
  }
  _dsp(offset, count) {
    if (!this.buffer)
      return this._zeroBuf;
    if (this._bufEnd === 0 && this.buffer)
      this._onStart();
    let sr = this.context.sampleRate;
    let bufSr = this.buffer.sampleRate;
    let nch = this.buffer.numberOfChannels;
    let bufLen = this.buffer.length;
    let loopStart = this.loop && this.loopStart > 0 ? this.loopStart * bufSr : 0;
    let blockSize = count;
    if (this._duration > 0 && this._framesLeft <= 0)
      return new AudioBuffer2(nch, blockSize, sr);
    let rate = this.#playbackRate._tick()[0];
    let detune = this.#detune._tick()[0];
    let step = bufSr / sr * rate * Math.pow(2, detune / 1200);
    let toWrite = blockSize;
    if (this._framesLeft > 0)
      toWrite = Math.min(toWrite, this._framesLeft);
    let out = new AudioBuffer2(nch, blockSize, sr);
    let written = 0;
    let cursor = this._cursor;
    let end = Math.min(this._bufEnd, bufLen);
    while (written < toWrite) {
      if (step === 0) {
        let idx = Math.floor(cursor);
        if (idx < 0)
          idx = 0;
        if (idx >= bufLen)
          idx = bufLen - 1;
        let val = idx >= 0 && idx < bufLen ? 1 : 0;
        for (let ch = 0;ch < nch; ch++) {
          let src = this.buffer.getChannelData(ch);
          let dst = out.getChannelData(ch);
          let s = idx >= 0 && idx < bufLen ? src[idx] : 0;
          for (let i = written;i < toWrite; i++)
            dst[i] = s;
        }
        written = toWrite;
        break;
      }
      if (cursor >= end) {
        if (this.loop) {
          cursor = loopStart + (cursor - end) % Math.max(1, end - loopStart);
          continue;
        }
        break;
      }
      let idx = Math.floor(cursor);
      let frac = cursor - idx;
      for (let ch = 0;ch < nch; ch++) {
        let srcData = this.buffer.getChannelData(ch);
        let dst = out.getChannelData(ch);
        let s0 = idx >= 0 && idx < bufLen ? srcData[idx] : 0;
        let s1;
        if (idx + 1 < bufLen) {
          s1 = srcData[idx + 1];
        } else if (idx > 0 && idx < bufLen) {
          s1 = 2 * srcData[idx] - srcData[idx - 1];
        } else {
          s1 = 0;
        }
        dst[written] = s0 + (s1 - s0) * frac;
      }
      written++;
      cursor += step;
    }
    this._cursor = cursor;
    if (this._framesLeft > 0) {
      this._framesLeft -= toWrite;
      if (this._framesLeft <= 0)
        this._scheduleEnded(0);
    } else if (!this.loop && written < blockSize) {
      this._scheduleEnded((blockSize - written) / sr);
    }
    return out;
  }
}
var AudioBufferSourceNode_default = AudioBufferSourceNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/ConstantSourceNode.js
init_audio_buffer();
class ConstantSourceNode extends AudioScheduledSourceNode_default {
  #offset;
  get offset() {
    return this.#offset;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    super(context, 0, 1, undefined, "max", "speakers");
    this.#offset = new AudioParam_default(this.context, options.offset ?? 1, "a");
    this._outBuf = new AudioBuffer2(1, BLOCK_SIZE, context.sampleRate);
    this._outBuf._channels[0] = new Float64Array(BLOCK_SIZE);
    this._applyOpts(options);
  }
  _dsp(offset, count) {
    let values = this.#offset._tick();
    let out = this._outBuf.getChannelData(0);
    for (let i = 0;i < count; i++)
      out[i] = values[offset + i];
    for (let i = count;i < BLOCK_SIZE; i++)
      out[i] = 0;
    return this._outBuf;
  }
}
var ConstantSourceNode_default = ConstantSourceNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/OscillatorNode.js
init_audio_buffer();

// vendor/web-audio-core/node_modules/periodic-function/wavetable.js
var τ = Math.PI * 2;
function wavetable(real, imag, { size = 8192, normalize = true } = {}) {
  let nr = real?.length || 0, ni = imag?.length || 0;
  let n = Math.max(nr, ni);
  let table = new Float32Array(size);
  for (let i = 0;i < size; i++) {
    let θ = τ * i / size, v = 0;
    for (let k = 0;k < n; k++) {
      if (k < nr && real[k])
        v += real[k] * Math.cos(k * θ);
      if (k < ni && imag[k])
        v += imag[k] * Math.sin(k * θ);
    }
    table[i] = v;
  }
  if (normalize) {
    let max = 0;
    for (let i = 0;i < size; i++)
      if (Math.abs(table[i]) > max)
        max = Math.abs(table[i]);
    if (max > 0)
      for (let i = 0;i < size; i++)
        table[i] /= max;
  }
  return table;
}

// vendor/web-audio-core/node_modules/web-audio-api/src/PeriodicWave.js
var TABLE_SIZE = 8192;

class PeriodicWave {
  #real;
  #imag;
  #table;
  #disableNormalization;
  constructor(contextOrReal, optionsOrImag, constraints) {
    let real, imag, disableNormalization = false;
    if (contextOrReal && typeof contextOrReal === "object" && "sampleRate" in contextOrReal) {
      let opts = optionsOrImag || {};
      real = opts.real;
      imag = opts.imag;
      disableNormalization = opts.disableNormalization ?? false;
      if (real && !imag)
        imag = new Float32Array(real.length);
      if (imag && !real)
        real = new Float32Array(imag.length);
    } else {
      real = contextOrReal;
      imag = optionsOrImag;
      disableNormalization = constraints?.disableNormalization ?? false;
    }
    if (!real || !imag)
      throw new TypeError("real and imag are required");
    if (real.length !== imag.length)
      throw DOMErr("real and imag must have equal length", "IndexSizeError");
    if (real.length < 2)
      throw DOMErr("real and imag must have at least 2 elements", "IndexSizeError");
    for (let i = 0;i < real.length; i++)
      if (!isFinite(real[i]))
        throw new TypeError("real values must be finite");
    for (let i = 0;i < imag.length; i++)
      if (!isFinite(imag[i]))
        throw new TypeError("imag values must be finite");
    this.#real = Float32Array.from(real);
    this.#imag = Float32Array.from(imag);
    this.#disableNormalization = disableNormalization;
    this.#table = PeriodicWave.buildTable(this.#real, this.#imag, disableNormalization);
  }
  get table() {
    return this.#table;
  }
  static buildTable(real, imag, disableNormalization = false) {
    return wavetable(real, imag, { size: TABLE_SIZE, normalize: !disableNormalization });
  }
  static _builtIn = {};
  static getBuiltIn(type) {
    if (this._builtIn[type])
      return this._builtIn[type];
    let n = 64;
    let real = new Float32Array(n);
    let imag = new Float32Array(n);
    switch (type) {
      case "sine":
        imag[1] = 1;
        break;
      case "square":
        for (let k = 1;k < n; k += 2)
          imag[k] = 4 / (Math.PI * k);
        break;
      case "sawtooth":
        for (let k = 1;k < n; k++)
          imag[k] = (k % 2 ? 1 : -1) * 2 / (Math.PI * k);
        break;
      case "triangle":
        for (let k = 1;k < n; k += 2) {
          let m = (k - 1) / 2;
          imag[k] = 8 / (Math.PI * Math.PI * k * k) * (m % 2 ? -1 : 1);
        }
        break;
      default:
        throw new Error("Unknown waveform type: " + type);
    }
    this._builtIn[type] = PeriodicWave.buildTable(real, imag, true);
    return this._builtIn[type];
  }
}
var PeriodicWave_default = PeriodicWave;

// vendor/web-audio-core/node_modules/web-audio-api/src/OscillatorNode.js
var MASK = TABLE_SIZE - 1;
var TYPES = ["sine", "square", "sawtooth", "triangle", "custom"];

class OscillatorNode extends AudioScheduledSourceNode_default {
  #frequency;
  #detune;
  #type = "sine";
  #periodicWave = null;
  #phase = 0;
  get frequency() {
    return this.#frequency;
  }
  get detune() {
    return this.#detune;
  }
  get type() {
    return this.#type;
  }
  set type(val) {
    if (!TYPES.includes(val))
      return;
    if (val === "custom")
      throw DOMErr("Cannot set type to custom; use setPeriodicWave()", "InvalidStateError");
    this.#type = val;
    this.#periodicWave = null;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    super(context, 0, 1, undefined, "max", "speakers");
    let nyquist = context.sampleRate / 2;
    this.#frequency = new AudioParam_default(this.context, options.frequency ?? 440, "a", -nyquist, nyquist);
    this.#detune = new AudioParam_default(this.context, options.detune ?? 0, "a", -153600, 153600);
    if ("periodicWave" in options)
      this.setPeriodicWave(options.periodicWave);
    else if (options.type !== undefined)
      this.type = options.type;
    this._outBuf = new AudioBuffer2(1, BLOCK_SIZE, context.sampleRate);
    this._applyOpts(options);
  }
  setPeriodicWave(wave) {
    if (!(wave instanceof PeriodicWave_default))
      throw new TypeError("Expected PeriodicWave");
    this.#periodicWave = wave;
    this.#type = "custom";
  }
  _dsp(offset, count) {
    let freqArr = this.#frequency._tick();
    let detuneArr = this.#detune._tick();
    let out = this._outBuf.getChannelData(0);
    let sr = this.context.sampleRate;
    let nyquist = sr / 2;
    let table = this.#periodicWave?.table ?? PeriodicWave_default.getBuiltIn(this.#type);
    let phase = this.#phase;
    if (freqArr[0] === freqArr[BLOCK_SIZE - 1] && detuneArr[0] === detuneArr[BLOCK_SIZE - 1]) {
      let freq = freqArr[0] * 2 ** (detuneArr[0] / 1200);
      if (Math.abs(freq) >= nyquist) {
        out.fill(0, 0, count);
        phase += freq / sr * count;
        phase -= Math.floor(phase);
      } else {
        let phaseInc = freq / sr;
        for (let i = 0;i < count; i++) {
          let pos = phase * TABLE_SIZE;
          let idx = pos | 0;
          let frac = pos - idx;
          let y0 = table[idx + MASK & MASK];
          let y1 = table[idx];
          let y2 = table[idx + 1 & MASK];
          let y3 = table[idx + 2 & MASK];
          let c0 = y1;
          let c1 = 0.5 * (y2 - y0);
          let c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
          let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
          out[i] = ((c3 * frac + c2) * frac + c1) * frac + c0;
          phase += phaseInc;
          if (phase >= 1)
            phase -= 1;
          else if (phase < 0)
            phase += 1;
        }
      }
    } else {
      for (let i = 0;i < count; i++) {
        let freq = freqArr[offset + i] * 2 ** (detuneArr[offset + i] / 1200);
        if (Math.abs(freq) >= nyquist) {
          out[i] = 0;
          phase += freq / sr;
          phase -= Math.floor(phase);
          continue;
        }
        let pos = phase * TABLE_SIZE;
        let idx = pos | 0;
        let frac = pos - idx;
        let y0 = table[idx + MASK & MASK];
        let y1 = table[idx];
        let y2 = table[idx + 1 & MASK];
        let y3 = table[idx + 2 & MASK];
        let c0 = y1;
        let c1 = 0.5 * (y2 - y0);
        let c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
        let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
        out[i] = ((c3 * frac + c2) * frac + c1) * frac + c0;
        phase += freq / sr;
        phase -= Math.floor(phase);
      }
    }
    for (let i = count;i < BLOCK_SIZE; i++)
      out[i] = 0;
    this.#phase = phase;
    return this._outBuf;
  }
}
var OscillatorNode_default = OscillatorNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/GainNode.js
init_audio_buffer();
class GainNode extends AudioNode_default {
  #gain;
  get gain() {
    return this.#gain;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    super(context, 1, 1, undefined, "max", "speakers");
    this.#gain = new AudioParam_default(this.context, options.gain ?? 1, "a");
    this._outBuf = null;
    this._outCh = 0;
    this._applyOpts(options);
  }
  _tick() {
    super._tick();
    let inBuff = this._inputs[0]._tick();
    if (inBuff._silent)
      return inBuff;
    let gainArray = this.#gain._tick();
    let ch = inBuff.numberOfChannels;
    if (ch !== this._outCh) {
      this._outBuf = new AudioBuffer2(ch, BLOCK_SIZE, this.context.sampleRate);
      this._outCh = ch;
    }
    GainNode._dsp(inBuff, this._outBuf, gainArray, ch, BLOCK_SIZE);
    return this._outBuf;
  }
  _silentUntil(blockEnd) {
    if (this._scheduled.length)
      return -Infinity;
    let horizon = Infinity;
    for (let output of this._inputs[0].connections)
      if ((horizon = Math.min(horizon, output._horizon(blockEnd))) <= blockEnd)
        return horizon;
    return horizon;
  }
  static _dsp(inBuf, outBuf, gain, channels, blockSize) {
    for (let c = 0;c < channels; c++) {
      let inp = inBuf.getChannelData(c);
      let out = outBuf.getChannelData(c);
      for (let i = 0;i < blockSize; i++)
        out[i] = inp[i] * gain[i];
    }
  }
}
var GainNode_default = GainNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/StereoPannerNode.js
init_audio_buffer();
class StereoPannerNode extends AudioNode_default {
  #pan;
  get pan() {
    return this.#pan;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    super(context, 1, 1, 2, "clamped-max", "speakers");
    this.#pan = new AudioParam_default(this.context, options.pan ?? 0, "a", -1, 1);
    this._outBuf = new AudioBuffer2(2, BLOCK_SIZE, context.sampleRate);
    this._applyOpts(options);
  }
  _validateChannelCount(val) {
    if (val > 2)
      throw DOMErr("channelCount cannot be greater than 2", "NotSupportedError");
  }
  _validateChannelCountMode(val) {
    if (val === "max")
      throw DOMErr("channelCountMode cannot be 'max'", "NotSupportedError");
  }
  _tick() {
    super._tick();
    let inBuf = this._inputs[0]._tick();
    let panArr = this.#pan._tick();
    let outL = this._outBuf.getChannelData(0);
    let outR = this._outBuf.getChannelData(1);
    let inCh = inBuf.numberOfChannels;
    let PI2 = Math.PI / 2;
    let isConst = panArr[0] === panArr[BLOCK_SIZE - 1];
    if (inCh === 1) {
      let inp = inBuf.getChannelData(0);
      if (isConst) {
        let p = Math.max(-1, Math.min(1, panArr[0]));
        let x = (p + 1) / 2 * PI2;
        let cosX = Math.cos(x), sinX = Math.sin(x);
        for (let i = 0;i < BLOCK_SIZE; i++) {
          outL[i] = inp[i] * cosX;
          outR[i] = inp[i] * sinX;
        }
      } else {
        for (let i = 0;i < BLOCK_SIZE; i++) {
          let p = Math.max(-1, Math.min(1, panArr[i]));
          let x = (p + 1) / 2 * PI2;
          outL[i] = inp[i] * Math.cos(x);
          outR[i] = inp[i] * Math.sin(x);
        }
      }
    } else {
      let inL = inBuf.getChannelData(0), inR = inBuf.getChannelData(1);
      if (isConst) {
        let p = Math.max(-1, Math.min(1, panArr[0]));
        if (p <= -1) {
          for (let i = 0;i < BLOCK_SIZE; i++) {
            outL[i] = inL[i] + inR[i];
            outR[i] = 0;
          }
        } else if (p >= 1) {
          for (let i = 0;i < BLOCK_SIZE; i++) {
            outL[i] = 0;
            outR[i] = inR[i] + inL[i];
          }
        } else if (p < 0) {
          let x = -p * PI2, sinX = Math.sin(x), cosX = Math.cos(x);
          for (let i = 0;i < BLOCK_SIZE; i++) {
            outL[i] = inL[i] + inR[i] * sinX;
            outR[i] = inR[i] * cosX;
          }
        } else {
          let x = p * PI2, cosX = Math.cos(x), sinX = Math.sin(x);
          for (let i = 0;i < BLOCK_SIZE; i++) {
            outL[i] = inL[i] * cosX;
            outR[i] = inR[i] + inL[i] * sinX;
          }
        }
      } else {
        for (let i = 0;i < BLOCK_SIZE; i++) {
          let p = Math.max(-1, Math.min(1, panArr[i]));
          if (p <= -1) {
            outL[i] = inL[i] + inR[i];
            outR[i] = 0;
          } else if (p >= 1) {
            outL[i] = 0;
            outR[i] = inR[i] + inL[i];
          } else if (p < 0) {
            let x = -p * PI2;
            outL[i] = inL[i] + inR[i] * Math.sin(x);
            outR[i] = inR[i] * Math.cos(x);
          } else {
            let x = p * PI2;
            outL[i] = inL[i] * Math.cos(x);
            outR[i] = inR[i] + inL[i] * Math.sin(x);
          }
        }
      }
    }
    return this._outBuf;
  }
}
var StereoPannerNode_default = StereoPannerNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/DelayNode.js
init_audio_buffer();
class DelayNode extends AudioNode_default {
  #delayTime;
  #maxDelayTime;
  #ringBuf;
  #writePos = 0;
  #writtenFrames = 0;
  #ringCh = 0;
  get delayTime() {
    return this.#delayTime;
  }
  get maxDelayTime() {
    return this.#maxDelayTime;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    let maxDelayTime = options.maxDelayTime ?? 1;
    super(context, 1, 1, undefined, "max", "speakers");
    if (typeof maxDelayTime !== "number" || isNaN(maxDelayTime))
      throw new TypeError("maxDelayTime must be a valid number");
    if (maxDelayTime <= 0 || maxDelayTime >= 180)
      throw DOMErr("maxDelayTime must be in range (0, 180)", "NotSupportedError");
    this.#maxDelayTime = maxDelayTime;
    this.#delayTime = new AudioParam_default(this.context, options.delayTime ?? 0, "a", 0, maxDelayTime);
    let ringLen = Math.ceil(maxDelayTime * context.sampleRate) + BLOCK_SIZE;
    this.#ringBuf = [];
    this._outBuf = null;
    this._outCh = 0;
    this._ringLen = ringLen;
    this._ticking = false;
    this._outputs[0]._allowsCycle = true;
    this._applyOpts(options);
  }
  _ensureRingBuf(channels) {
    if (this.#ringBuf.length !== channels) {
      let old = this.#ringBuf;
      this.#ringBuf = [];
      for (let ch = 0;ch < channels; ch++) {
        let buf = new Float32Array(this._ringLen);
        if (ch < old.length)
          buf.set(old[ch]);
        this.#ringBuf.push(buf);
      }
      this.#ringCh = channels;
    }
  }
  _tick() {
    if (this._ticking) {
      this._inCycle = true;
      if (this._outBuf)
        return this._outBuf;
      return new AudioBuffer2(1, BLOCK_SIZE, this.context.sampleRate);
    }
    this._ticking = true;
    this._inCycle = false;
    let cycle = this.context._cycle || (this.context._cycle = { delayCount: 0, withoutDelay: false, detected: false, deferred: null });
    cycle.delayCount++;
    let prevCycleFlag = cycle.detected;
    cycle.detected = false;
    super._tick();
    let inBuf = this._inputs[0]._tick();
    if (!this._inCycle && cycle.detected)
      this._inCycle = true;
    cycle.detected = prevCycleFlag;
    let sr = this.context.sampleRate;
    let delayArr = this.#delayTime._tick();
    let ch = inBuf.numberOfChannels;
    this._ensureRingBuf(ch);
    let minDelay = this._inCycle ? BLOCK_SIZE / sr : 0;
    let d0 = delayArr[0];
    let delaySamples0 = Math.max(minDelay, Math.min(this.#maxDelayTime, d0 === d0 ? d0 : 0)) * sr;
    let outCh;
    if (this._inCycle) {
      outCh = this.#writtenFrames >= delaySamples0 ? this.#ringCh : 1;
    } else {
      outCh = this.#writtenFrames + BLOCK_SIZE > delaySamples0 ? ch : 1;
    }
    if (outCh !== this._outCh) {
      this._outBuf = new AudioBuffer2(outCh, BLOCK_SIZE, sr);
      this._outCh = outCh;
    }
    let ringLen = this._ringLen;
    let wp = this.#writePos;
    if (this._inCycle) {
      for (let c = 0;c < outCh; c++) {
        let ring = c < this.#ringBuf.length ? this.#ringBuf[c] : null;
        let out = this._outBuf.getChannelData(c);
        for (let i = 0;i < BLOCK_SIZE; i++) {
          if (!ring) {
            out[i] = 0;
            continue;
          }
          let d = delayArr[i];
          let delaySamples = Math.max(minDelay, Math.min(this.#maxDelayTime, d === d ? d : 0)) * sr;
          let readPos = (wp + i - delaySamples + ringLen * 2) % ringLen;
          let idx = Math.floor(readPos);
          let frac = readPos - idx;
          out[i] = ring[idx % ringLen] * (1 - frac) + ring[(idx + 1) % ringLen] * frac;
        }
      }
      if (!cycle.deferred)
        cycle.deferred = [];
      cycle.deferred.push(this);
    } else {
      for (let c = 0;c < ch; c++) {
        let ring = this.#ringBuf[c];
        let inp = inBuf.getChannelData(c);
        for (let i = 0;i < BLOCK_SIZE; i++) {
          ring[(wp + i) % ringLen] = inp[i];
        }
      }
      for (let c = 0;c < outCh; c++) {
        let ring = c < this.#ringBuf.length ? this.#ringBuf[c] : null;
        let out = this._outBuf.getChannelData(c);
        for (let i = 0;i < BLOCK_SIZE; i++) {
          if (!ring) {
            out[i] = 0;
            continue;
          }
          let d = delayArr[i];
          let delaySamples = Math.max(minDelay, Math.min(this.#maxDelayTime, d === d ? d : 0)) * sr;
          let readPos = (wp + i - delaySamples + ringLen * 2) % ringLen;
          let idx = Math.floor(readPos);
          let frac = readPos - idx;
          out[i] = ring[idx % ringLen] * (1 - frac) + ring[(idx + 1) % ringLen] * frac;
        }
      }
      this.#writePos = (wp + BLOCK_SIZE) % ringLen;
      this.#writtenFrames += BLOCK_SIZE;
    }
    cycle.delayCount--;
    this._ticking = false;
    return this._outBuf;
  }
  _deferredWrite() {
    let cycle = this.context._cycle || (this.context._cycle = { delayCount: 0, withoutDelay: false, detected: false, deferred: null });
    cycle.delayCount++;
    let inBuf = this._inputs[0]._tick();
    let ch = inBuf.numberOfChannels;
    let ringLen = this._ringLen;
    let wp = this.#writePos;
    this._ensureRingBuf(ch);
    for (let c = 0;c < ch; c++) {
      let ring = this.#ringBuf[c];
      let inp = inBuf.getChannelData(c);
      for (let i = 0;i < BLOCK_SIZE; i++) {
        ring[(wp + i) % ringLen] = inp[i];
      }
    }
    this.#writePos = (wp + BLOCK_SIZE) % ringLen;
    this.#writtenFrames += BLOCK_SIZE;
    cycle.delayCount--;
  }
}
var DelayNode_default = DelayNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/BiquadFilterNode.js
init_audio_buffer();

// vendor/web-audio-core/node_modules/digital-filter/iir/biquad.js
var { sin, cos, sqrt, pow, PI } = Math;
var SILENCE = () => ({ b0: 0, b1: 0, b2: 0, a1: 0, a2: 0 });
var PASS = () => ({ b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 });
var INVERT = () => ({ b0: -1, b1: 0, b2: 0, a1: 0, a2: 0 });
var gain = (A2) => ({ b0: A2, b1: 0, b2: 0, a1: 0, a2: 0 });
function norm(b0, b1, b2, a0, a1, a2) {
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
function intermediates(fc, Q, fs) {
  let w0 = 2 * PI * fc / fs;
  let sinw = sin(w0), cosw = cos(w0);
  let alpha = sinw / (2 * Q);
  return { sinw, cosw, alpha };
}
function lowpass(fc, Q, fs) {
  if (!fs)
    fs = 44100;
  if (fc <= 0)
    return SILENCE();
  if (fc >= fs / 2)
    return PASS();
  let { cosw, alpha } = intermediates(fc, Q, fs);
  return norm((1 - cosw) / 2, 1 - cosw, (1 - cosw) / 2, 1 + alpha, -2 * cosw, 1 - alpha);
}
function highpass(fc, Q, fs) {
  if (!fs)
    fs = 44100;
  if (fc <= 0)
    return PASS();
  if (fc >= fs / 2)
    return SILENCE();
  let { cosw, alpha } = intermediates(fc, Q, fs);
  return norm((1 + cosw) / 2, -(1 + cosw), (1 + cosw) / 2, 1 + alpha, -2 * cosw, 1 - alpha);
}
function bandpass2(fc, Q, fs) {
  if (!fs)
    fs = 44100;
  if (fc <= 0 || fc >= fs / 2)
    return SILENCE();
  if (Q <= 0)
    return PASS();
  let { cosw, alpha } = intermediates(fc, Q, fs);
  return norm(alpha, 0, -alpha, 1 + alpha, -2 * cosw, 1 - alpha);
}
function notch(fc, Q, fs) {
  if (!fs)
    fs = 44100;
  if (fc <= 0 || fc >= fs / 2)
    return PASS();
  if (Q <= 0)
    return SILENCE();
  let { cosw, alpha } = intermediates(fc, Q, fs);
  return norm(1, -2 * cosw, 1, 1 + alpha, -2 * cosw, 1 - alpha);
}
function allpass(fc, Q, fs) {
  if (!fs)
    fs = 44100;
  if (fc <= 0 || fc >= fs / 2)
    return PASS();
  if (Q <= 0)
    return INVERT();
  let { cosw, alpha } = intermediates(fc, Q, fs);
  return norm(1 - alpha, -2 * cosw, 1 + alpha, 1 + alpha, -2 * cosw, 1 - alpha);
}
function peaking(fc, Q, fs, dBgain) {
  if (!fs)
    fs = 44100;
  if (fc <= 0 || fc >= fs / 2)
    return PASS();
  if (Q <= 0)
    return gain(pow(10, dBgain / 20));
  let { cosw, alpha } = intermediates(fc, Q, fs);
  let A = pow(10, dBgain / 40);
  return norm(1 + alpha * A, -2 * cosw, 1 - alpha * A, 1 + alpha / A, -2 * cosw, 1 - alpha / A);
}
function lowshelf(fc, Q, fs, dBgain) {
  if (!fs)
    fs = 44100;
  let A = pow(10, dBgain / 40);
  if (fc <= 0)
    return PASS();
  if (fc >= fs / 2)
    return gain(A * A);
  let { cosw, alpha } = intermediates(fc, Q, fs);
  let s = 2 * sqrt(A) * alpha;
  return norm(A * (A + 1 - (A - 1) * cosw + s), 2 * A * (A - 1 - (A + 1) * cosw), A * (A + 1 - (A - 1) * cosw - s), A + 1 + (A - 1) * cosw + s, -2 * (A - 1 + (A + 1) * cosw), A + 1 + (A - 1) * cosw - s);
}
function highshelf(fc, Q, fs, dBgain) {
  if (!fs)
    fs = 44100;
  let A = pow(10, dBgain / 40);
  if (fc <= 0)
    return gain(A * A);
  if (fc >= fs / 2)
    return PASS();
  let { cosw, alpha } = intermediates(fc, Q, fs);
  let s = 2 * sqrt(A) * alpha;
  return norm(A * (A + 1 + (A - 1) * cosw + s), -2 * A * (A - 1 + (A + 1) * cosw), A * (A + 1 + (A - 1) * cosw - s), A + 1 - (A - 1) * cosw + s, 2 * (A - 1 - (A + 1) * cosw), A + 1 - (A - 1) * cosw - s);
}

// vendor/web-audio-core/node_modules/web-audio-api/src/BiquadFilterNode.js
var TYPES2 = ["lowpass", "highpass", "bandpass", "lowshelf", "highshelf", "peaking", "notch", "allpass"];

class BiquadFilterNode extends AudioNode_default {
  #frequency;
  #detune;
  #Q;
  #gain;
  #type = "lowpass";
  #state;
  get frequency() {
    return this.#frequency;
  }
  get detune() {
    return this.#detune;
  }
  get Q() {
    return this.#Q;
  }
  get gain() {
    return this.#gain;
  }
  get type() {
    return this.#type;
  }
  set type(val) {
    if (!TYPES2.includes(val))
      return;
    this.#type = val;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    super(context, 1, 1, undefined, "max", "speakers");
    let nyquist = context.sampleRate / 2;
    this.#frequency = new AudioParam_default(this.context, options.frequency ?? 350, "a", 0, nyquist);
    this.#detune = new AudioParam_default(this.context, options.detune ?? 0, "a", -153600, 153600);
    this.#Q = new AudioParam_default(this.context, options.Q ?? 1, "a");
    let gainMax = Math.fround(Math.fround(40) * Math.fround(Math.log10(340282346638528860000000000000000000000)));
    this.#gain = new AudioParam_default(this.context, options.gain ?? 0, "a", undefined, gainMax);
    if (options.type !== undefined)
      this.type = options.type;
    this.#state = null;
    this._outBuf = null;
    this._outCh = 0;
    this._applyOpts(options);
  }
  getFrequencyResponse(frequencyHz, magResponse, phaseResponse) {
    if (!(frequencyHz instanceof Float32Array))
      throw new TypeError("frequencyHz must be a Float32Array");
    if (!(magResponse instanceof Float32Array))
      throw new TypeError("magResponse must be a Float32Array");
    if (!(phaseResponse instanceof Float32Array))
      throw new TypeError("phaseResponse must be a Float32Array");
    if (magResponse.length < frequencyHz.length)
      throw DOMErr("magResponse length must be >= frequencyHz length", "InvalidAccessError");
    if (phaseResponse.length < frequencyHz.length)
      throw DOMErr("phaseResponse length must be >= frequencyHz length", "InvalidAccessError");
    let sr = this.context.sampleRate;
    let freq = this.#frequency.value * 2 ** (this.#detune.value / 1200);
    let Q = this.#Q.value;
    let gain = this.#gain.value;
    let coeffs = BiquadFilterNode._coefficients(this.#type, freq, sr, Q, gain);
    let nyquist = sr / 2;
    for (let i = 0;i < frequencyHz.length; i++) {
      if (frequencyHz[i] < 0 || frequencyHz[i] > nyquist) {
        magResponse[i] = NaN;
        phaseResponse[i] = NaN;
        continue;
      }
      let { b0, b1, b2, a1, a2 } = coeffs;
      let w = 2 * Math.PI * frequencyHz[i] / sr;
      let cos_w = Math.cos(w), sin_w = Math.sin(w);
      let cos_2w = Math.cos(2 * w), sin_2w = Math.sin(2 * w);
      let numReal = b0 + b1 * cos_w + b2 * cos_2w;
      let numImag = -(b1 * sin_w + b2 * sin_2w);
      let denReal = 1 + a1 * cos_w + a2 * cos_2w;
      let denImag = -(a1 * sin_w + a2 * sin_2w);
      let denMagSq = denReal * denReal + denImag * denImag;
      let realPart = (numReal * denReal + numImag * denImag) / denMagSq;
      let imagPart = (numImag * denReal - numReal * denImag) / denMagSq;
      magResponse[i] = Math.sqrt(realPart * realPart + imagPart * imagPart);
      phaseResponse[i] = Math.atan2(imagPart, realPart);
    }
  }
  _tick() {
    super._tick();
    let inBuf = this._inputs[0]._tick();
    if (inBuf._silent && this.#isQuiet())
      return inBuf;
    let ch = inBuf.numberOfChannels;
    let sr = this.context.sampleRate;
    let freqArr = this.#frequency._tick();
    let detuneArr = this.#detune._tick();
    let qArr = this.#Q._tick();
    let gainArr = this.#gain._tick();
    if (ch !== this._outCh) {
      this._outBuf = new AudioBuffer2(ch, BLOCK_SIZE, sr);
      this._outCh = ch;
      this.#state = new Float64Array(ch * 4);
    }
    let isConst = freqArr[0] === freqArr[BLOCK_SIZE - 1] && detuneArr[0] === detuneArr[BLOCK_SIZE - 1] && qArr[0] === qArr[BLOCK_SIZE - 1] && gainArr[0] === gainArr[BLOCK_SIZE - 1];
    if (isConst) {
      let freq = freqArr[0] * 2 ** (detuneArr[0] / 1200);
      let { b0, b1, b2, a1, a2 } = BiquadFilterNode._coefficients(this.#type, freq, sr, qArr[0], gainArr[0]);
      for (let c = 0;c < ch; c++) {
        let inp = inBuf.getChannelData(c), out = this._outBuf.getChannelData(c);
        let si = c * 4;
        let x1 = this.#state[si], x2 = this.#state[si + 1], y1 = this.#state[si + 2], y2 = this.#state[si + 3];
        for (let i = 0;i < BLOCK_SIZE; i++) {
          let x = inp[i];
          let y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
          x2 = x1;
          x1 = x;
          y2 = y1;
          y1 = y;
          out[i] = y;
        }
        this.#state[si] = x1;
        this.#state[si + 1] = x2;
        this.#state[si + 2] = y1;
        this.#state[si + 3] = y2;
      }
    } else {
      for (let c = 0;c < ch; c++) {
        let inp = inBuf.getChannelData(c), out = this._outBuf.getChannelData(c);
        let si = c * 4;
        let x1 = this.#state[si], x2 = this.#state[si + 1], y1 = this.#state[si + 2], y2 = this.#state[si + 3];
        for (let i = 0;i < BLOCK_SIZE; i++) {
          let freq = freqArr[i] * 2 ** (detuneArr[i] / 1200);
          let { b0, b1, b2, a1, a2 } = BiquadFilterNode._coefficients(this.#type, freq, sr, qArr[i], gainArr[i]);
          let x = inp[i];
          let y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
          x2 = x1;
          x1 = x;
          y2 = y1;
          y1 = y;
          out[i] = y;
        }
        this.#state[si] = x1;
        this.#state[si + 1] = x2;
        this.#state[si + 2] = y1;
        this.#state[si + 3] = y2;
      }
    }
    return this._outBuf;
  }
  _silentUntil(blockEnd) {
    if (this._scheduled.length || !this.#isQuiet())
      return -Infinity;
    let horizon = Infinity;
    for (let output of this._inputs[0].connections)
      if ((horizon = Math.min(horizon, output._horizon(blockEnd))) <= blockEnd)
        return horizon;
    return horizon;
  }
  #isQuiet() {
    let state = this.#state;
    if (!state)
      return true;
    for (let i = 0;i < state.length; i++)
      if (Math.abs(state[i]) > 0.0000000000000000000000000000000000001)
        return false;
    return true;
  }
  static _coefficients(type, f0, sr, Q, gain) {
    switch (type) {
      case "lowpass":
        return lowpass(f0, 10 ** (Q / 20), sr);
      case "highpass":
        return highpass(f0, 10 ** (Q / 20), sr);
      case "bandpass":
        return bandpass2(f0, Q, sr);
      case "lowshelf":
        return lowshelf(f0, Math.SQRT1_2, sr, gain);
      case "highshelf":
        return highshelf(f0, Math.SQRT1_2, sr, gain);
      case "peaking":
        return peaking(f0, Q, sr, gain);
      case "notch":
        return notch(f0, Q, sr);
      case "allpass":
        return allpass(f0, Q, sr);
    }
  }
}
var BiquadFilterNode_default = BiquadFilterNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/WaveShaperNode.js
init_audio_buffer();

// vendor/web-audio-core/node_modules/window-function/rectangular.js
function rectangular() {
  return 1;
}
// vendor/web-audio-core/node_modules/window-function/util.js
var { cos: cos2, sin: sin2, abs, exp, sqrt: sqrt2, PI: PI2, cosh, acosh, acos, pow: pow2, log10 } = Math;
var PI22 = 2 * PI2;
function cosineSum(i, N, a) {
  let f = PI22 * i / (N - 1), v = a[0];
  for (let k = 1;k < a.length; k++)
    v += (k % 2 ? -1 : 1) * a[k] * cos2(k * f);
  return v;
}
function i0(x) {
  let s = 1, t = 1;
  for (let k = 1;k <= 25; k++) {
    t *= x / (2 * k) * (x / (2 * k));
    s += t;
    if (t < 0.000000000000001 * s)
      break;
  }
  return s;
}

// vendor/web-audio-core/node_modules/window-function/bartlett.js
function bartlett(i, N) {
  return 1 - abs((2 * i - N + 1) / (N - 1));
}
// vendor/web-audio-core/node_modules/window-function/hann.js
function hann(i, N) {
  return 0.5 - 0.5 * cos2(PI22 * i / (N - 1));
}
// vendor/web-audio-core/node_modules/window-function/hamming.js
function hamming(i, N) {
  return 0.54 - 0.46 * cos2(PI22 * i / (N - 1));
}
// vendor/web-audio-core/node_modules/window-function/blackman.js
function blackman(i, N) {
  return cosineSum(i, N, [0.42, 0.5, 0.08]);
}
// vendor/web-audio-core/node_modules/window-function/blackmanHarris.js
function blackmanHarris(i, N) {
  return cosineSum(i, N, [0.35875, 0.48829, 0.14128, 0.01168]);
}
// vendor/web-audio-core/node_modules/window-function/kaiser.js
function kaiser(i, N, beta) {
  if (beta == null)
    beta = 8.6;
  let x = (2 * i - N + 1) / (N - 1);
  return i0(beta * sqrt2(1 - x * x)) / i0(beta);
}
// vendor/web-audio-core/node_modules/digital-filter/fir/util.js
var fill = (fn, N, ...args) => {
  let w = new Float64Array(N);
  for (let i = 0;i < N; i++)
    w[i] = fn(i, N, ...args);
  return w;
};
var hamming2 = (N) => fill(hamming, N);
var hann2 = (N) => fill(hann, N);
var blackman2 = (N) => fill(blackman, N);
var blackmanHarris2 = (N) => fill(blackmanHarris, N);
var bartlett2 = (N) => fill(bartlett, N);
var rectangular2 = (N) => fill(rectangular, N);
var kaiser2 = (N, beta) => fill(kaiser, N, beta);
var WINDOWS = {
  hamming: hamming2,
  hann: hann2,
  hanning: hann2,
  blackman: blackman2,
  blackmanharris: blackmanHarris2,
  "blackman-harris": blackmanHarris2,
  bartlett: bartlett2,
  triangular: bartlett2,
  rectangular: rectangular2,
  boxcar: rectangular2,
  rect: rectangular2
};
function getWindow(win, N) {
  if (win == null)
    return hamming2(N);
  if (win instanceof Float64Array)
    return win;
  if (Array.isArray(win)) {
    if (typeof win[0] === "string") {
      let name = win[0].toLowerCase();
      if (name === "kaiser")
        return kaiser2(N, win[1] ?? 0);
      throw Error(`getWindow: '${win[0]}' takes no parameters — pass the bare name`);
    }
    return win;
  }
  if (typeof win === "function")
    return win(N);
  if (typeof win === "string") {
    let name = win.toLowerCase();
    if (name === "kaiser")
      throw Error("getWindow: kaiser needs a beta parameter — pass ['kaiser', beta]");
    let fn = WINDOWS[name];
    if (!fn)
      throw Error(`getWindow: unknown window '${win}' (available: ${Object.keys(WINDOWS).join(", ")}, ['kaiser', beta])`);
    return fn(N);
  }
  throw Error(`getWindow: unsupported window spec ${win}`);
}

// vendor/web-audio-core/node_modules/digital-filter/fir/firwin.js
function firwin(numtaps, cutoff, fs, opts) {
  if (!fs)
    fs = 44100;
  if (!opts)
    opts = {};
  let type = opts.type || "lowpass";
  let nyq = fs / 2;
  let fc = Array.isArray(cutoff) ? cutoff.map((f) => f / nyq) : [cutoff / nyq];
  let win = getWindow(opts.window || "hamming", numtaps);
  let h = new Float64Array(numtaps);
  let M = (numtaps - 1) / 2;
  if (type === "lowpass") {
    let wc = fc[0] * Math.PI;
    for (let i = 0;i < numtaps; i++) {
      let n = i - M;
      if (n === 0)
        h[i] = fc[0];
      else
        h[i] = Math.sin(wc * n) / (Math.PI * n);
    }
  } else if (type === "highpass") {
    let wc = fc[0] * Math.PI;
    for (let i = 0;i < numtaps; i++) {
      let n = i - M;
      if (n === 0)
        h[i] = 1 - fc[0];
      else
        h[i] = -Math.sin(wc * n) / (Math.PI * n);
    }
  } else if (type === "bandpass") {
    let wc1 = fc[0] * Math.PI, wc2 = fc[1] * Math.PI;
    for (let i = 0;i < numtaps; i++) {
      let n = i - M;
      if (n === 0)
        h[i] = fc[1] - fc[0];
      else
        h[i] = (Math.sin(wc2 * n) - Math.sin(wc1 * n)) / (Math.PI * n);
    }
  } else if (type === "bandstop") {
    let wc1 = fc[0] * Math.PI, wc2 = fc[1] * Math.PI;
    for (let i = 0;i < numtaps; i++) {
      let n = i - M;
      if (n === 0)
        h[i] = 1 - (fc[1] - fc[0]);
      else
        h[i] = (Math.sin(wc1 * n) - Math.sin(wc2 * n)) / (Math.PI * n);
    }
  }
  for (let i = 0;i < numtaps; i++)
    h[i] *= win[i];
  let sum = 0;
  if (type === "lowpass" || type === "bandstop") {
    for (let i = 0;i < numtaps; i++)
      sum += h[i];
    if (sum !== 0)
      for (let i = 0;i < numtaps; i++)
        h[i] /= sum;
  } else if (type === "highpass") {
    for (let i = 0;i < numtaps; i++)
      sum += h[i] * (i % 2 === 0 ? 1 : -1);
    if (sum !== 0)
      for (let i = 0;i < numtaps; i++)
        h[i] /= Math.abs(sum);
  } else if (type === "bandpass") {
    let center = (fc[0] + fc[1]) / 2 * Math.PI;
    let re = 0, im = 0;
    for (let i = 0;i < numtaps; i++) {
      re += h[i] * Math.cos(center * i);
      im -= h[i] * Math.sin(center * i);
    }
    let mag = Math.sqrt(re * re + im * im);
    if (mag !== 0)
      for (let i = 0;i < numtaps; i++)
        h[i] /= mag;
  }
  return h;
}

// vendor/web-audio-core/node_modules/digital-filter/multirate/half-band.js
function halfBand(numtaps) {
  if (!numtaps)
    numtaps = 31;
  let h = firwin(numtaps, 0.5, 2, { type: "lowpass", window: ["kaiser", 7.857] });
  let M = (numtaps - 1) / 2;
  let oddSum = 0;
  for (let i = 0;i < numtaps; i++) {
    if (i !== M && (i - M) % 2 === 0)
      h[i] = 0;
    else if (i !== M)
      oddSum += h[i];
  }
  h[M] = 0.5;
  if (oddSum !== 0) {
    let scale = 0.5 / oddSum;
    for (let i = 0;i < numtaps; i++)
      if (i !== M)
        h[i] *= scale;
  }
  return h;
}

// vendor/web-audio-core/node_modules/web-audio-api/src/WaveShaperNode.js
var OVERSAMPLES = ["none", "2x", "4x"];
var _hb = halfBand(15);
var _hbSum = _hb.reduce((s, v) => s + v, 0);
var HALFBAND = new Float32Array(_hb.map((v) => v / _hbSum));
var HB_LEN = HALFBAND.length;
var HB_CENTER = (HB_LEN - 1) / 2;

class WaveShaperNode extends AudioNode_default {
  #curve = null;
  #oversample = "none";
  get curve() {
    return this.#curve;
  }
  set curve(val) {
    if (val === null) {
      this.#curve = null;
      return;
    }
    if (val instanceof Float32Array) {
      if (val.length < 2)
        throw new Error("curve must have at least 2 elements");
      this.#curve = new Float32Array(val);
      return;
    }
    if (typeof val !== "object" || typeof val.length !== "number")
      throw new Error("curve must be a Float32Array, Array, or array-like");
    val = new Float32Array(val);
    if (val.length < 2)
      throw new Error("curve must have at least 2 elements");
    this.#curve = val;
  }
  get oversample() {
    return this.#oversample;
  }
  set oversample(val) {
    if (!OVERSAMPLES.includes(val))
      return;
    this.#oversample = val;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    super(context, 1, 1, undefined, "max", "speakers");
    if (options.curve !== undefined)
      this.curve = options.curve;
    if (options.oversample !== undefined)
      this.oversample = options.oversample;
    this._outBuf = null;
    this._outCh = 0;
    this._applyOpts(options);
  }
  _tick() {
    super._tick();
    let inBuf = this._inputs[0]._tick();
    let ch = inBuf.numberOfChannels;
    if (ch !== this._outCh) {
      this._outBuf = new AudioBuffer2(ch, BLOCK_SIZE, this.context.sampleRate);
      this._outCh = ch;
    }
    if (!this.#curve) {
      for (let c = 0;c < ch; c++) {
        let inp = inBuf.getChannelData(c), out = this._outBuf.getChannelData(c);
        for (let i = 0;i < BLOCK_SIZE; i++)
          out[i] = inp[i];
      }
      return this._outBuf;
    }
    let curve = this.#curve, len = curve.length;
    let factor = this.#oversample === "4x" ? 4 : this.#oversample === "2x" ? 2 : 1;
    for (let c = 0;c < ch; c++) {
      let inp = inBuf.getChannelData(c);
      let out = this._outBuf.getChannelData(c);
      if (factor === 1) {
        for (let i = 0;i < BLOCK_SIZE; i++)
          out[i] = shapeSample(inp[i], curve, len);
      } else {
        let data = inp;
        let dataLen = BLOCK_SIZE;
        let stages = factor === 4 ? 2 : 1;
        for (let s = 0;s < stages; s++) {
          let up = new Float32Array(dataLen * 2);
          for (let i = 0;i < dataLen; i++)
            up[i * 2] = data[i] * 2;
          data = applyHalfband(up, dataLen * 2);
          dataLen *= 2;
        }
        for (let i = 0;i < dataLen; i++)
          data[i] = shapeSample(data[i], curve, len);
        for (let s = 0;s < stages; s++) {
          data = applyHalfband(data, dataLen);
          let down = new Float32Array(dataLen / 2);
          for (let i = 0;i < down.length; i++)
            down[i] = data[i * 2];
          data = down;
          dataLen /= 2;
        }
        for (let i = 0;i < BLOCK_SIZE; i++)
          out[i] = data[i];
      }
    }
    return this._outBuf;
  }
}
function shapeSample(val, curve, len) {
  let x = (val + 1) * 0.5 * (len - 1);
  x = Math.max(0, Math.min(len - 1, x));
  let idx = Math.floor(x);
  let frac = x - idx;
  return idx < len - 1 ? curve[idx] * (1 - frac) + curve[idx + 1] * frac : curve[len - 1];
}
function applyHalfband(data, n) {
  let out = new Float32Array(n);
  for (let i = 0;i < n; i++) {
    let sum = 0;
    for (let j = 0;j < HB_LEN; j++) {
      let k = i - HB_CENTER + j;
      if (k >= 0 && k < n)
        sum += data[k] * HALFBAND[j];
    }
    out[i] = sum;
  }
  return out;
}
var WaveShaperNode_default = WaveShaperNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/IIRFilterNode.js
init_audio_buffer();

// vendor/web-audio-core/node_modules/digital-filter/core/iir.js
function iir(data, params) {
  let { b, a } = params;
  if (!b || !a) {
    throw Error(params.coefs ? "iir: got SOS coefs — use filter(data, {coefs})" : "iir: params must carry {b, a} coefficient arrays");
  }
  let nb = b.length, na = a.length;
  let order = Math.max(nb, na) - 1;
  let a0 = a[0] || 1;
  if (a0 !== 1) {
    b = Array.from(b, (v) => v / a0);
    a = Array.from(a, (v) => v / a0);
  }
  if (!params.state)
    params.state = new Float64Array(order);
  let state = params.state;
  for (let i = 0;i < data.length; i++) {
    let x = data[i];
    let y = b[0] * x + (order > 0 ? state[0] : 0);
    for (let j = 0;j < order - 1; j++) {
      state[j] = (j + 1 < nb ? b[j + 1] : 0) * x - (j + 1 < na ? a[j + 1] : 0) * y + state[j + 1];
    }
    if (order > 0) {
      state[order - 1] = (order < nb ? b[order] : 0) * x - (order < na ? a[order] : 0) * y;
    }
    data[i] = y;
  }
  return data;
}

// vendor/web-audio-core/node_modules/web-audio-api/src/IIRFilterNode.js
var MAX_COEF = 20;

class IIRFilterNode extends AudioNode_default {
  #feedforward;
  #feedback;
  #state;
  constructor(context, options) {
    if (!(context && typeof context === "object" && ("sampleRate" in context)))
      throw new TypeError("First argument must be an AudioContext");
    if (!options || typeof options !== "object")
      throw new TypeError("Second argument must be an IIRFilterOptions dictionary");
    let feedforward = options.feedforward;
    let feedback = options.feedback;
    if (feedforward === undefined || feedforward === null)
      throw new TypeError("feedforward is required");
    if (feedback === undefined || feedback === null)
      throw new TypeError("feedback is required");
    feedforward = Array.from(feedforward);
    feedback = Array.from(feedback);
    for (let i = 0;i < feedforward.length; i++) {
      let v = +feedforward[i];
      if (!Number.isFinite(v))
        throw new TypeError("feedforward coefficient at index " + i + " is not finite");
      feedforward[i] = v;
    }
    for (let i = 0;i < feedback.length; i++) {
      let v = +feedback[i];
      if (!Number.isFinite(v))
        throw new TypeError("feedback coefficient at index " + i + " is not finite");
      feedback[i] = v;
    }
    if (feedforward.length === 0)
      throw DOMErr("feedforward must not be empty", "NotSupportedError");
    if (feedback.length === 0)
      throw DOMErr("feedback must not be empty", "NotSupportedError");
    if (feedforward.length > MAX_COEF)
      throw DOMErr("feedforward length exceeds " + MAX_COEF, "NotSupportedError");
    if (feedback.length > MAX_COEF)
      throw DOMErr("feedback length exceeds " + MAX_COEF, "NotSupportedError");
    if (feedforward.every((v) => v === 0))
      throw DOMErr("feedforward coefficients must not all be zero", "InvalidStateError");
    if (feedback[0] === 0)
      throw DOMErr("feedback[0] must be non-zero", "InvalidStateError");
    super(context, 1, 1, undefined, "max", "speakers");
    this._applyOpts(options);
    this.#feedforward = Float64Array.from(feedforward);
    this.#feedback = Float64Array.from(feedback);
    let a0 = this.#feedback[0];
    if (a0 !== 1) {
      for (let i = 0;i < this.#feedforward.length; i++)
        this.#feedforward[i] /= a0;
      for (let i = 0;i < this.#feedback.length; i++)
        this.#feedback[i] /= a0;
    }
    this.#state = [];
    this._outBuf = null;
    this._outCh = 0;
  }
  getFrequencyResponse(frequencyHz, magResponse, phaseResponse) {
    if (!frequencyHz || !(frequencyHz instanceof Float32Array))
      throw new TypeError("frequencyHz must be a Float32Array");
    if (!magResponse || !(magResponse instanceof Float32Array))
      throw new TypeError("magResponse must be a Float32Array");
    if (!phaseResponse || !(phaseResponse instanceof Float32Array))
      throw new TypeError("phaseResponse must be a Float32Array");
    if (magResponse.length < frequencyHz.length)
      throw DOMErr("magResponse length must be >= frequencyHz length", "InvalidAccessError");
    if (phaseResponse.length < frequencyHz.length)
      throw DOMErr("phaseResponse length must be >= frequencyHz length", "InvalidAccessError");
    let sr = this.context.sampleRate;
    let nyquist = sr / 2;
    let ff = this.#feedforward, fb = this.#feedback;
    for (let i = 0;i < frequencyHz.length; i++) {
      let freq = frequencyHz[i];
      if (freq < 0 || freq > nyquist) {
        magResponse[i] = NaN;
        phaseResponse[i] = NaN;
        continue;
      }
      let w = 2 * Math.PI * freq / sr;
      let numR = 0, numI = 0, denR = 0, denI = 0;
      for (let k = 0;k < ff.length; k++) {
        numR += ff[k] * Math.cos(k * w);
        numI -= ff[k] * Math.sin(k * w);
      }
      for (let k = 0;k < fb.length; k++) {
        denR += fb[k] * Math.cos(k * w);
        denI -= fb[k] * Math.sin(k * w);
      }
      let denMag = denR * denR + denI * denI;
      let realPart = (numR * denR + numI * denI) / denMag;
      let imagPart = (numI * denR - numR * denI) / denMag;
      magResponse[i] = Math.sqrt(realPart * realPart + imagPart * imagPart);
      phaseResponse[i] = Math.atan2(imagPart, realPart);
    }
  }
  _tick() {
    super._tick();
    let inBuf = this._inputs[0]._tick();
    let ch = inBuf.numberOfChannels;
    let sr = this.context.sampleRate;
    if (ch !== this._outCh) {
      this._outBuf = new AudioBuffer2(ch, BLOCK_SIZE, sr);
      this._outCh = ch;
      this.#state = Array.from({ length: ch }, () => ({ b: this.#feedforward, a: this.#feedback }));
    }
    for (let c = 0;c < ch; c++) {
      let out = this._outBuf.getChannelData(c);
      out.set(inBuf.getChannelData(c));
      iir(out, this.#state[c]);
    }
    return this._outBuf;
  }
}
var IIRFilterNode_default = IIRFilterNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/ConvolverNode.js
init_audio_buffer();

// vendor/web-audio-core/node_modules/fourier-transform/index.js
var TWO_PI = 6.283185307179586;
var cache = new Map;
var lastN = 0;
var lastEntry = null;
function init(N) {
  const half = N >>> 1;
  const x = new Float64Array(N);
  const spectrum = new Float64Array(half);
  const im = new Float64Array(half + 1);
  const re = x.subarray(0, half + 1);
  const complex = [re, im];
  const bSi = 2 / N;
  const bits = 31 - Math.clz32(N);
  const perm = new Uint32Array(N);
  for (let i = 0;i < N; i++) {
    let rev = 0, v = i;
    for (let j = 0;j < bits; j++) {
      rev = rev << 1 | v & 1;
      v >>= 1;
    }
    perm[i] = rev;
  }
  let total = 0, n2 = 2, nn = half;
  const stages = [];
  while (nn = nn >>> 1) {
    n2 = n2 << 1;
    const n8 = n2 >>> 3;
    const count = n8 > 1 ? n8 - 1 : 0;
    stages.push({ offset: total, count });
    total += count;
  }
  const tw = new Float64Array(total << 2);
  n2 = 2;
  nn = half;
  let si = 0;
  while (nn = nn >>> 1) {
    n2 = n2 << 1;
    const n8 = n2 >>> 3;
    const e = TWO_PI / n2;
    const off = stages[si].offset << 2;
    for (let j = 1;j < n8; j++) {
      const a = j * e;
      const s = Math.sin(a), c = Math.cos(a);
      const idx = off + (j - 1 << 2);
      tw[idx] = c;
      tw[idx + 1] = s;
      tw[idx + 2] = 4 * c * (c * c - 0.75);
      tw[idx + 3] = 4 * s * (0.75 - s * s);
    }
    si++;
  }
  const entry = { x, spectrum, complex, bSi, tw, stages, perm };
  cache.set(N, entry);
  return entry;
}
function getEntry(N) {
  if (N === lastN)
    return lastEntry;
  const entry = cache.get(N) || init(N);
  lastN = N;
  lastEntry = entry;
  return entry;
}
function transform(input) {
  const N = input.length;
  if (N < 2 || N & N - 1)
    throw Error("Input length must be a power of 2 (>= 2).");
  const entry = getEntry(N);
  const { x, tw, stages, perm } = entry;
  for (let i = 0;i < N; i++)
    x[i] = input[perm[i]];
  for (let ix = 0, id = 4;ix < N; id *= 4) {
    for (let i0 = ix;i0 < N; i0 += id) {
      const t = x[i0] - x[i0 + 1];
      x[i0] += x[i0 + 1];
      x[i0 + 1] = t;
    }
    ix = 2 * (id - 1);
  }
  let n2 = 2, nn = N >>> 1, si = 0;
  while (nn = nn >>> 1) {
    let ix = 0;
    n2 = n2 << 1;
    let id = n2 << 1;
    const n4 = n2 >>> 2;
    const n8 = n2 >>> 3;
    do {
      if (n4 !== 1) {
        for (let i0 = ix;i0 < N; i0 += id) {
          let i1 = i0, i2 = i1 + n4, i3 = i2 + n4, i4 = i3 + n4;
          let t1 = x[i3] + x[i4];
          x[i4] -= x[i3];
          x[i3] = x[i1] - t1;
          x[i1] += t1;
          i1 += n8;
          i2 += n8;
          i3 += n8;
          i4 += n8;
          t1 = x[i3] + x[i4];
          let t2 = x[i3] - x[i4];
          t1 = -t1 * Math.SQRT1_2;
          t2 *= Math.SQRT1_2;
          const st1 = x[i2];
          x[i4] = t1 + st1;
          x[i3] = t1 - st1;
          x[i2] = x[i1] - t2;
          x[i1] += t2;
        }
      } else {
        for (let i0 = ix;i0 < N; i0 += id) {
          const i1 = i0, i3 = i1 + 2, i4 = i3 + 1;
          const t1 = x[i3] + x[i4];
          x[i4] -= x[i3];
          x[i3] = x[i1] - t1;
          x[i1] += t1;
        }
      }
      ix = (id << 1) - n2;
      id = id << 2;
    } while (ix < N);
    const { offset, count } = stages[si];
    for (let j = 0;j < count; j++) {
      const ti = offset + j << 2;
      const cc1 = tw[ti], ss1 = tw[ti + 1], cc3 = tw[ti + 2], ss3 = tw[ti + 3];
      ix = 0;
      id = n2 << 1;
      do {
        for (let i0 = ix;i0 < N; i0 += id) {
          const i1 = i0 + j + 1;
          const i2 = i1 + n4;
          const i3 = i2 + n4;
          const i4 = i3 + n4;
          const i5 = i0 + n4 - j - 1;
          const i6 = i5 + n4;
          const i7 = i6 + n4;
          const i8 = i7 + n4;
          let t2 = x[i7] * cc1 - x[i3] * ss1;
          let t1 = x[i7] * ss1 + x[i3] * cc1;
          let t4 = x[i8] * cc3 - x[i4] * ss3;
          let t3 = x[i8] * ss3 + x[i4] * cc3;
          const st1 = t2 - t4;
          t2 += t4;
          t4 = st1;
          x[i8] = t2 + x[i6];
          x[i3] = t2 - x[i6];
          const st2 = t3 - t1;
          t1 += t3;
          t3 = st2;
          x[i4] = t3 + x[i2];
          x[i7] = t3 - x[i2];
          x[i6] = x[i1] - t1;
          x[i1] += t1;
          x[i2] = t4 + x[i5];
          x[i5] -= t4;
        }
        ix = (id << 1) - n2;
        id = id << 2;
      } while (ix < N);
    }
    si++;
  }
  return entry;
}
var cCache = new Map;
var cLastN = 0;
var cLastEntry = null;
function cInit(N) {
  const bits = 31 - Math.clz32(N);
  const perm = new Uint32Array(N);
  for (let i = 0;i < N; i++) {
    let rev = 0, v = i;
    for (let j = 0;j < bits; j++) {
      rev = rev << 1 | v & 1;
      v >>= 1;
    }
    perm[i] = rev;
  }
  const twRe = new Float64Array(N);
  const twFwd = new Float64Array(N);
  const twInv = new Float64Array(N);
  let ti = 0;
  for (let len = 2;len <= N; len <<= 1) {
    const half = len >> 1, angle = TWO_PI / len;
    for (let j = 0;j < half; j++) {
      const s = Math.sin(j * angle);
      twRe[ti] = Math.cos(j * angle);
      twFwd[ti] = -s;
      twInv[ti] = s;
      ti++;
    }
  }
  const entry = { perm, twRe, twFwd, twInv };
  cCache.set(N, entry);
  return entry;
}
function cGetEntry(N) {
  if (N === cLastN)
    return cLastEntry;
  const entry = cCache.get(N) || cInit(N);
  cLastN = N;
  cLastEntry = entry;
  return entry;
}
function cTransform(re, im, inverse) {
  const N = re.length;
  if (N < 2 || N & N - 1)
    throw Error("Length must be a power of 2 (>= 2).");
  const entry = cGetEntry(N);
  const { perm, twRe } = entry;
  const twIm = inverse ? entry.twInv : entry.twFwd;
  for (let i = 0;i < N; i++) {
    const j = perm[i];
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  let ti = 0;
  for (let len = 2;len <= N; len <<= 1) {
    const half = len >> 1;
    for (let i = 0;i < N; i += len) {
      for (let j = 0;j < half; j++) {
        const wRe = twRe[ti + j], wIm = twIm[ti + j];
        const a = i + j, b = a + half;
        const tRe = wRe * re[b] - wIm * im[b];
        const tIm = wRe * im[b] + wIm * re[b];
        re[b] = re[a] - tRe;
        im[b] = im[a] - tIm;
        re[a] += tRe;
        im[a] += tIm;
      }
    }
    ti += half;
  }
  if (inverse) {
    const inv = 1 / N;
    for (let i = 0;i < N; i++) {
      re[i] *= inv;
      im[i] *= inv;
    }
  }
}
function cfft(re, im) {
  cTransform(re, im, false);
}
function cifft(re, im) {
  cTransform(re, im, true);
}
function fft(input, output) {
  const entry = transform(input);
  const N = input.length;
  const half = N >>> 1;
  const { x, complex } = entry;
  if (output) {
    const re = output[0], im = output[1];
    for (let k = 0;k <= half; k++)
      re[k] = x[k];
    im[0] = 0;
    im[half] = 0;
    for (let k = 1;k < half; k++)
      im[k] = x[N - k];
    return output;
  }
  const im = complex[1];
  im[0] = 0;
  im[half] = 0;
  for (let k = 1;k < half; k++)
    im[k] = x[N - k];
  return complex;
}

// vendor/web-audio-core/node_modules/web-audio-api/src/ConvolverNode.js
function nextPow2(n) {
  let p = 1;
  while (p < n)
    p <<= 1;
  return p;
}

class ConvolverNode extends AudioNode_default {
  #buffer = null;
  #normalize = true;
  #irChannels = null;
  #convState = null;
  get buffer() {
    return this.#buffer;
  }
  set buffer(val) {
    if (val !== null && val !== undefined) {
      let nch = val.numberOfChannels;
      if (nch < 1 || nch > 4 || nch === 3)
        throw DOMErr("ConvolverNode buffer must have 1, 2, or 4 channels", "NotSupportedError");
      if (val.sampleRate !== this.context.sampleRate)
        throw DOMErr("ConvolverNode buffer sampleRate must match context sampleRate", "NotSupportedError");
    }
    this.#buffer = val;
    this.#convState = null;
    if (val) {
      let nch = val.numberOfChannels;
      this.#irChannels = [];
      for (let c = 0;c < nch; c++) {
        this.#irChannels.push(new Float32Array(val.getChannelData(c)));
      }
      if (this.#normalize)
        this.#applyNormalization();
    } else {
      this.#irChannels = null;
    }
  }
  #applyNormalization() {
    if (!this.#irChannels)
      return;
    let irLen = this.#irChannels[0].length;
    let nch = this.#irChannels.length;
    let sum = 0;
    for (let c = 0;c < nch; c++) {
      let data = this.#irChannels[c];
      for (let i = 0;i < irLen; i++)
        sum += data[i] * data[i];
    }
    if (sum > 0) {
      let scale = 1 / Math.sqrt(sum);
      for (let c = 0;c < nch; c++) {
        let data = this.#irChannels[c];
        for (let i = 0;i < irLen; i++)
          data[i] *= scale;
      }
    }
  }
  get normalize() {
    return this.#normalize;
  }
  set normalize(val) {
    val = !!val;
    if (this.#normalize === val)
      return;
    this.#normalize = val;
    if (this.#buffer)
      this.buffer = this.#buffer;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    super(context, 1, 1, undefined, "clamped-max", "speakers");
    if (options.disableNormalization !== undefined)
      this.normalize = !options.disableNormalization;
    if (options.buffer !== undefined)
      this.buffer = options.buffer;
    this._outBuf = null;
    this._outCh = 0;
    this._applyOpts(options);
  }
  _validateChannelCount(val) {
    if (val > 2)
      throw DOMErr("channelCount cannot be greater than 2", "NotSupportedError");
  }
  _validateChannelCountMode(val) {
    if (val === "max")
      throw DOMErr("channelCountMode cannot be 'max'", "NotSupportedError");
  }
  #initConvState(convPairs) {
    let irLen = this.#irChannels[0].length;
    let segLen = BLOCK_SIZE;
    let fftSize = nextPow2(segLen + BLOCK_SIZE);
    let numSegs = Math.ceil(irLen / segLen);
    let pairStates = convPairs.map(([inIdx, irIdx, outIdx]) => {
      let irData = this.#irChannels[irIdx];
      let segFFTs = [];
      for (let s = 0;s < numSegs; s++) {
        let re = new Float64Array(fftSize);
        let im = new Float64Array(fftSize);
        let off = s * segLen;
        let end = Math.min(off + segLen, irData.length);
        for (let i = off;i < end; i++)
          re[i - off] = irData[i];
        cfft(re, im);
        segFFTs.push({ re, im });
      }
      return {
        inIdx,
        outIdx,
        segFFTs,
        inputFFTs: Array.from({ length: numSegs }, () => ({
          re: new Float64Array(fftSize),
          im: new Float64Array(fftSize)
        })),
        inputPos: 0,
        tail: new Float64Array(fftSize - BLOCK_SIZE)
      };
    });
    let prodRe = new Float64Array(fftSize);
    let prodIm = new Float64Array(fftSize);
    return { fftSize, numSegs, pairStates, prodRe, prodIm };
  }
  _tick() {
    super._tick();
    let inBuf = this._inputs[0]._tick();
    if (!this.#irChannels) {
      return inBuf;
    }
    let irCh = this.#irChannels.length;
    let inCh = inBuf.numberOfChannels;
    let outCh, convPairs;
    if (irCh === 1) {
      outCh = inCh;
      convPairs = [];
      for (let c = 0;c < inCh; c++)
        convPairs.push([c, 0, c]);
    } else if (irCh === 2) {
      outCh = 2;
      convPairs = [[0, 0, 0], [1, 1, 1]];
    } else {
      outCh = 2;
      convPairs = [[0, 0, 0], [0, 1, 1], [1, 2, 0], [1, 3, 1]];
    }
    if (outCh !== this._outCh) {
      this._outBuf = new AudioBuffer2(outCh, BLOCK_SIZE, this.context.sampleRate);
      this._outCh = outCh;
    }
    let stereoIn = null;
    if (irCh >= 2 && inCh === 1) {
      stereoIn = [inBuf.getChannelData(0), inBuf.getChannelData(0)];
    } else if (irCh >= 2 && inCh >= 2) {
      stereoIn = [inBuf.getChannelData(0), inBuf.getChannelData(1)];
    }
    if (!this.#convState) {
      this.#convState = this.#initConvState(convPairs);
    } else if (this.#convState.pairStates.length !== convPairs.length) {
      let existing = this.#convState.pairStates;
      let fresh = this.#initConvState(convPairs);
      for (let i = 0;i < Math.min(existing.length, fresh.pairStates.length); i++) {
        fresh.pairStates[i].tail.set(existing[i].tail);
        fresh.pairStates[i].inputPos = existing[i].inputPos;
        for (let s = 0;s < existing[i].inputFFTs.length; s++) {
          fresh.pairStates[i].inputFFTs[s].re.set(existing[i].inputFFTs[s].re);
          fresh.pairStates[i].inputFFTs[s].im.set(existing[i].inputFFTs[s].im);
        }
      }
      if (irCh === 1 && this.channelInterpretation === "speakers" && existing.length < fresh.pairStates.length && existing.length > 0) {
        let src = fresh.pairStates[0];
        for (let i = existing.length;i < fresh.pairStates.length; i++) {
          fresh.pairStates[i].tail.set(src.tail);
          fresh.pairStates[i].inputPos = src.inputPos;
          for (let s = 0;s < src.inputFFTs.length; s++) {
            fresh.pairStates[i].inputFFTs[s].re.set(src.inputFFTs[s].re);
            fresh.pairStates[i].inputFFTs[s].im.set(src.inputFFTs[s].im);
          }
        }
      }
      this.#convState = fresh;
    }
    let { fftSize, numSegs, pairStates, prodRe, prodIm } = this.#convState;
    for (let c = 0;c < outCh; c++) {
      this._outBuf.getChannelData(c).fill(0);
    }
    for (let ci = 0;ci < pairStates.length; ci++) {
      let ps = pairStates[ci];
      let inp;
      if (irCh === 1) {
        inp = inBuf.getChannelData(ps.inIdx);
      } else {
        inp = stereoIn[ps.inIdx];
      }
      let curFFT = ps.inputFFTs[ps.inputPos];
      curFFT.re.fill(0);
      curFFT.im.fill(0);
      for (let i = 0;i < BLOCK_SIZE; i++)
        curFFT.re[i] = inp[i];
      cfft(curFFT.re, curFFT.im);
      let f = Math.fround;
      prodRe.fill(0);
      prodIm.fill(0);
      for (let s = 0;s < numSegs; s++) {
        let idx = ((ps.inputPos - s) % numSegs + numSegs) % numSegs;
        let inFFT = ps.inputFFTs[idx];
        let irFFT = ps.segFFTs[s];
        for (let k = 0;k < fftSize; k++) {
          prodRe[k] += f(inFFT.re[k] * irFFT.re[k]) - f(inFFT.im[k] * irFFT.im[k]);
          prodIm[k] += f(inFFT.re[k] * irFFT.im[k]) + f(inFFT.im[k] * irFFT.re[k]);
        }
      }
      cifft(prodRe, prodIm);
      let out = this._outBuf.getChannelData(ps.outIdx);
      let tailLen = fftSize - BLOCK_SIZE;
      for (let i = 0;i < BLOCK_SIZE; i++) {
        out[i] = Math.fround(out[i] + Math.fround(prodRe[i] + ps.tail[i]));
      }
      for (let i = 0;i < tailLen; i++) {
        ps.tail[i] = prodRe[BLOCK_SIZE + i];
      }
      ps.inputPos = (ps.inputPos + 1) % numSegs;
    }
    return this._outBuf;
  }
}
var ConvolverNode_default = ConvolverNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/DynamicsCompressorNode.js
init_audio_buffer();

// vendor/web-audio-core/node_modules/audio-effect/dynamics/compressor.js
var { abs: abs2, exp: exp2, log, pow: pow3 } = Math;
var LN10_20 = Math.log(10) / 20;
var LOG10_20 = 20 / Math.log(10);
function compressor(data, params) {
  let threshold = params.threshold ?? -24;
  let ratio = params.ratio ?? 12;
  let attack = params.attack ?? 0.003;
  let release = params.release ?? 0.25;
  let knee = params.knee ?? 30;
  let makeupGain = params.makeupGain ?? 0;
  let fs = params.fs || 44100;
  let aA = attack > 0 ? exp2(-1 / (attack * fs)) : 0;
  let aR = release > 0 ? exp2(-1 / (release * fs)) : 0;
  let makeup = pow3(10, makeupGain / 20);
  let slope = 1 - 1 / ratio;
  let halfKnee = knee / 2;
  let kneeInv = knee > 0 ? 1 / (4 * knee) : 0;
  let channels = ArrayBuffer.isView(data) ? [data] : data;
  let nch = channels.length;
  let n = channels[0].length;
  let env = params._env ?? -120;
  let gainReduction = 0;
  for (let i = 0;i < n; i++) {
    let peak = 0;
    for (let c = 0;c < nch; c++) {
      let v = abs2(channels[c][i]);
      if (v > peak)
        peak = v;
    }
    let dB = peak > 0 ? LOG10_20 * log(peak) : -120;
    let coeff = dB > env ? aA : aR;
    env = coeff * env + (1 - coeff) * dB;
    let overshoot = env - threshold;
    gainReduction = 0;
    if (overshoot >= halfKnee) {
      gainReduction = overshoot * slope;
    } else if (overshoot > -halfKnee) {
      let x = overshoot + halfKnee;
      gainReduction = x * x * kneeInv * slope;
    }
    let gainLin = exp2(-gainReduction * LN10_20) * makeup;
    for (let c = 0;c < nch; c++)
      channels[c][i] *= gainLin;
  }
  params._env = env;
  params._reduction = -gainReduction;
  return data;
}

// vendor/web-audio-core/node_modules/web-audio-api/src/DynamicsCompressorNode.js
class DynamicsCompressorNode extends AudioNode_default {
  #threshold;
  #knee;
  #ratio;
  #attack;
  #release;
  #reduction = 0;
  #envelope = -120;
  get threshold() {
    return this.#threshold;
  }
  get knee() {
    return this.#knee;
  }
  get ratio() {
    return this.#ratio;
  }
  get attack() {
    return this.#attack;
  }
  get release() {
    return this.#release;
  }
  get reduction() {
    return this.#reduction;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    super(context, 1, 1, 2, "clamped-max", "speakers");
    this.#threshold = new AudioParam_default(this.context, Math.fround(options.threshold ?? -24), "k", -100, 0);
    this.#knee = new AudioParam_default(this.context, Math.fround(options.knee ?? 30), "k", 0, 40);
    this.#ratio = new AudioParam_default(this.context, Math.fround(options.ratio ?? 12), "k", 1, 20);
    this.#attack = new AudioParam_default(this.context, Math.fround(options.attack ?? 0.003), "k", 0, 1);
    this.#release = new AudioParam_default(this.context, Math.fround(options.release ?? 0.25), "k", 0, 1);
    this.#threshold._fixedRate = true;
    this.#knee._fixedRate = true;
    this.#ratio._fixedRate = true;
    this.#attack._fixedRate = true;
    this.#release._fixedRate = true;
    this._outBuf = null;
    this._outCh = 0;
    this._applyOpts(options);
  }
  _validateChannelCount(val) {
    if (val > 2)
      throw DOMErr("channelCount cannot be greater than 2", "NotSupportedError");
  }
  _validateChannelCountMode(val) {
    if (val === "max")
      throw DOMErr("channelCountMode cannot be 'max'", "NotSupportedError");
  }
  _tick() {
    super._tick();
    let inBuf = this._inputs[0]._tick();
    let ch = inBuf.numberOfChannels;
    let sr = this.context.sampleRate;
    let threshold = this.#threshold._tick()[0];
    let knee = this.#knee._tick()[0];
    let ratio = this.#ratio._tick()[0];
    let attack = this.#attack._tick()[0];
    let release = this.#release._tick()[0];
    if (ch !== this._outCh) {
      this._outBuf = new AudioBuffer2(ch, BLOCK_SIZE, sr);
      this._outCh = ch;
    }
    let channels = [];
    for (let c = 0;c < ch; c++) {
      let oc = this._outBuf.getChannelData(c);
      oc.set(inBuf.getChannelData(c));
      channels.push(oc);
    }
    let params = { threshold, knee, ratio, attack, release, fs: sr, _env: this.#envelope };
    compressor(channels, params);
    this.#envelope = params._env;
    this.#reduction = params._reduction ?? 0;
    return this._outBuf;
  }
}
var DynamicsCompressorNode_default = DynamicsCompressorNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/ChannelSplitterNode.js
init_audio_buffer();
class ChannelSplitterNode extends AudioNode_default {
  constructor(context, options = {}) {
    let numberOfOutputs = options?.numberOfOutputs ?? 6;
    if (numberOfOutputs < 1 || numberOfOutputs > 32)
      throw DOMErr(`numberOfOutputs (${numberOfOutputs}) is outside [1, 32]`, "IndexSizeError");
    let channelCount = options?.channelCount ?? numberOfOutputs;
    if (channelCount !== numberOfOutputs)
      throw DOMErr(`channelCount (${channelCount}) must equal numberOfOutputs (${numberOfOutputs})`, "InvalidStateError");
    let channelCountMode = options?.channelCountMode ?? "explicit";
    if (channelCountMode !== "explicit")
      throw DOMErr(`channelCountMode must be 'explicit'`, "InvalidStateError");
    let channelInterpretation = options?.channelInterpretation ?? "discrete";
    if (channelInterpretation !== "discrete")
      throw DOMErr(`channelInterpretation must be 'discrete'`, "InvalidStateError");
    super(context, 1, numberOfOutputs, numberOfOutputs, "explicit", "discrete");
    this._outBufs = Array.from({ length: numberOfOutputs }, () => new AudioBuffer2(1, BLOCK_SIZE, context.sampleRate));
    this._lastTickTime = -1;
  }
  _validateChannelCount(val) {
    if (val !== this.numberOfOutputs)
      throw DOMErr(`channelCount must equal numberOfOutputs (${this.numberOfOutputs})`, "InvalidStateError");
  }
  _validateChannelCountMode(val) {
    if (val !== "explicit")
      throw DOMErr(`channelCountMode must be 'explicit'`, "InvalidStateError");
  }
  _validateChannelInterpretation(val) {
    if (val !== "discrete")
      throw DOMErr(`channelInterpretation must be 'discrete'`, "InvalidStateError");
  }
  _tickOutput(outputIndex) {
    if (this._lastTickTime < this.context.currentTime) {
      this._lastTickTime = this.context.currentTime;
      super._tick();
      let inBuf = this._inputs[0]._tick();
      let nOut = this.numberOfOutputs;
      for (let i = 0;i < nOut; i++) {
        let out = this._outBufs[i].getChannelData(0);
        if (i < inBuf.numberOfChannels) {
          out.set(inBuf.getChannelData(i));
        } else {
          out.fill(0);
        }
      }
    }
    return this._outBufs[outputIndex] || this._outBufs[0];
  }
}
var ChannelSplitterNode_default = ChannelSplitterNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/ChannelMergerNode.js
init_audio_buffer();
class ChannelMergerNode extends AudioNode_default {
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    let numberOfInputs = options.numberOfInputs ?? 6;
    if (numberOfInputs < 1 || numberOfInputs > 32)
      throw DOMErr("numberOfInputs must be between 1 and 32", "IndexSizeError");
    super(context, numberOfInputs, 1, 1, "explicit", "speakers");
    this._outBuf = new AudioBuffer2(numberOfInputs, BLOCK_SIZE, context.sampleRate);
    this._applyOpts(options);
  }
  _validateChannelCount(val) {
    if (val !== 1)
      throw DOMErr("ChannelMergerNode channelCount must be 1", "InvalidStateError");
  }
  _validateChannelCountMode(val) {
    if (val !== "explicit")
      throw DOMErr("ChannelMergerNode channelCountMode must be explicit", "InvalidStateError");
  }
  _tick() {
    super._tick();
    let nInputs = this.numberOfInputs;
    for (let i = 0;i < nInputs; i++) {
      let inBuf = this._inputs[i]._tick();
      let src = inBuf.getChannelData(0);
      let dst = this._outBuf.getChannelData(i);
      for (let j = 0;j < BLOCK_SIZE; j++)
        dst[j] = src[j];
    }
    return this._outBuf;
  }
}
var ChannelMergerNode_default = ChannelMergerNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/AnalyserNode.js
class AnalyserNode extends AudioNode_default {
  #fftSize = 2048;
  #minDecibels = -100;
  #maxDecibels = -30;
  #smoothingTimeConstant = 0.8;
  #timeBuf;
  #writePos = 0;
  #prevSpectrum;
  #spectrum;
  #windowedBuf;
  get fftSize() {
    return this.#fftSize;
  }
  set fftSize(val) {
    if (val < 32 || val > 32768 || (val & val - 1) !== 0)
      throw DOMErr("fftSize must be power of 2 between 32 and 32768", "IndexSizeError");
    this.#fftSize = val;
    this._allocBuffers(val);
  }
  get frequencyBinCount() {
    return this.#fftSize / 2;
  }
  get minDecibels() {
    return this.#minDecibels;
  }
  set minDecibels(val) {
    if (val >= this.#maxDecibels)
      throw DOMErr("minDecibels must be less than maxDecibels", "IndexSizeError");
    this.#minDecibels = val;
  }
  get maxDecibels() {
    return this.#maxDecibels;
  }
  set maxDecibels(val) {
    if (val <= this.#minDecibels)
      throw DOMErr("maxDecibels must be greater than minDecibels", "IndexSizeError");
    this.#maxDecibels = val;
  }
  get smoothingTimeConstant() {
    return this.#smoothingTimeConstant;
  }
  set smoothingTimeConstant(val) {
    if (val < 0 || val > 1)
      throw DOMErr("smoothingTimeConstant must be between 0 and 1", "IndexSizeError");
    this.#smoothingTimeConstant = val;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    super(context, 1, 1, undefined, "max", "speakers");
    if (options.fftSize !== undefined)
      this.fftSize = options.fftSize;
    if (options.minDecibels !== undefined || options.maxDecibels !== undefined) {
      let min = options.minDecibels ?? this.#minDecibels;
      let max = options.maxDecibels ?? this.#maxDecibels;
      if (min >= max)
        throw DOMErr("minDecibels must be less than maxDecibels", "IndexSizeError");
      this.#minDecibels = min;
      this.#maxDecibels = max;
    }
    if (options.smoothingTimeConstant !== undefined)
      this.smoothingTimeConstant = options.smoothingTimeConstant;
    this._allocBuffers(this.#fftSize);
    this._applyOpts(options);
    context._tailNodes?.add(this);
  }
  _allocBuffers(n) {
    this.#timeBuf = new Float32Array(n);
    this.#prevSpectrum = new Float64Array(n / 2);
    this.#spectrum = new Float64Array(n / 2);
    this.#windowedBuf = new Float64Array(n);
    this.#writePos = 0;
  }
  _tick() {
    super._tick();
    let inBuf = this._inputs[0]._tick();
    let ch0 = inBuf.getChannelData(0);
    let n = this.#fftSize;
    for (let i = 0;i < BLOCK_SIZE; i++)
      this.#timeBuf[(this.#writePos + i) % n] = ch0[i];
    this.#writePos = (this.#writePos + BLOCK_SIZE) % n;
    return inBuf;
  }
  getFloatTimeDomainData(array) {
    let n = this.#fftSize;
    for (let i = 0;i < Math.min(array.length, n); i++)
      array[i] = this.#timeBuf[(this.#writePos + i) % n];
  }
  getByteTimeDomainData(array) {
    let n = this.#fftSize;
    for (let i = 0;i < Math.min(array.length, n); i++) {
      let val = this.#timeBuf[(this.#writePos + i) % n];
      array[i] = Math.max(0, Math.min(255, Math.round((val + 1) * 128)));
    }
  }
  getFloatFrequencyData(array) {
    let spectrum = this._computeSpectrum();
    let n = Math.min(array.length, spectrum.length);
    for (let i = 0;i < n; i++)
      array[i] = spectrum[i] > 0 ? 20 * Math.log10(spectrum[i]) : -120;
  }
  getByteFrequencyData(array) {
    let spectrum = this._computeSpectrum();
    let range = this.#maxDecibels - this.#minDecibels;
    let n = Math.min(array.length, spectrum.length);
    for (let i = 0;i < n; i++) {
      let dB = spectrum[i] > 0 ? 20 * Math.log10(spectrum[i]) : -120;
      let scaled = (dB - this.#minDecibels) / range;
      array[i] = Math.max(0, Math.min(255, Math.round(scaled * 255)));
    }
  }
  _computeSpectrum() {
    let n = this.#fftSize;
    let bins = n / 2;
    let windowed = this.#windowedBuf;
    for (let i = 0;i < n; i++) {
      let w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / n) + 0.08 * Math.cos(4 * Math.PI * i / n);
      windowed[i] = this.#timeBuf[(this.#writePos + i) % n] * w;
    }
    let [re, im] = fft(windowed);
    let smooth = this.#smoothingTimeConstant;
    let prev = this.#prevSpectrum;
    let spectrum = this.#spectrum;
    for (let i = 0;i < bins; i++) {
      let mag = Math.sqrt(re[i] * re[i] + im[i] * im[i]) / n;
      spectrum[i] = smooth * prev[i] + (1 - smooth) * mag;
      prev[i] = spectrum[i];
    }
    return spectrum;
  }
}
var AnalyserNode_default = AnalyserNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/ScriptProcessorNode.js
init_audio_buffer();

// vendor/web-audio-core/node_modules/audio-buffer/util.js
init_audio_buffer();
function slice(buffer, start, end) {
  let { numberOfChannels: nch, sampleRate: sr } = buffer;
  let sub = buffer.getChannelData(0).subarray(start, end);
  let buf = new AudioBuffer2(nch, sub.length, sr);
  buf.getChannelData(0).set(sub);
  for (let c = 1;c < nch; c++)
    buf.getChannelData(c).set(buffer.getChannelData(c).subarray(start, end));
  return buf;
}
function concat(...buffers) {
  if (buffers.length < 2)
    throw new TypeError("concat requires at least 2 buffers");
  let nch = buffers[0].numberOfChannels, sr = buffers[0].sampleRate;
  let totalLen = 0;
  for (let buf of buffers) {
    if (buf.sampleRate !== sr)
      throw Error("AudioBuffers must have same sampleRate");
    if (buf.numberOfChannels !== nch)
      throw Error("AudioBuffers must have same numberOfChannels");
    totalLen += buf.length;
  }
  let out = new AudioBuffer2(nch, totalLen, sr);
  for (let c = 0;c < nch; c++) {
    let ch = out.getChannelData(c), off = 0;
    for (let buf of buffers) {
      ch.set(buf.getChannelData(c), off);
      off += buf.length;
    }
  }
  return out;
}
function from(source, optOrFn, optIfFn) {
  let filler;
  if (typeof optOrFn === "function" || typeof optOrFn === "number") {
    filler = optOrFn;
    optOrFn = optIfFn;
  }
  let options = optOrFn || {};
  let sr = options.sampleRate || 44100;
  let nch = options.numberOfChannels;
  let copy = typeof filler !== "number";
  let buf;
  if (source == null)
    throw new TypeError("source must not be null or undefined");
  if (typeof source === "number")
    buf = new AudioBuffer2(nch || 1, source, sr);
  else if (source.getChannelData && source.numberOfChannels != null) {
    let n = source.numberOfChannels;
    buf = new AudioBuffer2(n, source.length, options.sampleRate || source.sampleRate);
    if (copy)
      for (let c = 0;c < n; c++)
        buf.getChannelData(c).set(source.getChannelData(c));
  } else if (ArrayBuffer.isView(source)) {
    buf = new AudioBuffer2(1, source.length, sr);
    if (copy)
      buf.getChannelData(0).set(source);
  } else if (source instanceof ArrayBuffer) {
    let data = new Float32Array(source);
    nch = nch || 1;
    let len = Math.floor(data.length / nch);
    buf = new AudioBuffer2(nch, len, sr);
    if (copy)
      for (let c = 0;c < nch; c++)
        buf.getChannelData(c).set(data.subarray(c * len, (c + 1) * len));
  } else if (Array.isArray(source)) {
    if (!source.length)
      throw new TypeError("source array must be non-empty");
    if (Array.isArray(source[0]) || ArrayBuffer.isView(source[0])) {
      buf = new AudioBuffer2(source.length, source[0].length, sr);
      if (copy)
        for (let c = 0;c < source.length; c++)
          buf.getChannelData(c).set(source[c]);
    } else {
      buf = new AudioBuffer2(1, source.length, sr);
      if (copy)
        buf.getChannelData(0).set(source);
    }
  } else if (typeof source === "object" && source.length != null)
    buf = new AudioBuffer2(source.numberOfChannels || nch || 1, source.length, source.sampleRate || sr);
  else
    throw new TypeError("Unsupported source type");
  return filler != null ? fill2(buf, filler) : buf;
}
function fill2(buffer, value, start = 0, end = buffer.length) {
  if (typeof value === "function") {
    for (let c = 0;c < buffer.numberOfChannels; c++) {
      let ch = buffer.getChannelData(c);
      for (let i = start;i < end; i++)
        ch[i] = value(ch[i], i, c, ch);
    }
  } else {
    for (let ch of buffer)
      ch.fill(value, start, end);
  }
  return buffer;
}
var S = 1 / Math.SQRT2;

// vendor/web-audio-core/node_modules/web-audio-api/src/ScriptProcessorNode.js
class ScriptProcessorNode extends AudioNode_default {
  #bufferSize;
  get bufferSize() {
    return this.#bufferSize;
  }
  constructor(context, bufferSize, numberOfInputChannels, numberOfOutputChannels) {
    if (bufferSize === 0)
      bufferSize = 4096;
    if (![256, 512, 1024, 2048, 4096, 8192, 16384].includes(bufferSize))
      throw new Error("invalid bufferSize");
    super(context, 1, 1, numberOfInputChannels, "explicit", "speakers");
    this.numberOfOutputChannels = numberOfOutputChannels;
    this.#bufferSize = bufferSize;
  }
  set onaudioprocess(onaudioprocess) {
    let inputBuffer = null;
    let outputBuffer = null;
    let frameCount = 0;
    let latency = 2 * this.#bufferSize;
    this._tick = function() {
      AudioNode_default.prototype._tick.call(this);
      let inBlock = this._inputs[0]._tick();
      let cloned = from(inBlock);
      inputBuffer = inputBuffer ? concat(inputBuffer, cloned) : cloned;
      if (inputBuffer.length === this.bufferSize) {
        let event = this._processingEvent(inputBuffer);
        onaudioprocess(event);
        inputBuffer = null;
        outputBuffer = outputBuffer ? concat(outputBuffer, event.outputBuffer) : event.outputBuffer;
      } else if (inputBuffer.length >= this.bufferSize)
        throw new Error("this shouldnt happen");
      frameCount += BLOCK_SIZE;
      if (frameCount > latency && outputBuffer && outputBuffer.length >= BLOCK_SIZE) {
        let returned = slice(outputBuffer, 0, BLOCK_SIZE);
        outputBuffer = outputBuffer.length > BLOCK_SIZE ? slice(outputBuffer, BLOCK_SIZE) : null;
        return returned;
      }
      return new AudioBuffer2(this.numberOfOutputChannels, BLOCK_SIZE, this.context.sampleRate);
    };
  }
  _processingEvent(inBuffer) {
    return new AudioProcessingEvent(this.context.currentTime, inBuffer, new AudioBuffer2(this.numberOfOutputChannels, this.bufferSize, this.context.sampleRate));
  }
  _tick() {
    super._tick();
    return new AudioBuffer2(this.numberOfOutputChannels, BLOCK_SIZE, this.context.sampleRate);
  }
}

class AudioProcessingEvent {
  constructor(playbackTime, inputBuffer, outputBuffer) {
    this.playbackTime = playbackTime;
    this.inputBuffer = inputBuffer;
    this.outputBuffer = outputBuffer;
  }
}
var ScriptProcessorNode_default = ScriptProcessorNode;

// vendor/web-audio-core/node_modules/web-audio-api/src/PannerNode/PannerNode.js
init_audio_buffer();

// vendor/web-audio-core/node_modules/web-audio-api/src/PannerNode/DistanceEffect.js
var DistanceModelType = {
  inverse: "inverse",
  linear: "linear",
  exponential: "exponential"
};

class DistanceEffect {
  #model = "inverse";
  #clamped = true;
  #refDistance = 1;
  #maxDistance = 1e4;
  #rolloffFactor = 1;
  get model() {
    return this.#model;
  }
  setModel(model, clamped) {
    if (!DistanceModelType[model])
      return;
    this.#model = model;
    this.#clamped = clamped;
  }
  get refDistance() {
    return this.#refDistance;
  }
  set refDistance(v) {
    if (!Number.isFinite(v) || v < 0)
      throw new RangeError("refDistance must be non-negative and finite");
    this.#refDistance = v;
  }
  get maxDistance() {
    return this.#maxDistance;
  }
  set maxDistance(v) {
    if (!Number.isFinite(v) || v <= 0)
      throw new RangeError("maxDistance must be positive and finite");
    this.#maxDistance = v;
  }
  get rolloffFactor() {
    return this.#rolloffFactor;
  }
  set rolloffFactor(v) {
    if (!Number.isFinite(v) || v < 0)
      throw new RangeError("rolloffFactor must be non-negative and finite");
    this.#rolloffFactor = v;
  }
  gain(distance) {
    distance = Math.min(distance, this.#maxDistance);
    if (this.#clamped)
      distance = Math.max(distance, this.#refDistance);
    switch (this.#model) {
      case "linear":
        let rolloff = Math.min(Math.max(this.#rolloffFactor, 0), 1);
        return 1 - rolloff * (distance - this.#refDistance) / (this.#maxDistance - this.#refDistance);
      case "inverse":
        return this.#refDistance / (this.#refDistance + this.#rolloffFactor * (distance - this.#refDistance));
      case "exponential":
        return Math.pow(distance / this.#refDistance, -this.#rolloffFactor);
      default:
        throw new TypeError("Invalid distance model");
    }
  }
}
var DistanceEffect_default = DistanceEffect;

// vendor/web-audio-core/node_modules/web-audio-api/src/PannerNode/ConeEffect.js
class ConeEffect {
  #innerAngle = 360;
  #outerAngle = 360;
  #outerGain = 0;
  get innerAngle() {
    return this.#innerAngle;
  }
  set innerAngle(v) {
    if (!Number.isFinite(v))
      throw new TypeError("Invalid coneInnerAngle");
    this.#innerAngle = v;
  }
  get outerAngle() {
    return this.#outerAngle;
  }
  set outerAngle(v) {
    if (!Number.isFinite(v))
      throw new TypeError("Invalid coneOuterAngle");
    this.#outerAngle = v;
  }
  get outerGain() {
    return this.#outerGain;
  }
  set outerGain(v) {
    if (!Number.isFinite(v))
      throw new TypeError("Invalid coneOuterGain");
    if (v < 0 || v > 1)
      throw DOMErr("Invalid coneOuterGain", "InvalidStateError");
    this.#outerGain = v;
  }
  gain(sourcePosition, sourceOrientation, listenerPosition, scratch) {
    if (sourceOrientation.isZero() || this.#innerAngle === 360 && this.#outerAngle === 360)
      return 1;
    let sourceToListener = scratch.setFrom(listenerPosition).subFrom(sourcePosition);
    let absAngle = Math.abs(rad2deg(sourceToListener.angleBetween(sourceOrientation)));
    let absInner = Math.abs(this.#innerAngle) / 2;
    let absOuter = Math.abs(this.#outerAngle) / 2;
    if (absAngle <= absInner)
      return 1;
    if (absAngle >= absOuter)
      return this.#outerGain;
    let x = (absAngle - absInner) / (absOuter - absInner);
    return 1 - x + this.#outerGain * x;
  }
}
var ConeEffect_default = ConeEffect;

// vendor/web-audio-core/node_modules/web-audio-api/src/PannerNode/PannerNode.js
var PANNING_MODELS = { equalpower: "equalpower", HRTF: "HRTF" };

class PannerNode extends AudioNode_default {
  #positionX;
  #positionY;
  #positionZ;
  #orientationX;
  #orientationY;
  #orientationZ;
  #panningModel = "equalpower";
  get positionX() {
    return this.#positionX;
  }
  get positionY() {
    return this.#positionY;
  }
  get positionZ() {
    return this.#positionZ;
  }
  get orientationX() {
    return this.#orientationX;
  }
  get orientationY() {
    return this.#orientationY;
  }
  get orientationZ() {
    return this.#orientationZ;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    super(context, 1, 1, 2, "clamped-max", "speakers");
    this._listener = context.listener;
    this._distanceEffect = new DistanceEffect_default;
    this._coneEffect = new ConeEffect_default;
    this._outBuf = new AudioBuffer2(2, BLOCK_SIZE, context.sampleRate);
    this._s0 = new FloatPoint3D_default;
    this._s1 = new FloatPoint3D_default;
    this._s2 = new FloatPoint3D_default;
    this._s3 = new FloatPoint3D_default;
    this._s4 = new FloatPoint3D_default;
    this._s5 = new FloatPoint3D_default;
    this._s6 = new FloatPoint3D_default;
    this._s7 = new FloatPoint3D_default;
    this.#positionX = new AudioParam_default(this.context, options.positionX ?? 0, "a");
    this.#positionY = new AudioParam_default(this.context, options.positionY ?? 0, "a");
    this.#positionZ = new AudioParam_default(this.context, options.positionZ ?? 0, "a");
    this.#orientationX = new AudioParam_default(this.context, options.orientationX ?? 1, "a");
    this.#orientationY = new AudioParam_default(this.context, options.orientationY ?? 0, "a");
    this.#orientationZ = new AudioParam_default(this.context, options.orientationZ ?? 0, "a");
    this._position = new FloatPoint3D_default(this.#positionX.value, this.#positionY.value, this.#positionZ.value);
    this._orientation = new FloatPoint3D_default(this.#orientationX.value, this.#orientationY.value, this.#orientationZ.value);
    if (options.panningModel !== undefined)
      this.panningModel = options.panningModel;
    if (options.distanceModel !== undefined)
      this.distanceModel = options.distanceModel;
    if (options.refDistance !== undefined)
      this.refDistance = options.refDistance;
    if (options.maxDistance !== undefined)
      this.maxDistance = options.maxDistance;
    if (options.rolloffFactor !== undefined)
      this.rolloffFactor = options.rolloffFactor;
    if (options.coneInnerAngle !== undefined)
      this.coneInnerAngle = options.coneInnerAngle;
    if (options.coneOuterAngle !== undefined)
      this.coneOuterAngle = options.coneOuterAngle;
    if (options.coneOuterGain !== undefined)
      this.coneOuterGain = options.coneOuterGain;
    this._applyOpts(options);
  }
  _validateChannelCount(val) {
    if (val !== 1 && val !== 2)
      throw DOMErr(`The channelCount provided (${val}) is outside the range [1, 2].`, "NotSupportedError");
  }
  _validateChannelCountMode(val) {
    if (val === "max")
      throw DOMErr(`Panner: 'max' is not allowed`, "NotSupportedError");
  }
  get distanceModel() {
    return this._distanceEffect.model;
  }
  set distanceModel(val) {
    this._distanceEffect.setModel(val, true);
  }
  get panningModel() {
    return this.#panningModel;
  }
  set panningModel(val) {
    if (!PANNING_MODELS[val])
      return;
    this.#panningModel = val;
  }
  get refDistance() {
    return this._distanceEffect.refDistance;
  }
  set refDistance(val) {
    this._distanceEffect.refDistance = val;
  }
  get maxDistance() {
    return this._distanceEffect.maxDistance;
  }
  set maxDistance(val) {
    this._distanceEffect.maxDistance = val;
  }
  get rolloffFactor() {
    return this._distanceEffect.rolloffFactor;
  }
  set rolloffFactor(val) {
    this._distanceEffect.rolloffFactor = val;
  }
  get coneInnerAngle() {
    return this._coneEffect.innerAngle;
  }
  set coneInnerAngle(val) {
    this._coneEffect.innerAngle = val;
  }
  get coneOuterAngle() {
    return this._coneEffect.outerAngle;
  }
  set coneOuterAngle(val) {
    this._coneEffect.outerAngle = val;
  }
  get coneOuterGain() {
    return this._coneEffect.outerGain;
  }
  set coneOuterGain(val) {
    this._coneEffect.outerGain = val;
  }
  setOrientation(x, y, z) {
    if (arguments.length !== 3)
      throw new TypeError(`Failed to execute 'setOrientation' on 'PannerNode': 3 arguments required, but only ${arguments.length} present.`);
    if (!(isFinite(Math.fround(x)) && isFinite(Math.fround(y)) && isFinite(Math.fround(z))))
      throw new TypeError(`Failed to execute 'setOrientation' on 'PannerNode': The provided float value is non-finite.`);
    this.#orientationX.value = x;
    this.#orientationY.value = y;
    this.#orientationZ.value = z;
  }
  setPosition(x, y, z) {
    if (arguments.length !== 3)
      throw new TypeError(`Failed to execute 'setPosition' on 'PannerNode': 3 arguments required, but only ${arguments.length} present.`);
    if (!(isFinite(Math.fround(x)) && isFinite(Math.fround(y)) && isFinite(Math.fround(z))))
      throw new TypeError(`Failed to execute 'setPosition' on 'PannerNode': The provided float value is non-finite.`);
    this.#positionX.value = x;
    this.#positionY.value = y;
    this.#positionZ.value = z;
  }
  _tick() {
    super._tick();
    let outL = this._outBuf.getChannelData(0);
    let outR = this._outBuf.getChannelData(1);
    if (!this.panningModel) {
      outL.fill(0);
      outR.fill(0);
      return this._outBuf;
    }
    outL.fill(0);
    outR.fill(0);
    let px = this.#positionX._tick();
    let py = this.#positionY._tick();
    let pz = this.#positionZ._tick();
    let ox = this.#orientationX._tick();
    let oy = this.#orientationY._tick();
    let oz = this.#orientationZ._tick();
    let listener = this._listener._tick();
    let listenerPos = listener.position;
    let listenerFwd = listener.orientation;
    let listenerUp = listener.upVector;
    let inBuff = this._inputs[0]._tick();
    let numInputCh = inBuff.numberOfChannels;
    let srcL = inBuff.getChannelData(0);
    let srcR = numInputCh > 1 ? inBuff.getChannelData(1) : srcL;
    let pos = this._s0;
    let orient = this._s1;
    for (let i = 0;i < BLOCK_SIZE; i++) {
      pos.set(px[i], py[i], pz[i]);
      orient.set(ox[i], oy[i], oz[i]);
      let { azimuth } = this._calculateAzimuthElevation(pos, listenerPos, listenerFwd, listenerUp);
      let { gainL, gainR } = this._equalPowerGains(azimuth, numInputCh);
      if (numInputCh === 1) {
        outL[i] = srcL[i] * gainL;
        outR[i] = srcL[i] * gainR;
      } else {
        if (azimuth <= 0) {
          outL[i] = srcL[i] + srcR[i] * gainL;
          outR[i] = srcR[i] * gainR;
        } else {
          outL[i] = srcL[i] * gainL;
          outR[i] = srcR[i] + srcL[i] * gainR;
        }
      }
      let dist = pos.distanceTo(listenerPos);
      let totalGain = Math.fround(this._distanceEffect.gain(dist) * this._coneEffect.gain(pos, orient, listenerPos, this._s7));
      outL[i] *= totalGain;
      outR[i] *= totalGain;
    }
    this._position.set(px[BLOCK_SIZE - 1], py[BLOCK_SIZE - 1], pz[BLOCK_SIZE - 1]);
    this._orientation.set(ox[BLOCK_SIZE - 1], oy[BLOCK_SIZE - 1], oz[BLOCK_SIZE - 1]);
    return this._outBuf;
  }
  _equalPowerGains(azimuth, numChannels) {
    azimuth = clampTo(azimuth, -180, 180);
    if (azimuth < -90)
      azimuth = -180 - azimuth;
    else if (azimuth > 90)
      azimuth = 180 - azimuth;
    let panPosition;
    if (numChannels === 1) {
      panPosition = (azimuth + 90) / 180;
    } else {
      if (azimuth <= 0)
        panPosition = (azimuth + 90) / 90;
      else
        panPosition = azimuth / 90;
    }
    let panRadius = Math.PI / 2 * panPosition;
    return { gainL: Math.cos(panRadius), gainR: Math.sin(panRadius) };
  }
  _calculateAzimuthElevation(position, listenerPosition, listenerOrientation, listenerUpVector) {
    let sourceListener = this._s2.setFrom(position).subFrom(listenerPosition);
    sourceListener.normalize();
    if (sourceListener.isZero())
      return { azimuth: 0, elevation: 0 };
    let listenerRight = listenerOrientation.crossInto(listenerUpVector, this._s3);
    listenerRight.normalize();
    let listenerFrontNorm = this._s4.setFrom(listenerOrientation);
    listenerFrontNorm.normalize();
    let up = listenerRight.crossInto(listenerFrontNorm, this._s5);
    let upProjection = sourceListener.dot(up);
    let projectedSource = this._s6.setFrom(up).mulSelf(upProjection);
    projectedSource.set(sourceListener.x - projectedSource.x, sourceListener.y - projectedSource.y, sourceListener.z - projectedSource.z);
    if (projectedSource.isZero())
      return { azimuth: 0, elevation: 0 };
    projectedSource.normalize();
    let azimuth = rad2deg(projectedSource.angleBetween(listenerRight));
    azimuth = fixNANs(azimuth);
    if (projectedSource.dot(listenerFrontNorm) < 0)
      azimuth = 360 - azimuth;
    azimuth = azimuth >= 0 && azimuth <= 270 ? 90 - azimuth : 450 - azimuth;
    let elevation = 90 - rad2deg(sourceListener.angleBetween(up));
    elevation = fixNANs(elevation);
    if (elevation > 90)
      elevation = 180 - elevation;
    else if (elevation < -90)
      elevation = -180 - elevation;
    return { azimuth, elevation };
  }
}
var PannerNode_default = PannerNode;
// vendor/web-audio-core/node_modules/web-audio-api/src/AudioWorklet.js
init_audio_buffer();
var _pendingPort = null;
var _CONSUMED = Symbol("consumed");

class AudioWorkletProcessor {
  constructor() {
    if (_pendingPort === _CONSUMED)
      throw new TypeError("AudioWorkletProcessor constructor may only be called once per node construction");
    this.port = _pendingPort;
    if (_pendingPort !== null)
      _pendingPort = _CONSUMED;
  }
  static get parameterDescriptors() {
    return [];
  }
}

class AudioWorkletGlobalScope {
  #processors = new Map;
  #context;
  port = null;
  constructor(context) {
    this.#context = context;
  }
  get sampleRate() {
    return this.#context.sampleRate;
  }
  get currentTime() {
    return this.#context.currentTime;
  }
  get currentFrame() {
    return this.#context._frame;
  }
  get AudioWorkletProcessor() {
    return AudioWorkletProcessor;
  }
  registerProcessor(name, processorClass) {
    if (this.#processors.has(name))
      throw new DOMException(`Processor "${name}" already registered`, "NotSupportedError");
    if (!(processorClass.prototype instanceof AudioWorkletProcessor) && processorClass !== AudioWorkletProcessor)
      throw new TypeError("processorClass must extend AudioWorkletProcessor");
    let descriptors = processorClass.parameterDescriptors;
    if (descriptors !== undefined) {
      if (descriptors == null || typeof descriptors[Symbol.iterator] !== "function")
        throw new TypeError("parameterDescriptors must be iterable");
      let names = new Set;
      for (let d of descriptors) {
        if (names.has(d.name))
          throw new DOMException(`Duplicate parameter name "${d.name}"`, "NotSupportedError");
        names.add(d.name);
        let min = d.minValue ?? -340282350000000000000000000000000000000;
        let max = d.maxValue ?? 340282350000000000000000000000000000000;
        let def = d.defaultValue ?? 0;
        if (def < min || def > max)
          throw new DOMException(`defaultValue ${def} out of range [${min}, ${max}]`, "InvalidStateError");
      }
    }
    this.#processors.set(name, processorClass);
  }
  _getProcessor(name) {
    let cls = this.#processors.get(name);
    if (!cls)
      throw new DOMException(`Processor "${name}" not registered`, "InvalidStateError");
    return cls;
  }
}
function _isConstant(arr) {
  let v = arr[0];
  for (let i = 1;i < arr.length; i++)
    if (arr[i] !== v)
      return false;
  return true;
}

class AudioWorkletNode extends AudioNode_default {
  #processor;
  #paramMap = new Map;
  #alive = true;
  #nodePort;
  #onprocessorerror;
  #procPort;
  #dynamicOutput;
  get port() {
    return this.#nodePort;
  }
  get parameters() {
    return this.#paramMap;
  }
  get onprocessorerror() {
    return this.#onprocessorerror;
  }
  set onprocessorerror(fn) {
    if (this.#onprocessorerror)
      this.removeEventListener("processorerror", this.#onprocessorerror);
    this.#onprocessorerror = fn;
    if (fn)
      this.addEventListener("processorerror", fn);
  }
  constructor(context, processorName, options) {
    options = AudioNode_default._checkOpts(options);
    let numberOfInputs = options.numberOfInputs ?? 1;
    let numberOfOutputs = options.numberOfOutputs ?? 1;
    let dynamicOutput = !options.outputChannelCount;
    let outputChannelCount = options.outputChannelCount ?? [1];
    let channelCount = options.channelCount ?? (dynamicOutput ? 2 : outputChannelCount[0] ?? 2);
    while (outputChannelCount.length < numberOfOutputs)
      outputChannelCount.push(dynamicOutput ? 1 : channelCount);
    if (outputChannelCount.length > numberOfOutputs)
      outputChannelCount = outputChannelCount.slice(0, numberOfOutputs);
    super(context, numberOfInputs, numberOfOutputs, channelCount, "max", "speakers");
    this._applyOpts(options);
    this.#dynamicOutput = dynamicOutput;
    this.#onprocessorerror = null;
    let scope = context._workletScope;
    if (!scope)
      throw new Error("No AudioWorklet scope — call context.audioWorklet.addModule() first");
    let ProcessorClass = scope._getProcessor(processorName);
    let channel = context._createMessageChannel ? context._createMessageChannel() : new MessageChannel;
    this.#nodePort = channel.port1;
    this.#procPort = channel.port2;
    let procOptions = { numberOfInputs, numberOfOutputs };
    if (options.outputChannelCount)
      procOptions.outputChannelCount = outputChannelCount.slice();
    if (options.parameterData)
      procOptions.parameterData = options.parameterData;
    if (options.processorOptions !== undefined)
      procOptions.processorOptions = options.processorOptions;
    _pendingPort = this.#procPort;
    try {
      this.#processor = new ProcessorClass(procOptions);
    } catch (e) {
      queueMicrotask(() => {
        let ev = new (this.context._ErrorEvent || globalThis.ErrorEvent || Event)("processorerror", { error: e, message: e?.message });
        this.dispatchEvent(ev);
      });
      this.#processor = null;
    }
    _pendingPort = null;
    let descriptors = ProcessorClass.parameterDescriptors || [];
    let parameterData = options.parameterData || {};
    for (let desc of descriptors) {
      let param = new AudioParam_default(context, desc.defaultValue ?? 0, desc.automationRate === "k-rate" ? "k" : "a", desc.minValue, desc.maxValue);
      if (parameterData[desc.name] !== undefined)
        param.value = parameterData[desc.name];
      this.#paramMap.set(desc.name, param);
    }
    this._outBufs = outputChannelCount.map((ch) => new AudioBuffer2(ch, BLOCK_SIZE, context.sampleRate));
    if (context._tailNodes)
      context._tailNodes.add(this);
  }
  _tick() {
    super._tick();
    let outBuf = this._outBufs[0] || null;
    if (!this.#alive) {
      if (outBuf)
        for (let ch = 0;ch < outBuf.numberOfChannels; ch++)
          outBuf.getChannelData(ch).fill(0);
      return outBuf;
    }
    let inputs = [];
    for (let i = 0;i < this.numberOfInputs; i++) {
      if (this._inputs[i].sources.length === 0) {
        inputs.push(Object.freeze([]));
      } else {
        let sources = this._inputs[i].sources;
        let allEndedBefore = sources.every((s) => s.node && s.node._ended);
        let buf = this._inputs[i]._tick();
        if (allEndedBefore) {
          inputs.push(Object.freeze([]));
        } else {
          let chArrays = [];
          for (let ch = 0;ch < buf.numberOfChannels; ch++)
            chArrays.push(buf.getChannelData(ch));
          inputs.push(Object.freeze(chArrays));
        }
      }
    }
    Object.freeze(inputs);
    if (this.#dynamicOutput && this.numberOfOutputs > 0 && this.numberOfInputs > 0) {
      let inCh = inputs[0].length || 1;
      if (this._outBufs[0].numberOfChannels !== inCh)
        this._outBufs[0] = new AudioBuffer2(inCh, BLOCK_SIZE, this.context.sampleRate);
    }
    outBuf = this._outBufs[0] || null;
    let outputs = [];
    for (let i = 0;i < this.numberOfOutputs; i++) {
      let buf = this._outBufs[i];
      let chArrays = [];
      for (let ch = 0;ch < buf.numberOfChannels; ch++) {
        let d = buf.getChannelData(ch);
        d.fill(0);
        chArrays.push(d);
      }
      outputs.push(Object.freeze(chArrays));
    }
    Object.freeze(outputs);
    let parameters = {};
    let paramError = false;
    for (let [name, param] of this.#paramMap) {
      let vals = param._tick();
      let arr;
      if (param.automationRate === "k-rate") {
        arr = new Float32Array([vals[0]]);
      } else if (param._input.sources.length === 0 && _isConstant(vals)) {
        arr = new Float32Array([vals[0]]);
      } else {
        arr = vals;
      }
      try {
        parameters[name] = arr;
      } catch {
        paramError = true;
      }
    }
    if (paramError) {
      this.#alive = false;
      return outBuf;
    }
    if (!this.#processor)
      return outBuf;
    let keepAlive;
    try {
      let processFn = this.#processor.process;
      if (typeof processFn !== "function") {
        let e = new TypeError("process is not a function");
        let ev = new (this.context._ErrorEvent || globalThis.ErrorEvent || Event)("processorerror", { error: e, message: e.message });
        this.dispatchEvent(ev);
        this.#alive = false;
        if (this.context._tailNodes)
          this.context._tailNodes.delete(this);
        return outBuf;
      }
      keepAlive = processFn.call(this.#processor, inputs, outputs, parameters);
    } catch (e) {
      let ev = new (this.context._ErrorEvent || globalThis.ErrorEvent || Event)("processorerror", { error: e, message: e?.message });
      this.dispatchEvent(ev);
      this.#alive = false;
      if (this.context._tailNodes)
        this.context._tailNodes.delete(this);
      return outBuf;
    }
    if (!keepAlive) {
      this.#alive = false;
      if (this.context._tailNodes)
        this.context._tailNodes.delete(this);
    }
    return outBuf;
  }
}

class AudioWorklet {
  #scope;
  #context;
  #loadedModules = new Map;
  #port;
  constructor(context) {
    this.#context = context;
    this.#scope = new AudioWorkletGlobalScope(context);
    context._workletScope = this.#scope;
  }
  #wirePort() {
    if (this.#port)
      return;
    let channel = this.#context._createMessageChannel ? this.#context._createMessageChannel() : new MessageChannel;
    this.#port = channel.port1;
    this.#scope.port = channel.port2;
  }
  get port() {
    this.#wirePort();
    return this.#port;
  }
  async addModule(moduleOrSetup) {
    this.#wirePort();
    if (typeof moduleOrSetup === "function") {
      return moduleOrSetup(this.#scope);
    }
    if (typeof moduleOrSetup !== "string")
      throw new TypeError("addModule requires a URL string or setup function");
    if (this.#loadedModules.has(moduleOrSetup))
      return this.#loadedModules.get(moduleOrSetup);
    const loading = Promise.resolve().then(() => this.#readModule(moduleOrSetup)).then((code) => {
      const ctx = this.#context, scope = this.#scope;
      const scopeObj = {
        __proto__: null,
        get currentTime() {
          return ctx.currentTime;
        },
        get currentFrame() {
          return ctx._frame;
        },
        registerProcessor: (name, cls) => scope.registerProcessor(name, cls),
        AudioWorkletProcessor,
        sampleRate: ctx.sampleRate,
        port: scope.port
      };
      if (ctx._evaluateWorkletModule)
        ctx._evaluateWorkletModule(code, scopeObj);
      else
        evaluateWorkletModule(code, scopeObj);
    });
    this.#loadedModules.set(moduleOrSetup, loading);
    return loading;
  }
  #readModule(url) {
    if (this.#context._readModule)
      return this.#context._readModule(url);
    return readWorkletModule(url, this.#context._basePath);
  }
  get _scope() {
    return this.#scope;
  }
}

// vendor/web-audio-core/node_modules/web-audio-api/src/MediaStreamAudioSourceNode.js
init_audio_buffer();

// vendor/web-audio-core/node_modules/@audio/resample-polyphase/polyphase.js
var ZC = 16;
var tapsFor = (L, M) => 2 * Math.ceil(ZC * Math.max(1, M / L));
function i02(x) {
  let s = 1, t = 1, k = 0;
  while (t > 0.000000000001 * s) {
    k++;
    t *= (x / (2 * k)) ** 2;
    s += t;
  }
  return s;
}
var gcd = (a, b) => b ? gcd(b, a % b) : a;
function design(L, M, taps) {
  let n = taps * L, D = taps >> 1;
  let c = L * D;
  let fc = Math.min(1, L / M) / L;
  let beta = 8.6;
  let ib = i02(beta);
  let proto = new Float64Array(n);
  for (let i = 0;i < n; i++) {
    let x = i - c;
    let sinc = x === 0 ? 1 : Math.sin(Math.PI * fc * x) / (Math.PI * fc * x);
    let r = (i - c) / c;
    proto[i] = fc * L * sinc * i02(beta * Math.sqrt(Math.max(0, 1 - r * r))) / ib;
  }
  let phases = [];
  for (let p = 0;p < L; p++) {
    let h = new Float32Array(taps);
    for (let k = 0;k < taps; k++)
      h[k] = proto[k * L + p];
    phases.push(h);
  }
  return phases;
}
function stream({ from, to } = {}) {
  if (!(from > 0) || !(to > 0))
    throw new RangeError("resample: from/to must be positive sample rates");
  let g = gcd(Math.round(from), Math.round(to));
  let L = Math.round(to) / g, M = Math.round(from) / g;
  let taps = from === to ? 0 : tapsFor(L, M), D = taps >> 1;
  let phases = taps ? design(L, M, taps) : null;
  let hist = new Float32Array(taps);
  let consumed = 0;
  let m = 0;
  function run(data, avail) {
    if (!phases)
      return Float32Array.from(data);
    let out = [];
    while (Math.floor(m * M / L) + D < avail) {
      let up = m * M;
      let base = Math.floor(up / L) + D;
      let h = phases[up % L], sum = 0;
      for (let k = 0;k < taps; k++) {
        let idx = base - k;
        if (idx < 0)
          break;
        let rel = idx - consumed;
        sum += h[k] * (rel >= 0 ? data[rel] : hist[taps + rel]);
      }
      out.push(sum);
      m++;
    }
    if (data.length >= taps)
      hist.set(data.subarray(data.length - taps));
    else {
      hist.copyWithin(0, data.length);
      hist.set(data, taps - data.length);
    }
    consumed += data.length;
    return Float32Array.from(out);
  }
  return {
    write: (chunk) => run(chunk, consumed + chunk.length),
    flush() {
      let expect = Math.round(consumed * L / M);
      let pad = new Float32Array(taps);
      let tail = run(pad, consumed + taps + D);
      return tail.subarray(0, Math.max(0, expect - (m - tail.length)));
    }
  };
}
function polyphase(data, opts = {}) {
  let s = stream(opts);
  let a = s.write(data), b = s.flush();
  let n = Math.round(data.length * (opts.to / opts.from));
  let out = new Float32Array(n);
  out.set(a.subarray(0, Math.min(a.length, n)));
  if (a.length < n)
    out.set(b.subarray(0, Math.min(b.length, n - a.length)), a.length);
  return out;
}

// vendor/web-audio-core/node_modules/pcm-convert/index.js
var sampleRate = [8000, 11025, 16000, 22050, 44100, 48000, 88200, 96000, 176400, 192000, 352800, 384000];
var _AudioBuffer = typeof AudioBuffer !== "undefined" ? AudioBuffer : null;
var _loading = false;
var ready = Promise.resolve();
if (!_AudioBuffer) {
  try {
    _AudioBuffer = globalThis.process?.getBuiltinModule?.("module").createRequire(import.meta.url)("audio-buffer").default ?? null;
  } catch {}
  if (!_AudioBuffer) {
    _loading = true;
    ready = Promise.resolve().then(() => (init_audio_buffer(), {})).then((m) => {
      _AudioBuffer ??= AudioBuffer2;
    }, () => {}).finally(() => {
      _loading = false;
    });
  }
}
var RATE_SET = new Set(sampleRate);
var DTYPE = {
  float32: { C: Float32Array, min: -1, max: 1 },
  float64: { C: Float64Array, min: -1, max: 1 },
  uint8: { C: Uint8Array, min: 0, max: 255 },
  uint16: { C: Uint16Array, min: 0, max: 65535 },
  uint32: { C: Uint32Array, min: 0, max: 4294967295 },
  int8: { C: Int8Array, min: -128, max: 127 },
  int16: { C: Int16Array, min: -32768, max: 32767 },
  int32: { C: Int32Array, min: -2147483648, max: 2147483647 }
};
var dtype = (d) => DTYPE[d] && d || DTYPE[d + "32"] && d + "32";
var CONTAINER = { array: 1, arraybuffer: 1, buffer: 1, audiobuffer: 1 };
var CHANNELS = { mono: 1, stereo: 2, "2.1": 3, quad: 4, "5.1": 6 };
for (let i = 3;i <= 32; i++)
  CHANNELS[i + "-channel"] ||= i;
var CHANNEL_NAME = {};
for (let k in CHANNELS)
  CHANNEL_NAME[CHANNELS[k]] ||= k;
var isTyped = (v) => ArrayBuffer.isView(v) && !(v instanceof DataView);
var isPlanar = (v) => Array.isArray(v) && v.length > 0 && isTyped(v[0]);
var isContainer = (v) => v != null && typeof v !== "string" && !isPlanar(v) && (Array.isArray(v) || isTyped(v) || v instanceof ArrayBuffer);
var isAudioBuffer = (v) => v != null && typeof v.getChannelData === "function" && typeof v.numberOfChannels === "number";
function parse(fmt) {
  if (!fmt)
    return {};
  if (typeof fmt !== "string") {
    let r = {};
    let d = fmt.dtype || fmt.type;
    if (dtype(d))
      r.dtype = dtype(d);
    if (d && CONTAINER[d])
      r.container = d;
    if (fmt.channels != null)
      r.channels = CHANNELS[fmt.channels] || +fmt.channels;
    if (fmt.numberOfChannels != null)
      r.channels ??= fmt.numberOfChannels;
    if (fmt.interleaved != null)
      r.interleaved = fmt.interleaved;
    if (fmt.endianness)
      r.endianness = fmt.endianness;
    if (fmt.sampleRate != null)
      r.sampleRate = fmt.sampleRate;
    if (fmt.rate != null)
      r.sampleRate ??= fmt.rate;
    if (fmt.container)
      r.container = fmt.container;
    return r;
  }
  let r = {};
  for (let t of fmt.split(/\s*[,;_]\s*|\s+/)) {
    let lo = t.toLowerCase();
    if (dtype(lo))
      r.dtype = dtype(lo);
    else if (CONTAINER[lo])
      r.container = lo;
    else if (CHANNELS[lo])
      r.channels = CHANNELS[lo];
    else if (lo === "interleaved")
      r.interleaved = true;
    else if (lo === "planar")
      r.interleaved = false;
    else if (lo === "le")
      r.endianness = "le";
    else if (lo === "be")
      r.endianness = "be";
    else if (/^\d+$/.test(lo) && RATE_SET.has(+lo))
      r.sampleRate = +lo;
    else
      throw Error("Unknown format token: " + t);
  }
  return r;
}
function detect(data) {
  if (data == null)
    return {};
  if (isAudioBuffer(data))
    return { dtype: "float32", channels: data.numberOfChannels, interleaved: false, sampleRate: data.sampleRate };
  if (false)
    ;
  if (data instanceof Float32Array)
    return { dtype: "float32" };
  if (data instanceof Float64Array)
    return { dtype: "float64" };
  if (data instanceof Int8Array)
    return { dtype: "int8" };
  if (data instanceof Int16Array)
    return { dtype: "int16" };
  if (data instanceof Int32Array)
    return { dtype: "int32" };
  if (data instanceof Uint8Array)
    return { dtype: "uint8" };
  if (data instanceof Uint8ClampedArray)
    return { dtype: "uint8" };
  if (data instanceof Uint16Array)
    return { dtype: "uint16" };
  if (data instanceof Uint32Array)
    return { dtype: "uint32" };
  if (data instanceof ArrayBuffer)
    return { container: "arraybuffer" };
  if (Array.isArray(data)) {
    if (isPlanar(data))
      return { ...detect(data[0]), channels: data.length, interleaved: false };
    return { container: "array" };
  }
  return {};
}
function range(d) {
  return DTYPE[d] || { min: -1, max: 1 };
}
function span(r, other) {
  return r.max > 1 && other.max === 1 && other.min === -1 ? r.max - r.min + 1 : r.max - r.min;
}
function convert(src, from, to, dst) {
  if (!src)
    throw Error("Source data required");
  if (from == null)
    throw Error("Format required");
  let srcInfo = detect(src);
  if (to === undefined && dst === undefined) {
    if (isContainer(from)) {
      dst = from;
      to = detect(dst);
      from = srcInfo;
    } else {
      to = parse(from);
      from = srcInfo;
    }
  } else if (dst === undefined) {
    if (isContainer(to)) {
      dst = to;
      to = parse(from);
      from = srcInfo;
    } else {
      from = { ...srcInfo, ...parse(from) };
      to = parse(to);
    }
  } else {
    from = { ...srcInfo, ...parse(from) };
    to = { ...dst ? detect(dst) : {}, ...parse(to) };
  }
  if (to.container === "audiobuffer")
    to.dtype = "float32";
  if (!to.dtype)
    to.dtype = from.dtype;
  if (to.channels == null && from.channels != null)
    to.channels = from.channels;
  if (to.interleaved != null && from.interleaved == null) {
    from.interleaved = !to.interleaved;
    if (!from.channels)
      from.channels = 2;
  }
  if (from.interleaved != null && !from.channels)
    from.channels = 2;
  let fromR = from.container === "array" ? { min: -1, max: 1 } : range(from.dtype);
  let toR = to.container === "array" ? { min: -1, max: 1 } : range(to.dtype);
  let samples;
  if (isPlanar(src)) {
    let ch = src.length, len = src[0].length;
    samples = new src[0].constructor(len * ch);
    for (let c = 0;c < ch; c++)
      samples.set(src[c], len * c);
  } else if (isAudioBuffer(src)) {
    let { numberOfChannels: nc, length: len } = src;
    samples = new Float32Array(len * nc);
    for (let c = 0;c < nc; c++)
      samples.set(src.getChannelData(c), len * c);
  } else if (src instanceof ArrayBuffer) {
    samples = new (DTYPE[from.dtype]?.C || Uint8Array)(src);
  } else if (false) {} else {
    samples = src;
  }
  if (from.sampleRate && to.sampleRate && from.sampleRate !== to.sampleRate) {
    let ch = from.channels || 1;
    let n = Math.floor(samples.length / ch);
    let interleaved = from.interleaved ?? false;
    let fromSpan = span(fromR, { min: -1, max: 1 });
    let planar = [];
    for (let c = 0;c < ch; c++) {
      let f = new Float32Array(n);
      for (let i = 0;i < n; i++) {
        let v = samples[interleaved ? i * ch + c : c * n + i];
        f[i] = (v - fromR.min) / fromSpan * 2 - 1;
      }
      planar.push(polyphase(f, { from: from.sampleRate, to: to.sampleRate }));
    }
    let rn = planar[0].length;
    samples = new Float32Array(rn * ch);
    for (let c = 0;c < ch; c++)
      samples.set(planar[c], c * rn);
    if (to.interleaved == null && from.interleaved != null)
      to.interleaved = from.interleaved;
    from.interleaved = false;
    from.dtype = "float32";
    fromR = { min: -1, max: 1 };
  }
  let len = samples.length;
  let needsMap = fromR.min !== toR.min || fromR.max !== toR.max;
  let reinterleave = from.interleaved != null && to.interleaved != null && from.interleaved !== to.interleaved;
  let ch = from.channels || 1, seg = Math.floor(len / ch);
  let Ctor = DTYPE[to.dtype]?.C || Float32Array;
  let out;
  if (!needsMap && !reinterleave) {
    out = to.container === "array" ? Array.from(samples) : new Ctor(samples);
  } else {
    out = to.container === "array" ? new Array(len) : new Ctor(len);
    let fromSpan = span(fromR, toR), toSpan = span(toR, fromR);
    let roundInt = fromR.min === -1 && fromR.max === 1 && toR.max > 1;
    if (!reinterleave) {
      for (let i = 0;i < len; i++) {
        let v = (samples[i] - fromR.min) / fromSpan * toSpan + toR.min;
        if (roundInt)
          v = Math.round(v);
        out[i] = v < toR.min ? toR.min : v > toR.max ? toR.max : v;
      }
    } else {
      let deint = from.interleaved;
      for (let i = 0;i < len; i++) {
        let si = deint ? i % seg * ch + ~~(i / seg) : i % ch * seg + ~~(i / ch);
        let v = samples[si];
        if (needsMap) {
          v = (v - fromR.min) / fromSpan * toSpan + toR.min;
          if (roundInt)
            v = Math.round(v);
          if (v < toR.min)
            v = toR.min;
          else if (v > toR.max)
            v = toR.max;
        }
        out[i] = v;
      }
    }
  }
  if (dst) {
    if (Array.isArray(dst)) {
      for (let i = 0;i < len; i++)
        dst[i] = out[i];
      out = dst;
    } else if (dst instanceof ArrayBuffer) {
      let tc = new (DTYPE[to.dtype]?.C || Uint8Array)(dst);
      tc.set(out);
      out = tc;
    } else {
      dst.set(out);
      out = dst;
    }
  }
  let info = DTYPE[to.dtype];
  if (info && info.C.BYTES_PER_ELEMENT > 1 && from.endianness && to.endianness && from.endianness !== to.endianness && out.buffer) {
    let le = to.endianness === "le";
    let view = new DataView(out.buffer);
    let step = info.C.BYTES_PER_ELEMENT;
    let fn = "set" + to.dtype[0].toUpperCase() + to.dtype.slice(1);
    for (let i = 0;i < len; i++)
      view[fn](i * step, out[i], le);
  }
  if (to.container === "audiobuffer") {
    let ABCtor = typeof AudioBuffer !== "undefined" ? AudioBuffer : _AudioBuffer;
    if (!ABCtor)
      throw Error(_loading ? "AudioBuffer not loaded yet: `await ready` (import { ready } from 'pcm-convert') before converting to 'audiobuffer'" : "AudioBuffer not available. In Node.js: install audio-buffer package or set globalThis.AudioBuffer");
    let ch = to.channels || 1, segLen = Math.floor(out.length / ch);
    let sr = to.sampleRate || from.sampleRate || 44100;
    let ab = new ABCtor({ length: segLen, numberOfChannels: ch, sampleRate: sr });
    let interleaved = reinterleave ? to.interleaved : from.interleaved ?? false;
    if (interleaved && ch > 1) {
      for (let c = 0;c < ch; c++) {
        let data = new Float32Array(segLen);
        for (let i = 0;i < segLen; i++)
          data[i] = out[i * ch + c];
        ab.copyToChannel(data, c);
      }
    } else {
      for (let c = 0;c < ch; c++)
        ab.copyToChannel(out.subarray(c * segLen, (c + 1) * segLen), c);
    }
    return ab;
  }
  if (to.container === "arraybuffer" || to.container === "buffer")
    return out.buffer || out;
  return out;
}

// vendor/web-audio-core/node_modules/web-audio-api/src/MediaStream.js
var nextId = 0;
var splitPlanar = (data, channels) => {
  if (channels === 1)
    return data;
  let frames = data.length / channels;
  let planes = [];
  for (let ch = 0;ch < channels; ch++)
    planes.push(data.subarray(ch * frames, (ch + 1) * frames));
  return planes;
};
var isFloatChunk = (chunk) => chunk instanceof Float32Array || Array.isArray(chunk) && chunk.every((ch) => ch instanceof Float32Array);
var normalizeChunk = (chunk, channels, bitDepth) => {
  if (isFloatChunk(chunk))
    return chunk;
  if (![8, 16, 32].includes(bitDepth))
    throw new TypeError("pushData PCM conversion supports 8, 16, or 32-bit integer samples");
  if (!chunk?.buffer && !(chunk instanceof ArrayBuffer))
    throw new TypeError("pushData expects Float32Array, Float32Array[], or interleaved PCM data");
  let bytes = chunk instanceof ArrayBuffer ? chunk : chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength);
  let data = convert(bytes, { dtype: `int${bitDepth}`, channels, interleaved: true, endianness: "le" }, { dtype: "float32", channels, interleaved: false });
  return splitPlanar(data, channels);
};

class MediaStreamTrack extends EventTarget {
  id = "track-" + ++nextId;
  #kind = "audio";
  #label = "";
  enabled = true;
  #readyState = "live";
  #settings = {};
  constructor(kind = "audio", label = "", settings = {}) {
    super();
    this.#kind = kind;
    this.#label = label;
    this.#settings = settings;
  }
  get kind() {
    return this.#kind;
  }
  get label() {
    return this.#label;
  }
  get readyState() {
    return this.#readyState;
  }
  stop() {
    if (this.#readyState === "ended")
      return;
    this.#readyState = "ended";
  }
  clone() {
    let track = new MediaStreamTrack(this.kind, this.label, this.#settings);
    track.enabled = this.enabled;
    if (this.#readyState === "ended")
      track.#readyState = "ended";
    return track;
  }
  getSettings() {
    return { ...this.#settings };
  }
}

class CustomMediaStreamTrack extends MediaStreamTrack {
  _buffers = [];
  #clones = new Set;
  #registry = new FinalizationRegistry((ref) => this.#clones.delete(ref));
  constructor({ kind = "audio", label = "", settings = {} } = {}) {
    super(kind, label, settings);
  }
  _pushNormalized(chunk) {
    this._buffers.push(chunk);
    for (let ref of this.#clones) {
      let clone = ref.deref();
      if (!clone || clone.readyState === "ended")
        this.#clones.delete(ref);
      else
        clone._pushNormalized(chunk);
    }
  }
  pushData(chunk, options = {}) {
    if (this.readyState === "ended")
      return;
    let settings = this.getSettings();
    let channels = options.channels ?? options.numberOfChannels ?? settings.channelCount ?? 1;
    let bitDepth = options.bitDepth ?? settings.sampleSize ?? settings.bitDepth ?? 16;
    this._pushNormalized(normalizeChunk(chunk, channels, bitDepth));
  }
  clone() {
    let clone = new CustomMediaStreamTrack({ kind: this.kind, label: this.label, settings: this.getSettings() });
    clone.enabled = this.enabled;
    if (this.readyState === "ended") {
      clone.stop();
      return clone;
    }
    let ref = new WeakRef(clone);
    this.#clones.add(ref);
    this.#registry.register(clone, ref, clone);
    return clone;
  }
}

// vendor/web-audio-core/node_modules/web-audio-api/src/MediaStreamAudioSourceNode.js
class MediaStreamAudioSourceNode extends AudioNode_default {
  #stream;
  #track;
  #pending = null;
  #pos = 0;
  #channels;
  get mediaStream() {
    return this.#stream;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    let ms = options.mediaStream;
    if (ms && (ms.getAudioTracks?.() ?? []).length === 0)
      throw DOMErr("MediaStream has no audio tracks", "InvalidStateError");
    let track = ms?.getAudioTracks?.()[0] ?? null;
    let settings = track?.getSettings?.();
    let channels = options.numberOfChannels ?? settings?.channelCount ?? 1;
    let bitDepth = options.bitDepth ?? settings?.bitDepth;
    super(context, 0, 1, channels, "max", "speakers");
    this.#stream = ms;
    this.#track = track ?? new CustomMediaStreamTrack({
      settings: {
        channelCount: channels,
        ...bitDepth == null ? {} : { bitDepth }
      }
    });
    this.#channels = channels;
    this._ended = false;
    this._outBuf = new AudioBuffer2(channels, BLOCK_SIZE, context.sampleRate);
    this._applyOpts(options);
  }
  pushData(chunk, options = {}) {
    this.#track.pushData(chunk, options);
  }
  _tick() {
    super._tick();
    let out = this._outBuf;
    for (let ch = 0;ch < this.#channels; ch++)
      out.getChannelData(ch).fill(0);
    let track = this.#track;
    if (track.readyState === "ended") {
      this._ended = true;
      this.#pending = null;
      this.#pos = 0;
      return out;
    }
    if (!track.enabled)
      return out;
    let buffers = track._buffers ?? this.#stream?._buffers;
    let offset = 0;
    while (offset < BLOCK_SIZE) {
      if (!this.#pending)
        this.#pending = buffers?.shift() ?? null;
      if (!this.#pending)
        break;
      let chunk = this.#pending;
      let len = Array.isArray(chunk) ? chunk[0]?.length ?? 0 : chunk.length;
      if (this.#pos >= len) {
        this.#pending = null;
        this.#pos = 0;
        continue;
      }
      let count = Math.min(BLOCK_SIZE - offset, len - this.#pos);
      for (let ch = 0;ch < Math.min(this.#channels, Array.isArray(chunk) ? chunk.length : 1); ch++) {
        let src = Array.isArray(chunk) ? chunk[ch] : chunk;
        let dst = out.getChannelData(ch);
        for (let i = 0;i < count; i++)
          dst[offset + i] = src[this.#pos + i];
      }
      offset += count;
      this.#pos += count;
      if (this.#pos >= len) {
        this.#pending = null;
        this.#pos = 0;
      }
    }
    return out;
  }
}

class MediaStreamAudioDestinationNode extends AudioNode_default {
  #stream;
  #track;
  get stream() {
    return this.#stream;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    let channels = options.numberOfChannels ?? 2;
    super(context, 1, 0, channels, "explicit", "speakers");
    let track = new CustomMediaStreamTrack({ kind: "audio", settings: { channelCount: channels, sampleRate: context.sampleRate } });
    this.#track = track;
    this.#stream = {
      get _buffers() {
        return track._buffers;
      },
      read() {
        return track._buffers.shift() || null;
      },
      get readable() {
        return track._buffers.length > 0;
      },
      getTracks: () => [track],
      getAudioTracks: () => [track],
      getVideoTracks: () => []
    };
    this._applyOpts(options);
    context._tailNodes?.add(this);
  }
  _tick() {
    super._tick();
    let inBuf = this._inputs[0]._tick();
    if (this.#track.readyState !== "ended") {
      let chunk = [];
      for (let ch = 0;ch < inBuf.numberOfChannels; ch++)
        chunk.push(new Float32Array(inBuf.getChannelData(ch)));
      this.#track._pushNormalized(chunk);
    }
    return inBuf;
  }
}

class MediaElementAudioSourceNode extends AudioNode_default {
  #el;
  get mediaElement() {
    return this.#el;
  }
  constructor(context, options) {
    options = AudioNode_default._checkOpts(options);
    super(context, 0, 1, 2, "max", "speakers");
    this.#el = options.mediaElement ?? null;
    this._outBuf = new AudioBuffer2(2, BLOCK_SIZE, context.sampleRate);
    this._applyOpts(options);
  }
  _tick() {
    super._tick();
    for (let ch = 0;ch < this._outBuf.numberOfChannels; ch++)
      this._outBuf.getChannelData(ch).fill(0);
    return this._outBuf;
  }
}

// vendor/web-audio-core/node_modules/web-audio-api/src/BaseAudioContext.js
class BaseAudioContext extends EventTarget {
  _state = "suspended";
  _frame = 0;
  _sampleRate;
  _destination;
  _listener;
  _tailNodes = new Set;
  #onstatechange = null;
  #oncomplete = null;
  constructor(sampleRate = 44100, numberOfChannels = 2) {
    super();
    this._sampleRate = sampleRate;
    this._destination = new AudioDestinationNode_default(this, numberOfChannels);
    this._listener = new AudioListener_default(this);
    this.audioWorklet = new AudioWorklet(this);
    this._cycle = { delayCount: 0, withoutDelay: false, detected: false, deferred: null };
  }
  get destination() {
    return this._destination;
  }
  get listener() {
    return this._listener;
  }
  get sampleRate() {
    return this._sampleRate;
  }
  get currentTime() {
    return this._frame / this._sampleRate;
  }
  get state() {
    return this._state;
  }
  get onstatechange() {
    return this.#onstatechange;
  }
  set onstatechange(fn) {
    if (this.#onstatechange)
      this.removeEventListener("statechange", this.#onstatechange);
    this.#onstatechange = fn;
    if (fn)
      this.addEventListener("statechange", fn);
  }
  get oncomplete() {
    return this.#oncomplete;
  }
  set oncomplete(fn) {
    if (this.#oncomplete)
      this.removeEventListener("complete", this.#oncomplete);
    this.#oncomplete = fn;
    if (fn)
      this.addEventListener("complete", fn);
  }
  _setState(state) {
    if (this._state === state)
      return;
    this._state = state;
    this.dispatchEvent(new Event("statechange"));
  }
  _renderQuantum() {
    let buf = this._destination._tick();
    for (let node of this._tailNodes)
      node._outputs.length ? node._outputs[0]._tick() : node._tick();
    if (this._cycle.deferred) {
      let delays = this._cycle.deferred;
      this._cycle.deferred = null;
      for (let delay of delays)
        delay._deferredWrite();
    }
    this._frame += BLOCK_SIZE;
    return buf;
  }
  createBuffer(numberOfChannels, length, sampleRate) {
    return new AudioBuffer2(numberOfChannels, length, sampleRate);
  }
  decodeAudioData(audioData, successCallback, errorCallback) {
    if (this._discarded) {
      let err = DOMErr("Document is not fully active", "InvalidStateError");
      if (errorCallback)
        errorCallback(err);
      return Promise.reject(err);
    }
    let promise = decodeAudioData(audioData);
    if (successCallback)
      promise.then(successCallback, errorCallback);
    return promise;
  }
  createBufferSource() {
    return new AudioBufferSourceNode_default(this);
  }
  createConstantSource() {
    return new ConstantSourceNode_default(this);
  }
  createOscillator() {
    return new OscillatorNode_default(this);
  }
  createPeriodicWave(real, imag, constraints) {
    return new PeriodicWave_default(real, imag, constraints);
  }
  createGain() {
    return new GainNode_default(this);
  }
  createStereoPanner() {
    return new StereoPannerNode_default(this);
  }
  createDelay(maxDelayTime) {
    return new DelayNode_default(this, { maxDelayTime });
  }
  createBiquadFilter() {
    return new BiquadFilterNode_default(this);
  }
  createWaveShaper() {
    return new WaveShaperNode_default(this);
  }
  createIIRFilter(feedforward, feedback) {
    return new IIRFilterNode_default(this, { feedforward, feedback });
  }
  createConvolver() {
    return new ConvolverNode_default(this);
  }
  createDynamicsCompressor() {
    return new DynamicsCompressorNode_default(this);
  }
  createChannelSplitter(numberOfOutputs) {
    return new ChannelSplitterNode_default(this, { numberOfOutputs });
  }
  createChannelMerger(numberOfInputs) {
    return new ChannelMergerNode_default(this, { numberOfInputs });
  }
  createAnalyser() {
    return new AnalyserNode_default(this);
  }
  createScriptProcessor(bufferSize, inCh, outCh) {
    return new ScriptProcessorNode_default(this, bufferSize, inCh, outCh);
  }
  createPanner() {
    return new PannerNode_default(this);
  }
  createMediaStreamSource(mediaStream) {
    let channels = mediaStream?.getAudioTracks?.()[0]?.getSettings?.().channelCount;
    return new MediaStreamAudioSourceNode(this, { mediaStream, numberOfChannels: channels });
  }
  createMediaStreamDestination() {
    return new MediaStreamAudioDestinationNode(this);
  }
  createMediaElementSource(mediaElement) {
    return new MediaElementAudioSourceNode(this, { mediaElement });
  }
}
var BaseAudioContext_default = BaseAudioContext;

// vendor/web-audio-core/entry.mjs
init_audio_buffer();
export {
  AudioBuffer2 as AudioBuffer,
  AudioWorkletNode,
  AudioWorkletProcessor,
  BaseAudioContext_default as BaseAudioContext
};
