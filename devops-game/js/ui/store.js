// Saved progress, in this browser only.
const KEY = 'devops-game:1';
let d = {}; try { d = JSON.parse(localStorage.getItem(KEY)) ?? {}; } catch { /* storage switched off: play without saving */ }
export const save = Object.assign({ cur: null, logs: {}, grades: {}, notes: '', seen: false }, d);
export const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(save)); } catch { /* full or switched off */ } };
