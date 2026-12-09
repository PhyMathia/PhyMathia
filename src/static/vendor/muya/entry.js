// Muya 入口（P1）：把编辑器构造函数挂到 window，供 node-fs-edit.js 的 ensureMuya 懒加载后取用。
// 构建：node scripts/build_muya.mjs → src/static/dist/muya.js（ESM）。
import Muya from './lib/index.js';
window.Muya = Muya;
