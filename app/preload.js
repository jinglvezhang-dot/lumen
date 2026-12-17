'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const listeners = { state: [], cover: [], fullscreen: [] };
let lastState = null;
let lastCover = null;
let lastFullscreen = null;

function subscribe(type, callback) {
  if (typeof callback !== 'function') return function noop() {};
  listeners[type].push(callback);
  if (type === 'state' && lastState) callback(lastState);
  if (type === 'cover' && lastCover) callback(lastCover);
  if (type === 'fullscreen' && lastFullscreen !== null) callback(lastFullscreen);
  return function unsubscribe() {
    const index = listeners[type].indexOf(callback);
    if (index >= 0) listeners[type].splice(index, 1);
  };
}

function emit(type, payload) {
  for (const callback of listeners[type].slice()) {
    try {
      callback(payload);
    } catch (error) {
      console.error(error);
    }
  }
}

ipcRenderer.on('lumen:state', (event, state) => {
  lastState = state;
  emit('state', state);
});

ipcRenderer.on('lumen:cover', (event, cover) => {
  lastCover = cover;
  emit('cover', cover);
});

ipcRenderer.on('lumen:fullscreen', (event, isFullscreen) => {
  lastFullscreen = Boolean(isFullscreen);
  emit('fullscreen', lastFullscreen);
});

contextBridge.exposeInMainWorld('lumen', {
  onState: (callback) => subscribe('state', callback),
  onCover: (callback) => subscribe('cover', callback),
  onFullscreen: (callback) => subscribe('fullscreen', callback),
  command: (action, payload) => ipcRenderer.invoke('lumen:command', action, payload),
  toggleFullscreen: () => ipcRenderer.invoke('lumen:toggle-fullscreen'),
  exitFullscreen: () => ipcRenderer.invoke('lumen:exit-fullscreen'),
  quit: () => ipcRenderer.invoke('lumen:quit'),
  getState: () => ipcRenderer.invoke('lumen:get-state'),
});
